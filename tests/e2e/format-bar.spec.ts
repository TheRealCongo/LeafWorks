// The formatting bar above the text: bold, italic, link, the paragraph style picker, bullets and numbered paragraphs,
// page break and chapter, each writing TG Markdown and undone in one step; the tooltips say what each button does, its
// shortcut, and why it can't run; it keeps the caret in the text and fits the smallest window.
import { writeFileSync } from 'fs'
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { GUIDE, copyFixture, cursorAtEnd, docText, openDoc, selectWords } from './docs'
import { launch, tmpDir, type Launched } from './helpers'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

const bar = (page: Page) => page.locator('[data-format-bar]')
const btn = (page: Page, id: string) => page.locator(`[data-format-bar] [data-command="${id}"]`)
const tip = (page: Page) => page.locator('[role="tooltip"]')

/** Whether the focus (and so the caret) is in the document's text. */
const inText = (page: Page): Promise<boolean> => page.evaluate(() => !!(globalThis as any).document.activeElement?.closest('.ProseMirror'))

async function openGuide(): Promise<Page> {
  launched = await launch()
  await openDoc(launched.page, copyFixture(GUIDE))
  return launched.page
}

test('the bar sits above the text; bold and italic keep the caret in the text and one Ctrl+Z takes each back', async () => {
  const page = await openGuide()
  const before = (await docText(page))!
  await cursorAtEnd(page, '1-5')
  await expect(bar(page)).toBeVisible()
  // Between the document tabs and the text, inside the Editor pane.
  const box = (await bar(page).boundingBox())!
  const text = (await page.locator('[data-pane="editor"] .doc-scroll').boundingBox())!
  expect(box.y + box.height).toBeLessThanOrEqual(text.y + 1)
  await expect(btn(page, 'write.turnInto')).toContainText('Paragraph')

  await selectWords(page, '1-5', 'progress bar')
  await btn(page, 'write.bold').click()
  await expect.poll(() => docText(page)).toContain('**Finish.** The **progress bar** shows')
  await expect(btn(page, 'write.bold')).toHaveAttribute('aria-pressed', 'true')
  expect(await inText(page)).toBe(true)
  await page.keyboard.press('Control+z')
  await expect.poll(() => docText(page)).toBe(before)

  await selectWords(page, '1-5', 'progress bar')
  await btn(page, 'write.italic').click()
  await expect.poll(() => docText(page)).toContain('The *progress bar* shows')
  await expect(btn(page, 'write.italic')).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Control+z')
  await expect.poll(() => docText(page)).toBe(before)
  // Undo in the bar is greyed once there is nothing left to undo.
  await expect(btn(page, 'edit.undo')).toHaveAttribute('aria-disabled', 'true')
})

test('Link links the selected words, or asks for the words when nothing is selected, and changes or removes a link', async () => {
  const page = await openGuide()
  await selectWords(page, '1-5', 'progress bar')
  await btn(page, 'write.link').click()
  const dialog = page.locator('.lw-form-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('[data-field="text"]')).toHaveCount(0)
  // An address that is not http or https is refused, with the reason.
  await dialog.locator('[data-field="href"]').fill('example.test')
  await dialog.locator('[data-dialog-ok]').click()
  await expect(dialog.locator('[role="alert"]')).toContainText('https://')
  await dialog.locator('[data-field="href"]').fill('https://example.test/guide')
  await dialog.locator('[data-dialog-ok]').click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => docText(page)).toContain('The [progress bar](https://example.test/guide) shows')

  // Nothing selected, outside a link: the words are asked for too.
  await cursorAtEnd(page, '1-5')
  await page.keyboard.type(' See ')
  await btn(page, 'write.link').click()
  await dialog.locator('[data-field="text"]').fill('the download page')
  await dialog.locator('[data-field="href"]').fill('https://example.test/download')
  await dialog.locator('[data-dialog-ok]').click()
  await expect.poll(() => docText(page)).toContain('See [the download page](https://example.test/download)')
  // What is typed next goes after the link, not into it.
  await page.keyboard.type('.')
  await expect.poll(() => docText(page)).toMatch(/See \[the download page\]\(https:\/\/example\.test\/download\)\.\n/)

  // In a link: Change link offers Remove link.
  await selectWords(page, '1-5', 'progress')
  await btn(page, 'write.link').click()
  await expect(dialog.locator('[data-field="href"]')).toHaveValue('https://example.test/guide')
  await dialog.locator('[data-link-remove]').click()
  await expect.poll(() => docText(page)).toContain('The progress bar shows')
})

test('the paragraph style picker, Bullet list and Numbered paragraph change the block; Page break and Chapter insert', async () => {
  const page = await openGuide()
  await cursorAtEnd(page, '1-5')

  await btn(page, 'write.turnInto').click()
  const menu = page.locator('.popmenu')
  await expect(menu).toBeVisible()
  // Each choice says what it is and the Markdown typed for it.
  await expect(menu.locator('[data-command="write.turnInto.band"]')).toContainText('A heading bar that starts a section')
  await expect(menu.locator('[data-command="write.turnInto.subhead"] .kbd')).toHaveText('###')
  await menu.locator('[data-command="write.turnInto.subhead"]').click()
  await expect.poll(() => docText(page)).toMatch(/^### \*\*Finish\.\*\* The progress bar shows/m)
  await expect(btn(page, 'write.turnInto')).toContainText('Subhead')
  await page.keyboard.press('Control+z')
  await expect(btn(page, 'write.turnInto')).toContainText('Paragraph')

  // Bullet list: a bullet, and back to a numbered paragraph.
  await btn(page, 'write.bulletList').click()
  await expect.poll(() => docText(page)).toMatch(/^- \*\*Finish\.\*\* The progress bar shows/m)
  await expect(btn(page, 'write.bulletList')).toHaveAttribute('aria-pressed', 'true')
  await btn(page, 'write.bulletList').click()
  await expect.poll(() => docText(page)).toMatch(/^1-5\. \*\*Finish\.\*\* The progress bar shows/m)

  // Numbered paragraph: its number comes off, the next paragraph takes it up, and back.
  await expect(btn(page, 'write.numbered')).toHaveAttribute('aria-pressed', 'true')
  await btn(page, 'write.numbered').click()
  await expect.poll(() => docText(page)).toMatch(/^\*\*Finish\.\*\* The progress bar shows/m)
  expect(await docText(page)).toMatch(/^1-5\. \*\*Installer errors\.\*\*/m)
  await btn(page, 'write.numbered').click()
  await expect.poll(() => docText(page)).toMatch(/^1-5\. \*\*Finish\.\*\*/m)

  // Chapter: a menu, then the title and header words; what follows belongs to the new chapter.
  await cursorAtEnd(page, '1-5')
  await btn(page, 'write.insertPart').click()
  await expect(menu.locator('[data-command="write.insertPreface"]')).toHaveAttribute('aria-disabled', 'true')
  await menu.locator('[data-command="write.insertChapter"]').click()
  const dialog = page.locator('.lw-form-dialog')
  await dialog.locator('[data-field="title"]').fill('Probe chapter')
  await dialog.locator('[data-field="header"]').fill('one two three four')
  await dialog.locator('[data-dialog-ok]').click()
  await expect(dialog.locator('[role="alert"]')).toContainText('1 to 3 words')
  await dialog.locator('[data-field="header"]').fill('Probe Words')
  await dialog.locator('[data-dialog-ok]').click()
  await expect.poll(() => docText(page)).toMatch(/^# Chapter 2 - Probe chapter\n<!-- header: Probe Words -->\n\n2-1\. \*\*Installer errors\.\*\*/m)
  expect(await docText(page)).toMatch(/^# Chapter 3 - The Media Page$/m)
  expect(await inText(page)).toBe(true)

  // Page break after the block with the caret (the caret went on to 2-1).
  await btn(page, 'write.insertPageBreak').click()
  await expect.poll(() => docText(page)).toMatch(/^2-1\. \*\*Installer errors\.\*\*.*\n\n<!-- pagebreak -->\n\n/m)
})

test('tooltips say what a button does, its shortcut, and why it is greyed', async () => {
  launched = await launch()
  const { page } = launched
  const plain = join(tmpDir('press-e2e-plain-'), 'Plain.md')
  writeFileSync(plain, '---\ntitle: Plain\n---\n\n## A band\n\nA paragraph with no chapter before it.\n')
  await openDoc(page, plain)
  await page.locator('.doc-surface [data-tg="para"]').click()

  await btn(page, 'write.bold').hover()
  await expect(tip(page)).toBeVisible({ timeout: 1500 })
  await expect(tip(page)).toContainText('Bold')
  await expect(tip(page)).toContainText('Ctrl+B')
  await expect(tip(page)).toContainText('Makes the selected words bold')

  // No chapter in this document: a paragraph can't be numbered, and the bar says why.
  const numbered = btn(page, 'write.numbered')
  await expect(numbered).toHaveAttribute('aria-disabled', 'true')
  await page.mouse.move(2, 2)
  await numbered.hover()
  await expect(tip(page)).toContainText('inside a chapter or appendix')
  // A greyed button still takes the click (Playwright waits for an enabled one unless forced) and says why.
  await numbered.click({ force: true })
  await expect(page.locator('[data-notice="warn"]')).toContainText('inside a chapter or appendix')

  // Bullet levels only apply to bullets.
  await expect(btn(page, 'write.bullet.levelDown')).toHaveAttribute('data-why', 'Put the cursor in a bullet first.')
})

test('Escape gives the focus back to the text, Focus hides the bar, and it fits the smallest window', async () => {
  const page = await openGuide()
  await cursorAtEnd(page, '1-5')
  await btn(page, 'write.italic').focus()
  await page.keyboard.press('Escape')
  expect(await inText(page)).toBe(true)

  await page.keyboard.press('F11')
  await expect(bar(page)).toBeHidden()
  await page.keyboard.press('F11')
  await expect(bar(page)).toBeVisible()

  // 1100 x 700 is the smallest the window goes: every button is on screen inside the bar, which wraps rather than cuts off.
  await launched!.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1100, 700))
  await expect.poll(() => page.evaluate(() => (globalThis as any).innerWidth)).toBeLessThanOrEqual(1100)
  const fit = await page.evaluate(() => {
    const g = globalThis as any
    const row = g.document.querySelector('[data-format-bar]').getBoundingClientRect()
    const buttons = [...g.document.querySelectorAll('[data-format-bar] button')].map((b: any) => b.getBoundingClientRect())
    return { count: buttons.length, outside: buttons.filter((r: any) => r.width === 0 || r.left < row.left - 0.5 || r.right > row.right + 0.5).length }
  })
  expect(fit.count).toBe(16)
  expect(fit.outside).toBe(0)
})
