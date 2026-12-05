// Modify style for Word documents (pages/write/WordStyleDialog.tsx, store/words.ts modifyWordStyle): Heading 1 made
// bigger shows at once on every heading and only there, Ctrl+Z takes it back and Ctrl+Y brings it again, a save writes
// it into the style in styles.xml and a reopen keeps it (LibreOffice opens the file when it is installed), and a bigger
// Normal style lays the Print Layout sheets out again, more of them, until Undo brings the page count back.
import { execFileSync } from 'child_process'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { strFromU8, unzipSync } from 'fflate'
import { expect, test, type Page } from '@playwright/test'
import { launch, tmpDir, type Launched } from './helpers'
import { queuePick } from './pdfs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

const bar = (page: Page) => page.locator('[data-word-bar]')
const btn = (page: Page, id: string) => page.locator(`[data-word-bar] [data-command="${id}"]`)
const hook = <T>(page: Page, fn: string, arg?: unknown): Promise<T> => page.evaluate(([f, a]) => (globalThis as any).__press.word[f as string](a), [fn, arg] as const)
const dirty = (page: Page): Promise<boolean> => page.evaluate(() => {
  const st = (globalThis as any).__press.word.store.getState()
  return !!st.docs.find((d: any) => d.id === st.focused)?.dirty
})
/** The font size (CSS px) the page draws its k-th paragraph in. */
const sizeOf = (page: Page, k: number): Promise<number> => page.evaluate((n) => {
  const g = globalThis as any
  return parseFloat(g.getComputedStyle(g.document.querySelectorAll('.lw-word-page .lw-wp')[n]).fontSize)
}, k)
const dialog = (page: Page) => page.locator('.lw-style-dialog')

async function newWord(page: Page): Promise<void> {
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.newWord'))
  await bar(page).waitFor()
}

/** Puts the caret after these words and opens Modify style for the paragraph's style. */
async function modify(page: Page, words: string, style: string): Promise<void> {
  expect(await hook<boolean>(page, 'caretAfter', words)).toBe(true)
  await page.waitForTimeout(100)
  await btn(page, 'word.modifyStyle').click()
  await expect(dialog(page).locator(`[data-style-dialog="${style}"]`)).toBeVisible()
}

const SOFFICE = ['C:/Program Files/LibreOffice/program/soffice.com', 'C:/Program Files (x86)/LibreOffice/program/soffice.com', '/usr/bin/soffice'].find((p) => existsSync(p))

/** The text LibreOffice reads from the file (it converts it, hidden, with a profile of its own), or null without it. */
function libreOfficeText(path: string): string | null {
  if (!SOFFICE) return null
  const out = tmpDir('press-e2e-lo-')
  const profile = `file:///${tmpDir('press-e2e-lo-profile-').replace(/\\/g, '/')}`
  execFileSync(SOFFICE, [`-env:UserInstallation=${profile}`, '--headless', '--norestore', '--nologo', '--convert-to', 'txt:Text (encoded):UTF8', '--outdir', out, path], { windowsHide: true, timeout: 120_000, stdio: 'ignore' })
  const txt = join(out, path.split(/[\\/]/).pop()!.replace(/\.docx$/i, '.txt'))
  return existsSync(txt) ? readFileSync(txt, 'utf8') : ''
}

test('Modify style: Heading 1 at 24 pt shows at once, Ctrl+Z takes it back, and save and reopen keep it', async () => {
  launched = await launch()
  const { page } = launched
  await newWord(page)
  await page.locator('.lw-word-page').click()
  await page.locator('[data-word-field="style"]').selectOption('Heading1')
  await page.locator('.lw-word-page').click()
  await page.keyboard.type('Training Plan')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Body text here.')
  // Heading 1 is 16 pt in a new document (21.33 px).
  expect(await sizeOf(page, 0)).toBeCloseTo((16 * 4) / 3, 1)
  const body = await sizeOf(page, 1)

  await modify(page, 'Training Plan', 'Heading1')
  await expect(dialog(page).locator('[data-style-field="size"]')).toHaveValue('16')
  await expect(dialog(page).locator('[data-style-field="bold"]')).toBeChecked()
  await dialog(page).locator('[data-style-field="size"]').fill('24')
  await dialog(page).locator('[data-dialog-ok]').click()
  await expect(dialog(page)).toHaveCount(0)
  await expect.poll(() => sizeOf(page, 0)).toBeCloseTo(32, 1)
  expect(await sizeOf(page, 1)).toBe(body)
  expect(await dirty(page)).toBe(true)

  // One Ctrl+Z takes the change back and leaves the text; Ctrl+Y brings it again.
  await page.keyboard.press('Control+z')
  await expect.poll(() => sizeOf(page, 0)).toBeCloseTo((16 * 4) / 3, 1)
  expect(await hook<string>(page, 'text')).toBe('Training Plan\nBody text here.')
  await page.keyboard.press('Control+y')
  await expect.poll(() => sizeOf(page, 0)).toBeCloseTo(32, 1)

  const out = join(tmpDir('press-e2e-word-styles-'), 'Styled.docx')
  await queuePick(page, 'docsave', out)
  await page.keyboard.press('Control+s')
  await expect.poll(() => existsSync(out)).toBe(true)
  await expect.poll(() => dirty(page)).toBe(false)
  const styles = strFromU8(unzipSync(new Uint8Array(readFileSync(out)))['word/styles.xml'])
  const styleXml = (id: string): string => new RegExp(`<w:style\\b[^>]*w:styleId="${id}"[^>]*>[\\s\\S]*?</w:style>`).exec(styles)![0]
  expect(styleXml('Heading1')).toContain('<w:sz w:val="48"/><w:szCs w:val="48"/>')
  // Heading 2 keeps its own size.
  expect(styleXml('Heading2')).toContain('<w:sz w:val="28"/><w:szCs w:val="28"/>')
  await page.keyboard.press('Control+w')
  await expect(bar(page)).toHaveCount(0)

  await page.evaluate((p) => (globalThis as any).__press.open(p), out)
  await bar(page).waitFor()
  await expect.poll(() => sizeOf(page, 0)).toBeCloseTo(32, 1)
  await modify(page, 'Training Plan', 'Heading1')
  await expect(dialog(page).locator('[data-style-field="size"]')).toHaveValue('24')
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  expect(await dirty(page)).toBe(false)
  const lo = libreOfficeText(out)
  if (lo !== null) expect(lo.replace(/\r/g, '')).toMatch(/Training Plan\n.*Body text here\./)
  else test.info().annotations.push({ type: 'LibreOffice', description: 'not installed: the file was not opened in it' })
})

test('Modify style on Normal lays the Print Layout sheets out again, and Undo brings the page count back', async () => {
  launched = await launch()
  const { page } = launched
  await newWord(page)
  const para = (text: string) => ({ type: 'wParagraph', content: [{ type: 'text', text }] })
  await hook(page, 'load', { type: 'doc', content: Array.from({ length: 60 }, (_, i) => para(`Line ${i + 1} of the long document.`)) })
  const pages = async (): Promise<number> => {
    const l = await hook<{ pages: number | null; pending: boolean; sheets: unknown[] }>(page, 'layout')
    return l.pages && l.sheets.length === l.pages && !l.pending ? l.pages : 0
  }
  await expect.poll(pages, { timeout: 30_000 }).toBeGreaterThan(1)
  const before = await pages()
  const normal = await sizeOf(page, 59)
  // Keys reach the page in the hidden test window only after it was clicked once.
  await page.locator('.lw-word-page').click()

  await modify(page, 'Line 5 of', 'Normal')
  await dialog(page).locator('[data-style-field="size"]').fill('22')
  await dialog(page).locator('[data-style-field="after"]').fill('12')
  await dialog(page).locator('[data-dialog-ok]').click()
  await expect(dialog(page)).toHaveCount(0)
  // Every paragraph in Normal follows, and there are more sheets, one per page.
  await expect.poll(() => sizeOf(page, 59)).toBeCloseTo((22 * 4) / 3, 1)
  await expect.poll(pages, { timeout: 30_000 }).toBeGreaterThan(before)

  await page.keyboard.press('Control+z')
  await expect.poll(() => sizeOf(page, 59)).toBe(normal)
  await expect.poll(pages, { timeout: 30_000 }).toBe(before)
})
