// The Word safety net: a crash keeps a Word document's unsaved changes (Library › Recovery brings them back), saving
// over a .docx keeps the old file in History (Restore puts it back, unsaved), and a change another program makes to the
// file reloads a clean document or asks about one with unsaved changes. Also: a document's comments are listed and
// saved back as they were.
import { copyFileSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, test, type Page } from '@playwright/test'
import { ROOT } from './docs'
import { launch, tmpDir, type Launched } from './helpers'

// The copy is written this long after the last edit in these runs (a test hook: the real delay is 30 s).
const FAST = { PRESS_RECOVERY_MS: '500' }
const FIXTURE = join(ROOT, 'tests/fixtures/word/briefing-libreoffice.docx')

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

function copyWord(): string {
  const to = join(tmpDir('press-e2e-wsafe-'), 'Briefing.docx')
  copyFileSync(FIXTURE, to)
  return to
}

const hook = <T>(page: Page, fn: string, arg?: unknown): Promise<T> => page.evaluate(([f, a]) => (globalThis as any).__press.word[f as string](a), [fn, arg] as const)
const wordText = (page: Page): Promise<string> => hook<string>(page, 'text')
const dirty = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const st = (globalThis as any).__press.word.store.getState()
    return !!st.docs.find((d: any) => d.id === st.focused)?.dirty
  })
const documentXml = (path: string): string => strFromU8(unzipSync(new Uint8Array(readFileSync(path)))['word/document.xml'])
const historyOf = (page: Page, path: string): Promise<{ file: string; reason: string }[]> => page.evaluate((p) => (globalThis as any).press.history.list(p), path)

async function openWord(page: Page, path: string): Promise<void> {
  await page.evaluate((p) => (globalThis as any).__press.open(p), path)
  await page.locator('[data-word-bar]').waitFor()
}

async function typeAfter(page: Page, words: string, text: string): Promise<void> {
  // A click gives the page keyboard focus first (the test window itself never has it).
  await page.locator('.lw-word-page').click()
  expect(await hook<boolean>(page, 'caretAfter', words)).toBe(true)
  await page.waitForTimeout(100)
  await page.keyboard.type(text)
  await expect.poll(() => dirty(page)).toBe(true)
}

/** Another program changes the file: the same package with one piece of text replaced, written as a rename. */
function editOnDisk(path: string, from: string, to: string): void {
  const files = unzipSync(new Uint8Array(readFileSync(path)))
  const xml = strFromU8(files['word/document.xml'])
  expect(xml).toContain(from)
  files['word/document.xml'] = strToU8(xml.replace(from, to))
  writeFileSync(`${path}.tmp`, zipSync(files))
  renameSync(`${path}.tmp`, path)
}

/** Stops the app the way a crash or a power cut does: the main process is ended with no close and no quit. */
async function kill(l: Launched): Promise<void> {
  const pid = await l.app.evaluate(() => process.pid)
  process.kill(pid, 'SIGKILL')
  for (let i = 0; i < 100; i++) {
    try {
      process.kill(pid, 0)
    } catch {
      break
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  await new Promise((r) => setTimeout(r, 1500))
  launched = null
}

const wordCopies = (userData: string): string[] => {
  const dir = join(userData, 'recovery')
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.docx')) : []
}

test('a crash keeps the unsaved changes of a Word document; the next start brings them back marked as changed', async () => {
  const userData = tmpDir('press-e2e-wsafe-')
  const path = copyWord()
  const original = readFileSync(path)
  launched = await launch(userData, { env: FAST })
  await openWord(launched.page, path)
  await typeAfter(launched.page, 'Range Day Briefing', ' Words typed before the crash.')
  await expect.poll(() => wordCopies(userData).length, { timeout: 10_000 }).toBe(1)
  await kill(launched)
  expect(readFileSync(path).equals(original)).toBe(true)

  launched = await launch(userData, { env: FAST })
  const { page } = launched
  const item = page.locator('[data-recovery-item]')
  await expect(item).toHaveCount(1)
  await expect(item).toContainText('Briefing.docx')
  await expect(item).toContainText(path)
  await page.locator('[data-recovery-open]').click()
  await expect(page.locator('#page-root > .page:not([hidden])')).toHaveAttribute('data-page', 'write')
  await expect(page.locator('[data-word-bar]')).toBeVisible()
  await expect.poll(() => wordText(page)).toContain('Words typed before the crash.')
  expect(await dirty(page)).toBe(true)
  expect(readFileSync(path).equals(original)).toBe(true)
  // The kept version is in History too, and the copy is now the open tab's own until it is saved.
  expect((await historyOf(page, path)).map((e) => e.reason)).toContain('recovery')
  expect(wordCopies(userData)).toHaveLength(1)

  await page.locator('.lw-word-page').click()
  await page.keyboard.press('Control+s')
  await expect.poll(() => dirty(page)).toBe(false)
  expect(documentXml(path)).toContain('Words typed before the crash.')
  await expect.poll(() => wordCopies(userData).length).toBe(0)
})

test('saving over a .docx keeps the old file in History; Restore puts it back unsaved', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyWord()
  await openWord(page, path)
  await typeAfter(page, 'Range Day Briefing', ' Version two.')
  await page.keyboard.press('Control+s')
  await expect.poll(() => dirty(page)).toBe(false)
  expect(documentXml(path)).toContain('Version two.')

  await page.locator('[data-history]').click()
  await expect(page.locator('[data-history-entry]')).toHaveCount(1)
  await expect(page.locator('[data-history-entry]')).toContainText('Before saving over the original')
  await page.locator('[data-history-entry]').click()
  await expect(page.locator('.history-preview')).toContainText('Range Day Briefing')
  await expect(page.locator('.history-preview')).not.toContainText('Version two.')
  await page.locator('[data-history-restore]').click()
  await expect(page.locator('.history')).toHaveCount(0)

  await expect.poll(() => wordText(page)).not.toContain('Version two.')
  expect(await wordText(page)).toContain('Range Day Briefing')
  expect(await dirty(page)).toBe(true)
  // Restore doesn't save; saving now keeps the second version in History.
  expect(documentXml(path)).toContain('Version two.')
  await page.locator('.lw-word-page').click()
  await page.keyboard.press('Control+s')
  await expect.poll(() => dirty(page)).toBe(false)
  expect(documentXml(path)).not.toContain('Version two.')
  await expect.poll(async () => (await historyOf(page, path)).length).toBe(2)
})

test('a Word document with comments lists them beside the page; a click goes to their words; saving keeps them', async () => {
  launched = await launch()
  const { page } = launched
  const path = join(tmpDir('press-e2e-wcom-'), 'Comments.docx')
  copyFileSync(join(ROOT, 'tests/fixtures/word/comments-word.docx'), path)
  const parts = (p: string): Record<string, Uint8Array> => unzipSync(new Uint8Array(readFileSync(p)))
  const before = parts(path)
  await openWord(page, path)
  const list = page.locator('[data-word-comments]')
  await expect(list).toBeVisible()
  const threads = list.locator('[data-word-thread]')
  await expect(threads).toHaveCount(2)
  await expect(threads.nth(0).locator('.q')).toHaveText('beta')
  await expect(threads.nth(0).locator('[data-word-comment]')).toHaveText([/Comment on beta\./, /Reply to the beta comment\./])
  await expect(threads.nth(1)).toHaveClass(/resolved/)
  await expect(threads.nth(1).locator('.q')).toHaveText('delta')
  // The commented words are marked on the page, and each comment's mark shows its author's initials.
  await expect(page.locator('.lw-word-page .lw-wcomment', { hasText: 'beta' }).first()).toBeVisible()
  await expect(page.locator('.lw-word-page .lw-wrawi[data-wrawi="comment"]').first()).toHaveText('LT')
  await expect(page.locator('.lw-word-page .lw-wrawi[data-wrawi="comment"]').first()).toHaveAttribute('title', 'LeafWorks Test: Comment on beta.')
  await threads.nth(1).locator('[data-go]').click()
  await expect.poll(() => page.evaluate(() => (globalThis as any).getSelection().toString())).toBe('delta')
  await expect(page.locator('.lw-word-page .lw-wcomment.lit')).toHaveText('delta')

  // Saving (after an edit elsewhere) leaves every comment part as it was.
  await typeAfter(page, 'Alpha', ' (edited)')
  await page.keyboard.press('Control+s')
  await expect.poll(() => dirty(page)).toBe(false)
  const after = parts(path)
  for (const p of ['word/comments.xml', 'word/commentsExtended.xml', 'word/commentsIds.xml', 'word/commentsExtensible.xml', 'word/people.xml']) {
    expect(Buffer.from(after[p]).equals(Buffer.from(before[p])), p).toBe(true)
  }
  expect(documentXml(path)).toMatch(/<w:commentRangeStart w:id="0"\/>/)
  expect(documentXml(path)).toContain('(edited)')
})

test('a comment added with Ctrl+Alt+M, answered and resolved is saved into the .docx and listed again when it opens', async () => {
  launched = await launch()
  const { page } = launched
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.newWord'))
  await page.locator('[data-word-bar]').waitFor()
  await page.locator('.lw-word-page').click()
  await page.keyboard.insertText('The range opens at dawn.')
  expect(await hook<boolean>(page, 'select', 'opens at dawn')).toBe(true)
  await page.keyboard.press('Control+Alt+m')
  const list = page.locator('[data-word-comments]')
  await expect(list.locator('[data-word-thread="draft"] .q')).toHaveText('opens at dawn')
  await list.locator('[data-word-draft] textarea').fill('Which day?')
  await list.locator('[data-word-draft] [data-post]').click()
  const thread = list.locator('[data-word-thread]').first()
  await expect(thread.locator('.q')).toHaveText('opens at dawn')
  await thread.locator('[data-reply]').click()
  await list.locator('[data-word-draft] textarea').fill('Saturday.')
  await page.keyboard.press('Control+Enter')
  await expect(thread.locator('[data-word-comment]')).toHaveText([/Which day\?/, /Saturday\./])
  await thread.locator('[data-resolve="resolve"]').click()
  await expect(thread).toHaveClass(/resolved/)

  const path = join(tmpDir('press-e2e-wcomadd-'), 'Range.docx')
  await hook(page, 'saveTo', path)
  await expect.poll(() => existsSync(path)).toBe(true)
  const xml = documentXml(path)
  expect(xml).toMatch(/<w:commentRangeStart w:id="0"\/><w:commentRangeStart w:id="1"\/>/)
  expect(xml).toMatch(/<w:commentReference w:id="0"\/>.*<w:commentReference w:id="1"\/>/)

  // Opened again, from the file: one thread, the reply under it, resolved.
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.close'))
  await openWord(page, path)
  const again = page.locator('[data-word-comments] [data-word-thread]')
  await expect(again).toHaveCount(1)
  await expect(again.locator('[data-word-comment]')).toHaveText([/Which day\?/, /Saturday\./])
  await expect(again).toHaveClass(/resolved/)
  await expect(again.locator('.q')).toHaveText('opens at dawn')
  console.log(`comments file for Word: ${path}`)
})

test('tracked changes show as Word marks them; Accept all keeps the insertions and the move, and the file has no revisions left', async () => {
  launched = await launch()
  const { page } = launched
  const path = join(tmpDir('press-e2e-wchg-'), 'Changes.docx')
  copyFileSync(join(ROOT, 'tests/fixtures/word/changes-word.docx'), path)
  await openWord(page, path)
  await expect(page.locator('[data-word-changes]')).toBeVisible()
  await expect(page.locator('.lw-word-page ins.lw-wins').first()).toHaveText('newly ')
  await expect(page.locator('.lw-word-page del.lw-wdel', { hasText: 'here' })).toHaveCount(1)
  await page.locator('[data-word-changes] [data-command="word.acceptAll"]').click()
  await expect(page.locator('[data-word-changes]')).toHaveCount(0)
  expect(await wordText(page)).toBe('Keep this newly first paragraph.\nMove this third paragraph.\nEdit this second paragraph.\nLast paragraph.')
  await page.locator('.lw-word-page').click()
  await page.keyboard.press('Control+s')
  await expect.poll(() => dirty(page)).toBe(false)
  expect(documentXml(path)).not.toMatch(/<w:(ins|del|moveTo|moveFrom)\b/)
  // Undo brings the changes back, as one step.
  await page.keyboard.press('Control+z')
  await expect(page.locator('[data-word-changes]')).toBeVisible()
})

test('Track changes records typing over a selection and Backspace; the file has the changes, and Reject all undoes them', async () => {
  launched = await launch()
  const { page } = launched
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.newWord'))
  await page.locator('[data-word-bar]').waitFor()
  await page.locator('.lw-word-page').click()
  await page.keyboard.insertText('Report at dawn.')
  await page.locator('[data-word-bar] [data-command="word.trackChanges"]').click()
  await expect(page.locator('[data-word-bar] [data-command="word.trackChanges"]')).toHaveAttribute('aria-pressed', 'true')
  expect(await hook<boolean>(page, 'select', 'dawn')).toBe(true)
  await page.keyboard.type('noon')
  // Backspace on the full stop marks it deleted; what is typed next joins the insertion before it.
  expect(await hook<boolean>(page, 'caretAfter', 'Report')).toBe(true)
  await page.waitForTimeout(100)
  await page.keyboard.press('Backspace')
  await page.keyboard.type('!')
  await expect(page.locator('.lw-word-page del.lw-wdel')).toHaveText(['dawn', '.'])
  await expect(page.locator('.lw-word-page ins.lw-wins')).toHaveText(['noon!'])
  // Words of your own still marked inserted go outright when you delete them.
  await page.keyboard.press('Backspace')
  await expect(page.locator('.lw-word-page ins.lw-wins')).toHaveText(['noon'])
  await page.keyboard.type('!')

  const path = join(tmpDir('press-e2e-wtrack-'), 'Tracked.docx')
  await hook(page, 'saveTo', path)
  await expect.poll(() => existsSync(path)).toBe(true)
  const xml = documentXml(path)
  expect(xml).toMatch(/<w:del w:id="\d+" w:author="[^"]+" w:date="[^"]+Z"><w:r><w:delText>dawn<\/w:delText><\/w:r><\/w:del><w:ins w:id="\d+" w:author="[^"]+" w:date="[^"]+Z"><w:r><w:t>noon!<\/w:t><\/w:r><\/w:ins><w:del w:id="\d+" w:author="[^"]+" w:date="[^"]+Z"><w:r><w:delText>\.<\/w:delText><\/w:r><\/w:del>/)
  const settings = strFromU8(unzipSync(new Uint8Array(readFileSync(path)))['word/settings.xml'])
  expect(settings).toContain('<w:trackRevisions/>')

  // Opened again it is still tracking; Reject all puts the words back as they were before tracking.
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.close'))
  await openWord(page, path)
  await expect(page.locator('[data-word-bar] [data-command="word.trackChanges"]')).toHaveAttribute('aria-pressed', 'true')
  await page.locator('[data-word-changes] [data-command="word.rejectAll"]').click()
  expect(await wordText(page)).toBe('Report at dawn.')
  console.log(`tracked file for Word: ${path}`)
})

test('Track changes records Enter, Ctrl+Backspace, Backspace at a paragraph start and Ctrl+X; after reopening, Accept all leaves the edited text', async () => {
  launched = await launch()
  const { page } = launched
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.newWord'))
  await page.locator('[data-word-bar]').waitFor()
  await page.locator('.lw-word-page').click()
  await page.keyboard.insertText('Report at dawn today.')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('Second line here')
  await page.locator('[data-word-bar] [data-command="word.trackChanges"]').click()
  await expect(page.locator('[data-word-bar] [data-command="word.trackChanges"]')).toHaveAttribute('aria-pressed', 'true')

  // Enter after "dawn": a new paragraph mark, marked inserted.
  expect(await hook<boolean>(page, 'select', 'dawn')).toBe(true)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await expect(page.locator('.lw-word-page .lw-wp[data-mark="ins"]')).toHaveCount(1)
  // Ctrl+Backspace at the end of the last paragraph: its last word, marked deleted.
  expect(await hook<boolean>(page, 'caretAfter', 'Second line')).toBe(true)
  await page.waitForTimeout(100)
  await page.keyboard.press('Control+Backspace')
  await expect(page.locator('.lw-word-page del.lw-wdel')).toHaveText(['here'])
  // Backspace at the start of that paragraph: the mark before it, marked deleted.
  expect(await hook<boolean>(page, 'select', 'Second')).toBe(true)
  await page.keyboard.press('Home')
  await page.waitForTimeout(100)
  await page.keyboard.press('Backspace')
  await expect(page.locator('.lw-word-page .lw-wp[data-mark="del"]')).toHaveCount(1)
  // Ctrl+X: the words stay on the page, marked deleted.
  expect(await hook<boolean>(page, 'select', 'Second ')).toBe(true)
  await page.keyboard.press('Control+x')
  await expect(page.locator('.lw-word-page del.lw-wdel')).toHaveText(['Second ', 'here'])
  expect(await wordText(page)).toBe('Report at dawn\n today.\nSecond line here')

  const path = join(tmpDir('press-e2e-wtrack2-'), 'Tracked marks.docx')
  await hook(page, 'saveTo', path)
  await expect.poll(() => existsSync(path)).toBe(true)
  const xml = documentXml(path)
  expect(xml).toMatch(/<w:rPr><w:ins w:id="\d+" w:author="[^"]+" w:date="[^"]+Z"\/><\/w:rPr><\/w:pPr>/)
  expect(xml).toMatch(/<w:rPr><w:del w:id="\d+" w:author="[^"]+" w:date="[^"]+Z"\/><\/w:rPr><\/w:pPr>/)

  // Opened again, Accept all keeps the new paragraph, joins the two whose mark was deleted and removes the words.
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.close'))
  await openWord(page, path)
  await page.locator('[data-word-changes] [data-command="word.acceptAll"]').click()
  expect(await wordText(page)).toBe('Report at dawn\n today.line ')
  await expect(page.locator('.lw-word-page .lw-wp[data-mark]')).toHaveCount(0)
})

test('a change on disk reloads a clean Word document, and asks about one with unsaved changes', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyWord()
  await openWord(page, path)

  editOnDisk(path, 'Range Day Briefing', 'Range Day Briefing (revised)')
  await expect.poll(() => wordText(page), { timeout: 15_000 }).toContain('(revised)')
  await expect(page.locator('[data-notice]').filter({ hasText: 'changed on disk and was reloaded' })).toBeVisible()
  expect(await dirty(page)).toBe(false)
  expect((await historyOf(page, path)).map((e) => e.reason)).toEqual(['before-reload'])

  // With unsaved changes: a banner. Keep mine leaves them as they are.
  await typeAfter(page, '(revised)', ' Mine.')
  editOnDisk(path, '(revised)', '(revised twice)')
  await expect(page.locator('[data-banner="changed"]')).toBeVisible({ timeout: 15_000 })
  await page.locator('[data-banner-action="keep"]').click()
  await expect(page.locator('[data-banner]')).toHaveCount(0)
  expect(await wordText(page)).toContain('(revised) Mine.')
  expect(await dirty(page)).toBe(true)

  // Reload takes the file and keeps what was open in History first.
  editOnDisk(path, '(revised twice)', '(revised three times)')
  await expect(page.locator('[data-banner="changed"]')).toBeVisible({ timeout: 15_000 })
  await page.locator('[data-banner-action="reload"]').click()
  await expect.poll(() => wordText(page)).toContain('(revised three times)')
  expect(await wordText(page)).not.toContain('Mine.')
  expect(await dirty(page)).toBe(false)
  await expect.poll(async () => (await historyOf(page, path)).length).toBe(2)

  // Deleted: a banner; saving writes the file back.
  rmSync(path)
  await expect(page.locator('[data-banner="deleted"]')).toBeVisible({ timeout: 15_000 })
  await page.locator('.lw-word-page').click()
  await page.keyboard.press('Control+s')
  await expect(page.locator('[data-banner]')).toHaveCount(0)
  await expect.poll(() => existsSync(path)).toBe(true)
  expect(documentXml(path)).toContain('(revised three times)')
})
