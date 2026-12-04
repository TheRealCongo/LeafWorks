// Word documents (.docx) on the Write page: the Word bar in place of the TG bar, formatting from the bar saved into
// the file, a new document saved and opened again, the table tools, tooltips and Undo, and the parts of the package
// LeafWorks doesn't edit left as they were. Every file LeafWorks writes is opened by LibreOffice (hidden) when it is
// installed.
import { execFileSync } from 'child_process'
import { copyFileSync, existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { strFromU8, unzipSync } from 'fflate'
import { expect, test, type Page } from '@playwright/test'
import { GUIDE, ROOT, copyFixture, openDoc } from './docs'
import { launch, tmpDir, type Launched } from './helpers'
import { queuePick } from './pdfs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

const FIXTURE = join(ROOT, 'tests/fixtures/word/briefing-libreoffice.docx')
const PNG = join(ROOT, 'tests/fixtures/word/square.png')

function copyWord(): string {
  const to = join(tmpDir('press-e2e-word-'), 'Briefing.docx')
  copyFileSync(FIXTURE, to)
  return to
}

const bar = (page: Page) => page.locator('[data-word-bar]')
const btn = (page: Page, id: string) => page.locator(`[data-word-bar] [data-command="${id}"]`)
const hook = <T>(page: Page, fn: string, arg?: unknown): Promise<T> => page.evaluate(([f, a]) => (globalThis as any).__press.word[f as string](a), [fn, arg] as const)
const wordText = (page: Page): Promise<string> => hook<string>(page, 'text')
const dirty = (page: Page): Promise<boolean> => page.evaluate(() => {
  const st = (globalThis as any).__press.word.store.getState()
  return !!st.docs.find((d: any) => d.id === st.focused)?.dirty
})

async function openWord(page: Page, path: string): Promise<void> {
  await page.evaluate((p) => (globalThis as any).__press.open(p), path)
  await bar(page).waitFor()
}

function parts(path: string): Record<string, Uint8Array> {
  return unzipSync(new Uint8Array(readFileSync(path)))
}
const documentXml = (path: string): string => strFromU8(parts(path)['word/document.xml'])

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

test('a .docx gets the Word bar and a .md beside it the TG bar; the tabs switch them', async () => {
  launched = await launch()
  const { page } = launched
  await openWord(page, copyWord())
  await expect(page.locator('[data-format-bar]')).toHaveCount(0)
  await expect(page.locator('.lw-word-page')).toContainText('Range Day Briefing')
  await expect(page.locator('.readout[data-readout="style"] .val')).toHaveText('Word document')
  await expect(page.locator('.readout[data-readout="doc"] .val')).toHaveText('Briefing.docx')
  // Its own styles: the title is drawn bigger than the body text.
  const sizes = await page.evaluate(() => {
    const g = globalThis as any
    const ps = [...g.document.querySelectorAll('.lw-word-page .lw-wp')]
    return ps.slice(0, 3).map((p: any) => parseFloat(g.getComputedStyle(p).fontSize))
  })
  expect(sizes[0]).toBeGreaterThan(sizes[2])
  const wordId = await page.evaluate(() => (globalThis as any).__press.word.store.getState().focused as string)

  await openDoc(page, copyFixture(GUIDE))
  await expect(page.locator('[data-format-bar]')).toBeVisible()
  await expect(bar(page)).toHaveCount(0)
  await expect(page.locator('.readout[data-readout="style"] .val')).not.toHaveText('Word document')

  await page.locator(`[data-doc-tab="${wordId}"]`).click()
  await expect(bar(page)).toBeVisible()
  await expect(page.locator('[data-format-bar]')).toHaveCount(0)
  // The TG tools have no document while the Word one is in front.
  expect(await page.evaluate(() => (globalThis as any).__press.available('write.bold'))).toBe(false)
  expect(await page.evaluate(() => (globalThis as any).__press.available('word.bold'))).toBe(true)
})

test('formatting from the Word bar is saved into the .docx, and LibreOffice opens it', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyWord()
  const before = parts(path)
  await openWord(page, path)

  expect(await hook<boolean>(page, 'select', 'platoon')).toBe(true)
  for (const id of ['word.bold', 'word.italic', 'word.underline']) await btn(page, id).click()
  await expect(btn(page, 'word.bold')).toHaveAttribute('aria-pressed', 'true')
  await page.locator('[data-word-field="font"]').selectOption('Georgia')
  await page.locator('[data-word-field="size"]').fill('18')
  await page.locator('[data-word-field="size"]').press('Enter')
  await btn(page, 'word.fontColorMenu').click()
  await page.locator('.lw-word-palette [data-colour="0070C0"]').click()
  await btn(page, 'word.highlightMenu').click()
  await page.locator('.lw-word-palette [data-colour="green"]').click()
  await expect(page.locator('.lw-word-page strong em u, .lw-word-page strong u, .lw-word-page em strong')).not.toHaveCount(0)

  await hook(page, 'caretAfter', 'Before the break')
  await btn(page, 'word.alignCenter').click()
  await expect(btn(page, 'word.alignCenter')).toHaveAttribute('aria-pressed', 'true')
  await hook(page, 'caretAfter', 'Page two text.')
  await btn(page, 'word.numbering').click()
  await expect(btn(page, 'word.numbering')).toHaveAttribute('aria-pressed', 'true')

  // A link on selected words, through the Link dialog.
  await hook(page, 'select', 'Struck')
  await btn(page, 'word.link').click()
  const dialog = page.locator('.lw-form-dialog')
  await dialog.locator('[data-field="href"]').fill('https://example.test/range')
  await dialog.locator('[data-dialog-ok]').click()
  await expect(page.locator('.lw-word-page a[href="https://example.test/range"]')).toHaveText('Struck')

  // A table through its dialog, typed into.
  await hook(page, 'caretAfter', 'Page two text.')
  await btn(page, 'word.insertTable').click()
  await page.locator('.table-dialog [data-table-size="rows"]').fill('2')
  await page.locator('.table-dialog [data-table-size="columns"]').fill('2')
  await page.locator('.table-dialog [data-dialog-ok]').click()
  await expect(page.locator('.lw-word-page table')).toHaveCount(2)
  await page.keyboard.type('cellA')
  await page.keyboard.press('Tab')
  await page.keyboard.type('cellB')

  // A picture from a file, and a page break.
  await queuePick(page, 'open', [PNG])
  await btn(page, 'word.insertPicture').click()
  await expect(page.locator('.lw-word-page img.lw-wimg')).toHaveCount(2)
  await btn(page, 'word.pageBreak').click()
  expect(await dirty(page)).toBe(true)

  await page.keyboard.press('Control+s')
  await expect.poll(() => dirty(page)).toBe(false)

  const after = parts(path)
  const xml = strFromU8(after['word/document.xml'])
  expect(xml).toMatch(/<w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia"\/>/)
  expect(xml).toContain('<w:sz w:val="36"/>')
  expect(xml).toContain('<w:color w:val="0070C0"/>')
  expect(xml).toContain('<w:highlight w:val="green"/>')
  expect(xml).toMatch(/<w:t>platoon<\/w:t>/)
  expect(xml).toContain('<w:jc w:val="center"/>')
  expect((xml.match(/<w:tbl>/g) ?? []).length).toBe(2)
  expect(xml).toContain('<w:t>cellA</w:t>')
  expect(xml).toContain('<w:t>cellB</w:t>')
  expect((xml.match(/w:type="page"/g) ?? []).length).toBeGreaterThanOrEqual(2)
  expect(strFromU8(after['word/_rels/document.xml.rels'])).toContain('Target="https://example.test/range" TargetMode="External"')
  expect(Object.keys(after).filter((k) => k.startsWith('word/media/'))).toHaveLength(2)
  // The parts LeafWorks doesn't edit are written back byte for byte.
  for (const part of ['word/fontTable.xml', 'word/theme/theme1.xml', 'word/settings.xml', 'docProps/core.xml', 'docProps/app.xml', 'word/media/image1.png']) {
    expect(Buffer.from(after[part]).equals(Buffer.from(before[part])), `${part} is unchanged`).toBe(true)
  }

  const lo = libreOfficeText(path)
  if (lo === null) test.info().annotations.push({ type: 'LibreOffice', description: 'not installed: the file was not opened in it' })
  else {
    expect(lo).toContain('platoon')
    expect(lo).toContain('cellA')
    expect(lo).toContain('Range Day Briefing')
  }
})

test('a new Word document: a heading, Enter gives the normal style, Save as writes it, and it opens again', async () => {
  launched = await launch()
  const { page } = launched
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.newWord'))
  await bar(page).waitFor()
  await page.locator('.lw-word-page').click()
  await page.locator('[data-word-field="style"]').selectOption('Heading1')
  await page.locator('.lw-word-page').click()
  await page.keyboard.type('Training Plan')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Body text here.')
  await btn(page, 'word.bullets').click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Second point')
  const json = await hook<any>(page, 'json')
  expect(json.content.map((p: any) => [p.attrs.style, p.attrs.numId !== null])).toEqual([['Heading1', false], [null, true], [null, true]])

  const out = join(tmpDir('press-e2e-word-new-'), 'Training plan.docx')
  await queuePick(page, 'docsave', out)
  await page.keyboard.press('Control+s')
  await expect.poll(() => existsSync(out)).toBe(true)
  await expect(page.locator('.readout[data-readout="doc"] .val')).toHaveText('Training plan.docx')
  await page.keyboard.press('Control+w')
  await expect(bar(page)).toHaveCount(0)

  await openWord(page, out)
  expect(await wordText(page)).toBe('Training Plan\nBody text here.\nSecond point')
  const again = await hook<any>(page, 'json')
  expect(again.content[0].attrs.style).toBe('Heading1')
  expect(again.content[1].attrs.numId).toBe(again.content[2].attrs.numId)
  expect(documentXml(out)).toContain('<w:pStyle w:val="Heading1"/>')
  const lo = libreOfficeText(out)
  if (lo !== null) expect(lo.replace(/\r/g, '')).toMatch(/Training Plan\n.*Body text here\.\n.*Second point/)
})

test('table tools show in a table, tooltips say what and why, Undo takes a change back, closing asks about changes', async () => {
  launched = await launch()
  const { page } = launched
  await openWord(page, copyWord())

  await btn(page, 'word.underline').hover()
  const tip = page.locator('[role="tooltip"]')
  await expect(tip).toBeVisible({ timeout: 1500 })
  await expect(tip).toContainText('Underline')
  await expect(tip).toContainText('Ctrl+U')
  await expect(tip).toContainText('Underlines the selected words')
  await page.mouse.move(2, 2)
  // Nothing to redo yet: greyed, with the reason.
  await expect(btn(page, 'word.redo')).toHaveAttribute('aria-disabled', 'true')
  await expect(btn(page, 'word.redo')).toHaveAttribute('data-why', 'Nothing to redo.')

  await hook(page, 'caretAfter', 'Before the break')
  await expect(page.locator('.lw-word-table-tools')).toHaveCount(0)
  await hook(page, 'caretAfter', 'Lane 1')
  await expect(page.locator('.lw-word-table-tools')).toBeVisible()
  const rows = (): Promise<number> => page.locator('.lw-word-page table').first().locator('tr').count()
  const n = await rows()
  await btn(page, 'word.rowBelow').click()
  await expect.poll(rows).toBe(n + 1)
  await btn(page, 'word.colRight').click()
  await expect(page.locator('.lw-word-page table').first().locator('tr').first().locator('td')).toHaveCount(4)
  await btn(page, 'word.undo').click()
  await expect(page.locator('.lw-word-page table').first().locator('tr').first().locator('td')).toHaveCount(3)
  await page.keyboard.press('Control+z')
  await expect.poll(rows).toBe(n)

  await page.keyboard.type('x')
  await page.keyboard.press('Control+w')
  await expect(page.locator('[data-choice="cancel"]')).toBeVisible()
  await page.locator('[data-choice="cancel"]').click()
  await expect(bar(page)).toBeVisible()
})

test('Export PDF (Ctrl+E) prints a Word document to a PDF with its page break', async () => {
  launched = await launch()
  const { page } = launched
  await openWord(page, copyWord())
  await expect(page.locator('[data-file-action="export"]')).toBeVisible()
  const out = join(tmpDir('press-e2e-word-pdf-'), 'Briefing.pdf')
  await queuePick(page, 'docsave', out)
  await page.keyboard.press('Control+e')
  await expect.poll(() => existsSync(out), { timeout: 30_000 }).toBe(true)
  await expect(page.locator('[data-notice="ok"]')).toContainText('Exported Briefing.pdf')
  const pdf = readFileSync(out).toString('latin1')
  expect(pdf.startsWith('%PDF')).toBe(true)
  // The fixture has one page break: two pages.
  expect((pdf.match(/\/Type\s*\/Page[^s]/g) ?? []).length).toBe(2)
})

test('Find and replace (Ctrl+H) works in a Word document, and Replace all is saved', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyWord()
  await openWord(page, path)
  await page.locator('.lw-word-page').click()
  await page.keyboard.press('Control+h')
  const findBar = page.locator('.find-bar')
  await expect(findBar).toBeVisible()
  // A Word document's blocks aren't TG's: the search covers the document or the selection.
  await expect(findBar.locator('[data-find-scope] option')).toHaveCount(2)
  await findBar.locator('input[placeholder="Find"]').fill('Lane')
  // "live-fire lanes" matches too, until Match case is on.
  await expect(findBar.locator('[data-find-count]')).toContainText('of 4')
  await findBar.locator('[data-find-opt="matchCase"]').click()
  await expect(findBar.locator('[data-find-count]')).toContainText('of 3')
  await expect(page.locator('.lw-word-page .find-hit')).toHaveCount(3)
  await findBar.locator('input[placeholder="Replace with"]').fill('Row')
  await findBar.getByRole('button', { name: 'Replace all' }).click()
  await expect.poll(() => wordText(page)).toContain('Row 1')
  expect(await wordText(page)).not.toContain('Lane')
  expect(await wordText(page)).toContain('live-fire lanes')
  await page.keyboard.press('Control+s')
  await expect.poll(() => dirty(page)).toBe(false)
  expect(documentXml(path)).toContain('<w:t>Row 1</w:t>')
})

test('Page setup: A4 landscape with narrow margins shows at once and is saved into the document', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyWord()
  await openWord(page, path)
  const width = (): Promise<number> => page.locator('.lw-word-page').evaluate((el) => Math.round((el as any).getBoundingClientRect().width))
  const before = await width()
  await btn(page, 'word.pageSetup').click()
  const dialog = page.locator('.lw-form-dialog')
  await dialog.locator('[data-page="paper"]').selectOption('a4')
  await dialog.locator('[data-page="orientation"]').selectOption('landscape')
  await dialog.locator('[data-page="margins"]').selectOption('narrow')
  await dialog.locator('[data-dialog-ok]').click()
  await expect(dialog).toHaveCount(0)
  // A4 landscape is 16838 twips wide: 1123 px on screen.
  await expect.poll(width).toBe(1123)
  expect(before).not.toBe(1123)
  expect(await dirty(page)).toBe(true)
  await page.keyboard.press('Control+s')
  await expect.poll(() => dirty(page)).toBe(false)
  expect(documentXml(path)).toMatch(/<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"\/>/)
  // Attribute order is the file's own (LibreOffice writes left first): check each margin.
  const pgMar = /<w:pgMar [^>]*\/>/.exec(documentXml(path))![0]
  for (const side of ['top', 'right', 'bottom', 'left']) expect(pgMar).toContain(`w:${side}="720"`)
})

test('a document saved unchanged keeps its text, paragraphs, tables and pictures', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyWord()
  const before = documentXml(path)
  await openWord(page, path)
  await page.keyboard.press('Control+s')
  await expect.poll(() => documentXml(path) !== before).toBe(true)
  const after = documentXml(path)
  const texts = (xml: string): string[] => [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1])
  const count = (xml: string, tag: string): number => (xml.match(new RegExp(`<${tag}[ >/]`, 'g')) ?? []).length
  expect(texts(after)).toEqual(texts(before))
  for (const tag of ['w:p', 'w:tbl', 'w:tc', 'w:drawing', 'w:numPr', 'w:hyperlink', 'w:sectPr']) expect(count(after, tag), tag).toBe(count(before, tag))
})
