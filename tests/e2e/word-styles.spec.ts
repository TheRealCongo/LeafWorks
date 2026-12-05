// Modify style for Word documents (pages/write/WordStyleDialog.tsx, store/words.ts modifyWordStyle): Heading 1 made
// bigger shows at once on every heading and only there, Ctrl+Z takes it back and Ctrl+Y brings it again, a save writes
// it into the style in styles.xml and a reopen keeps it (LibreOffice opens the file when it is installed), and a bigger
// Normal style lays the Print Layout sheets out again, more of them, until Undo brings the page count back.
import { execFileSync } from 'child_process'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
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

/**
 * A .docx as Google Docs saves one (Bugs B49): its styles carry no Quick Style flag (w:qFormat), and three of its
 * paragraphs are in the default style. A hidden style (w:semiHidden) is there too, and a fourth paragraph names a style
 * the file doesn't define, as a paragraph pasted from another document does (B50).
 */
function quickStyleFreeFile(): string {
  const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const style = (id: string, name: string, inner = ''): string => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>${inner}</w:style>`
  const p = (t: string): string => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`
  const parts: Record<string, string> = {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    'word/styles.xml':
      `${head}<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="normal"/></w:style>` +
      style('Heading1', 'heading 1', '<w:pPr><w:spacing w:before="400" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/></w:rPr>') +
      style('Title', 'Title', '<w:rPr><w:sz w:val="52"/></w:rPr>') +
      style('Quiet', 'Quiet', '<w:semiHidden/>') +
      '</w:styles>',
    'word/document.xml': `${head}<w:document xmlns:w="${w}"><w:body>${p('Alpha paragraph.')}${p('Bravo paragraph.')}${p('Charlie paragraph.')}<w:p><w:pPr><w:pStyle w:val="Pasted"/></w:pPr><w:r><w:t>Delta paragraph.</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`
  }
  const path = join(tmpDir('press-e2e-wstyles-'), 'From Google Docs.docx')
  writeFileSync(path, zipSync(Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, strToU8(v)]))))
  return path
}

test('A file with no Quick Styles offers its headings and Title, Undo takes a style back, a mixed selection and the keys pick a style, and the save keeps them', async () => {
  launched = await launch()
  const { page } = launched
  const path = quickStyleFreeFile()
  await page.evaluate((p) => (globalThis as any).__press.open(p), path)
  await bar(page).waitFor()
  const list = page.locator('[data-word-field="style"]')
  const styles = async (): Promise<(string | null)[]> => ((await hook<any>(page, 'json')).content as any[]).filter((n) => n.type === 'wParagraph').map((n) => n.attrs.style ?? null)

  // Normal on its own, then More styles by name; the hidden style is left out.
  expect(await list.locator(':scope > option').evaluateAll((os) => os.map((o: any) => o.value))).toEqual(['Normal'])
  expect(await list.locator('optgroup[label="More styles"] option').evaluateAll((os) => os.map((o: any) => [o.value, o.textContent]))).toEqual([
    ['Heading1', 'Heading 1'],
    ['Title', 'Title']
  ])

  // Heading 1 on the second paragraph, and Ctrl+Z takes it back.
  expect(await hook<boolean>(page, 'caretAfter', 'Bravo paragraph.')).toBe(true)
  await list.selectOption('Heading1')
  await expect.poll(styles).toEqual([null, 'Heading1', null, 'Pasted'])
  await expect(list).toHaveValue('Heading1')
  await page.keyboard.press('Control+z')
  await expect.poll(styles).toEqual([null, null, null, 'Pasted'])
  await expect(list).toHaveValue('Normal')

  // Title on the first paragraph. Over it and the next one the list shows Mixed, and Title then goes on both.
  expect(await hook<boolean>(page, 'caretAfter', 'Alpha paragraph.')).toBe(true)
  await list.selectOption('Title')
  await expect.poll(styles).toEqual(['Title', null, null, 'Pasted'])
  expect(await hook<boolean>(page, 'selectBetween', ['Alpha paragraph.', 'Bravo paragraph.'])).toBe(true)
  await expect(list).toHaveValue('')
  await list.selectOption('Title')
  await expect.poll(styles).toEqual(['Title', 'Title', null, 'Pasted'])
  await expect(list).toHaveValue('Title')

  // A style the file doesn't define shows by its id, and picking Normal, the list's first entry, still applies.
  expect(await hook<boolean>(page, 'caretAfter', 'Delta paragraph.')).toBe(true)
  await expect(list).toHaveValue('Pasted')
  await expect(list.locator('option[value="Pasted"]')).toBeDisabled()
  await expect(list.locator('option[value="Pasted"]')).toHaveText('Pasted (not in this document)')
  await list.selectOption('Normal')
  await expect.poll(styles).toEqual(['Title', 'Title', null, null])

  // With the keys: Paragraph style (Ctrl+K) puts the keyboard in the list, typing "He" picks Heading 1 and the keys
  // stay in the list (the text is untouched), and Enter goes back to the text.
  expect(await hook<boolean>(page, 'caretAfter', 'Charlie paragraph.')).toBe(true)
  await page.evaluate(() => (globalThis as any).__press.runCommand('word.style'))
  await expect(list).toBeFocused()
  await page.keyboard.type('He')
  await expect.poll(styles).toEqual(['Title', 'Title', 'Heading1', null])
  await expect(list).toBeFocused()
  expect(await hook<string>(page, 'text')).toContain('Charlie paragraph.')
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => !!(globalThis as any).document.activeElement?.isContentEditable)).toBe(true)

  // The save writes them into the file.
  await hook(page, 'saveTo', path)
  await expect.poll(() => dirty(page)).toBe(false)
  const xml = strFromU8(unzipSync(new Uint8Array(readFileSync(path)))['word/document.xml'])
  expect(xml.match(/<w:pStyle w:val="Title"\/>/g)).toHaveLength(2)
  expect(xml).toContain('<w:pStyle w:val="Heading1"/>')
  expect(xml).not.toContain('Pasted')
})
