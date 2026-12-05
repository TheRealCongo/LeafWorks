import { existsSync, readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { closeLikeUser, launch, tmpDir, type Launched } from './helpers'
import { GUIDE, copyFixture, cursorAtEnd, docInfo, docText, openDoc } from './docs'

// The copy is written this long after the last edit in these runs (a test hook: the real delay is 30 s).
const FAST = { PRESS_RECOVERY_MS: '500' }

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

const recoveryDir = (userData: string): string => join(userData, 'recovery')
const copies = (userData: string): string[] => (existsSync(recoveryDir(userData)) ? readdirSync(recoveryDir(userData)).filter((f) => f.endsWith('.md')) : [])
const session = (userData: string): { documents: { id: string; path: string | null; name: string; at: string }[] } =>
  JSON.parse(readFileSync(join(recoveryDir(userData), 'session.json'), 'utf8'))

/** Stops the app the way a crash or a power cut does: the main process is ended with no close and no quit. */
async function kill(l: Launched): Promise<void> {
  // app.process() is Playwright's launcher, not the app, so ask the app for its own process id.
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
  // Its helper processes let go of the settings folder a moment after it.
  await new Promise((r) => setTimeout(r, 1500))
  launched = null
}

const relaunch = (userData: string): Promise<Launched> => launch(userData, { env: FAST })

async function editGuide(page: Page, path: string, words: string): Promise<void> {
  await openDoc(page, path)
  await cursorAtEnd(page, '1-22')
  await page.keyboard.press('Control+Enter')
  await page.keyboard.type(words)
  await expect.poll(async () => (await docInfo(page))?.dirty).toBe(true)
}

test('a copy is written within moments of the last edit, and again over the last one', async () => {
  const userData = tmpDir('press-e2e-rec-')
  launched = await launch(userData, { env: FAST })
  const { page } = launched
  const path = copyFixture(GUIDE)
  const original = readFileSync(path, 'utf8')
  await editGuide(page, path, 'First words.')
  await expect.poll(() => copies(userData).length, { timeout: 10_000 }).toBe(1)
  const name = copies(userData)[0]
  await expect.poll(() => readFileSync(join(recoveryDir(userData), name), 'utf8')).toContain('First words.')
  expect(session(userData).documents).toHaveLength(1)
  expect(session(userData).documents[0]).toMatchObject({ path, name: 'ClipWorks User Guide.md' })

  await page.keyboard.type(' More words.')
  await expect.poll(() => readFileSync(join(recoveryDir(userData), name), 'utf8'), { timeout: 10_000 }).toContain('First words. More words.')
  // Still one copy, and the file itself was never touched.
  expect(copies(userData)).toEqual([name])
  expect(readFileSync(path, 'utf8')).toBe(original)
})

test('saving removes the copy, and so does closing the document without saving', async () => {
  const userData = tmpDir('press-e2e-rec-')
  launched = await launch(userData, { env: FAST })
  const { page } = launched
  const path = copyFixture(GUIDE)
  await editGuide(page, path, 'Words to save.')
  await expect.poll(() => copies(userData).length, { timeout: 10_000 }).toBe(1)
  await page.keyboard.press('Control+s')
  await expect.poll(async () => (await docInfo(page))?.dirty).toBe(false)
  await expect.poll(() => copies(userData).length).toBe(0)
  expect(existsSync(join(recoveryDir(userData), 'session.json'))).toBe(false)

  await page.keyboard.type(' And more.')
  await expect.poll(() => copies(userData).length, { timeout: 10_000 }).toBe(1)
  await page.keyboard.press('Control+w')
  await page.locator('[data-choice="discard"]').click()
  await expect.poll(() => copies(userData).length).toBe(0)
  expect(existsSync(join(recoveryDir(userData), 'session.json'))).toBe(false)
})

test('a clean exit leaves no copy and no list behind', async () => {
  const userData = tmpDir('press-e2e-rec-')
  launched = await launch(userData, { env: FAST })
  const { page, app } = launched
  await editGuide(page, copyFixture(GUIDE), 'Words I will not save.')
  await expect.poll(() => copies(userData).length, { timeout: 10_000 }).toBe(1)
  const closing = closeLikeUser(app)
  await page.locator('[data-choice="discard"]').click()
  await closing
  launched = null
  expect(copies(userData)).toEqual([])
  expect(existsSync(join(recoveryDir(userData), 'session.json'))).toBe(false)
})

test('after a forced kill the next start offers the text on the first screen; Open recovered brings it back marked as changed', async () => {
  const userData = tmpDir('press-e2e-rec-')
  const path = copyFixture(GUIDE)
  const original = readFileSync(path, 'utf8')
  launched = await launch(userData, { env: FAST })
  await editGuide(launched.page, path, 'Words typed before the crash.')
  await expect.poll(() => copies(userData).length, { timeout: 10_000 }).toBe(1)
  const recoveredText = await docText(launched.page)
  await kill(launched)
  expect(readFileSync(path, 'utf8')).toBe(original)

  launched = await relaunch(userData)
  const { page } = launched
  // The first screen is the Library, with the Recovery pane listing the document and when its copy was made.
  await expect(page.locator('#page-root > .page:not([hidden])')).toHaveAttribute('data-page', 'library')
  const item = page.locator('[data-recovery-item]')
  await expect(item).toHaveCount(1)
  await expect(item).toContainText('ClipWorks User Guide.md')
  await expect(item).toContainText(path)
  await expect(item.locator('.when')).toHaveText(/\d/)

  await page.locator('[data-recovery-open]').click()
  await expect(page.locator('#page-root > .page:not([hidden])')).toHaveAttribute('data-page', 'write')
  await expect.poll(() => docText(page)).toBe(recoveredText)
  expect(await docText(page)).toContain('Words typed before the crash.')
  expect((await docInfo(page))?.dirty).toBe(true)
  // Nothing was written to the file.
  expect(readFileSync(path, 'utf8')).toBe(original)
  // The tab holds the text and the copy is now that tab's own: it is there at once, and the Recovery pane is gone.
  await page.locator('[data-page-tab="library"]').click()
  await expect(page.locator('[data-recovery-item]')).toHaveCount(0)
  await expect(page.locator('.toolbar [data-pane-tab="recovery"]')).toHaveCount(0)
  expect(copies(userData)).toHaveLength(1)

  // Saving writes the file; the copy goes.
  await page.locator('[data-page-tab="write"]').click()
  await page.keyboard.press('Control+s')
  await expect.poll(async () => (await docInfo(page))?.dirty).toBe(false)
  expect(readFileSync(path, 'utf8')).toContain('Words typed before the crash.')
  await expect.poll(() => copies(userData).length).toBe(0)
})

test('Discard throws a left-over copy away, after asking; the next start has nothing to offer', async () => {
  const userData = tmpDir('press-e2e-rec-')
  launched = await launch(userData, { env: FAST })
  await editGuide(launched.page, copyFixture(GUIDE), 'Words to discard.')
  await expect.poll(() => copies(userData).length, { timeout: 10_000 }).toBe(1)
  await kill(launched)

  launched = await relaunch(userData)
  const { page } = launched
  await expect(page.locator('[data-recovery-item]')).toHaveCount(1)
  await page.locator('[data-recovery-discard]').click()
  // Asked first: Esc cancels and the copy stays.
  const ask = page.locator('.popup[role="dialog"]').filter({ hasText: 'Discard recovered text' })
  await expect(ask).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(ask).toHaveCount(0)
  await expect(page.locator('[data-recovery-item]')).toHaveCount(1)
  expect(copies(userData)).toHaveLength(1)
  // Enter runs the main button, DISCARD.
  await page.locator('[data-recovery-discard]').click()
  await expect(ask.getByRole('button', { name: 'Discard', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-recovery-item]')).toHaveCount(0)
  expect(copies(userData)).toEqual([])
  expect(existsSync(join(recoveryDir(userData), 'session.json'))).toBe(false)
  await closeLikeUser(launched.app)
  launched = null

  launched = await relaunch(userData)
  await expect(launched.page.locator('[data-recovery-item]')).toHaveCount(0)
})

test('a document that was never saved is offered too, and opens as a new document', async () => {
  const userData = tmpDir('press-e2e-rec-')
  launched = await launch(userData, { env: FAST })
  const { page } = launched
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.new'))
  // New TG document asks for a style first; Create takes the one picked (Paper).
  await page.locator('[data-new-create]').click()
  await page.locator('.doc-surface').first().waitFor()
  await page.locator('.doc-surface').first().click()
  await page.keyboard.type('A note that was never saved.')
  await expect.poll(() => copies(userData).length, { timeout: 10_000 }).toBe(1)
  await kill(launched)

  launched = await relaunch(userData)
  const item = launched.page.locator('[data-recovery-item]')
  await expect(item).toContainText('Never saved')
  await launched.page.locator('[data-recovery-open]').click()
  await expect.poll(() => docText(launched!.page)).toContain('A note that was never saved.')
  const info = await docInfo(launched.page)
  expect(info?.dirty).toBe(true)
  expect(info?.name).toBe('Untitled.md')
})
