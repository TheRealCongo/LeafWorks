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

/** The picture's size in the document in front: pixels and EMU. */
const pictureAttrs = (page: Page): Promise<{ width: number; height: number; cx: number; cy: number }> =>
  page.evaluate(() => {
    let found: any = null
    const walk = (n: any): void => {
      if (n.type === 'wImage' && !found) found = n.attrs
      for (const c of n.content ?? []) walk(c)
    }
    walk((globalThis as any).__press.word.json())
    return found
  })

/** The picture's width and height as LibreOffice reads them from the file, in centimetres (converted to .odt, hidden). */
function libreOfficePictureCm(path: string): { w: number; h: number } | null {
  if (!SOFFICE) return null
  const out = tmpDir('press-e2e-lo-')
  const profile = `file:///${tmpDir('press-e2e-lo-profile-').replace(/\\/g, '/')}`
  execFileSync(SOFFICE, [`-env:UserInstallation=${profile}`, '--headless', '--norestore', '--nologo', '--convert-to', 'odt', '--outdir', out, path], { windowsHide: true, timeout: 120_000, stdio: 'ignore' })
  const odt = join(out, path.split(/[\\/]/).pop()!.replace(/\.docx$/i, '.odt'))
  const xml = strFromU8(unzipSync(new Uint8Array(readFileSync(odt)))['content.xml'])
  const frame = /<draw:frame [^>]*>/.exec(xml)?.[0] ?? ''
  const cm = (name: string): number => {
    const m = new RegExp(`svg:${name}="([\\d.]+)(cm|in|mm)"`).exec(frame)
    return m ? Number(m[1]) * (m[2] === 'in' ? 2.54 : m[2] === 'mm' ? 0.1 : 1) : NaN
  }
  return { w: cm('width'), h: cm('height') }
}

test('a picture resized by its handles and by Picture size is saved at that size, drawn whole on its sheet, and LibreOffice reads it', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyWord()
  await openWord(page, path)
  // The briefing's picture is 1 inch square.
  expect(await pictureAttrs(page)).toMatchObject({ width: 96, height: 96, cx: 914400, cy: 914400 })
  await expect(page.locator('[data-word-picture-tools]')).toHaveCount(0)
  const img = page.locator('.lw-word-page .lw-wimg-box img')
  await img.click()
  await expect(page.locator('.lw-wimg-box.ProseMirror-selectednode')).toHaveCount(1)
  await expect(page.locator('.lw-wimg-box [data-handle]')).toHaveCount(8)
  await expect(page.locator('[data-word-picture-tools]')).toBeVisible()

  // The bottom-right handle, dragged right: the picture grows and stays square, as one undo step.
  const drag = async (handle: string, dx: number, dy: number, cancel = false): Promise<void> => {
    const box = (await page.locator(`.lw-wimg-box [data-handle="${handle}"]`).boundingBox())!
    const before = await img.evaluate((el: any) => el.offsetWidth as number)
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 6 })
    if (cancel) {
      // The preview follows the pointer; Escape puts the picture back.
      await expect.poll(() => img.evaluate((el: any) => el.offsetWidth)).not.toBe(before)
      await page.keyboard.press('Escape')
    }
    await page.mouse.up()
  }
  await drag('se', 60, 8)
  await expect.poll(async () => (await pictureAttrs(page)).width).toBeGreaterThan(130)
  const grown = await pictureAttrs(page)
  expect(grown.height).toBe(grown.width)
  expect(grown.cx).toBe(grown.width * 9525)
  await drag('e', 80, 0, true)
  expect(await pictureAttrs(page)).toEqual(grown)
  await expect.poll(() => img.evaluate((el: any) => el.offsetWidth)).toBe(grown.width)
  // Shift frees the proportions: the right handle makes it wider only.
  await page.keyboard.down('Shift')
  await drag('e', 40, 0)
  await page.keyboard.up('Shift')
  await expect.poll(async () => (await pictureAttrs(page)).width).toBeGreaterThan(grown.width)
  expect((await pictureAttrs(page)).height).toBe(grown.height)
  await page.keyboard.press('Control+z')
  await expect.poll(() => pictureAttrs(page)).toEqual(grown)
  await page.keyboard.press('Control+z')
  await expect.poll(() => pictureAttrs(page)).toMatchObject({ width: 96, height: 96, cx: 914400, cy: 914400 })

  // Picture size from the right-click menu (a right-click selects the picture, as in Word): 6 by 7 inches,
  // proportions unlocked. Wider than the text (6.5 in) it would shrink; 6 in fits.
  await hook(page, 'caretAfter', 'Range Day Briefing')
  await expect(page.locator('.lw-wimg-box.ProseMirror-selectednode')).toHaveCount(0)
  await img.click({ button: 'right' })
  const menu = page.locator('[role="menu"][aria-label="Word document commands"]')
  await expect(menu.locator('[data-command="word.insertPicture"]')).toHaveCount(0)
  await menu.locator('[data-command="word.pictureSize"]').click()
  const dialog = page.locator('.lw-picture-dialog')
  await expect(dialog.locator('[data-picture-size="width"]')).toHaveValue('1')
  await dialog.locator('[data-picture-unit]').selectOption('cm')
  await expect(dialog.locator('[data-picture-size="width"]')).toHaveValue('2.54')
  await dialog.locator('[data-picture-unit]').selectOption('in')
  await dialog.locator('[data-picture-lock]').uncheck()
  await dialog.locator('[data-picture-size="width"]').fill('6')
  await dialog.locator('[data-picture-size="height"]').fill('7')
  await dialog.locator('[data-dialog-ok]').click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => pictureAttrs(page)).toMatchObject({ width: 576, height: 672, cx: 5486400, cy: 6400800 })
  // Drawn at that size: 6 by 7, not the square the picture file is.
  const drawn = await img.evaluate((el: any) => el.getBoundingClientRect().height / el.getBoundingClientRect().width)
  expect(drawn).toBeCloseTo(7 / 6, 2)

  // Print Layout (the default): once the layout settles, the picture sits whole inside one sheet's margins, and its
  // handles are on that sheet and take the pointer.
  const settled = async (): Promise<boolean> => {
    const l = await hook<{ layout: string; pages: number | null; pending: boolean; sheets: unknown[] }>(page, 'layout')
    return l.layout === 'print' && !!l.pages && l.sheets.length === l.pages && !l.pending
  }
  await expect.poll(settled, { timeout: 30_000 }).toBe(true)
  await img.click()
  const fit = await page.evaluate(() => {
    const g = globalThis as any
    const s = g.__press.word.layout()
    const sheets = g.document.querySelector('.lw-wsheets')
    let box = sheets.getBoundingClientRect()
    const pic = g.document.querySelector('.lw-word-page .lw-wimg-box img').getBoundingClientRect()
    const top = pic.top - box.top
    const sheet = s.sheets.find((sh: any) => top >= sh.top && top < sh.top + sh.height)
    if (!sheet) return { sheet: false }
    // Each handle brought on screen in turn: the picture is taller than the window.
    const handles = [...g.document.querySelectorAll('.lw-wimg-box [data-handle]')].map((h: any) => {
      h.scrollIntoView({ block: 'center', inline: 'center' })
      box = sheets.getBoundingClientRect()
      const r = h.getBoundingClientRect()
      const x = r.left + r.width / 2
      const y = r.top + r.height / 2
      return r.left >= box.left && r.right <= box.left + sheet.width && r.top - box.top >= sheet.top && r.bottom - box.top <= sheet.top + sheet.height && g.document.elementFromPoint(x, y) === h
    })
    return {
      sheet: true,
      inMargins: top >= sheet.top + s.margin.top - 1 && pic.bottom - box.top <= sheet.top + sheet.height - s.margin.bottom + 1,
      handles
    }
  })
  expect(fit).toEqual({ sheet: true, inMargins: true, handles: [true, true, true, true, true, true, true, true] })

  // Saved: the new size in the extent and in the picture's own a:ext; opened again at that size.
  await page.keyboard.press('Control+s')
  await expect.poll(() => dirty(page)).toBe(false)
  const xml = documentXml(path)
  expect(xml).toContain('<wp:extent cx="5486400" cy="6400800"/>')
  expect(xml).toContain('<a:ext cx="5486400" cy="6400800"/>')
  await page.keyboard.press('Control+w')
  await expect(bar(page)).toHaveCount(0)
  await openWord(page, path)
  expect(await pictureAttrs(page)).toMatchObject({ width: 576, height: 672, cx: 5486400, cy: 6400800 })

  const lo = libreOfficePictureCm(path)
  if (lo === null) test.info().annotations.push({ type: 'LibreOffice', description: 'not installed: the file was not opened in it' })
  else {
    expect(lo.w).toBeCloseTo(6 * 2.54, 1)
    expect(lo.h).toBeCloseTo(7 * 2.54, 1)
  }
})

test('merge cells across and down, split a cell, save and open again: the table is kept, and LibreOffice opens it', async () => {
  launched = await launch()
  const { page } = launched
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.newWord'))
  await bar(page).waitFor()
  await page.locator('.lw-word-page').click()
  await btn(page, 'word.insertTable').click()
  await page.locator('.table-dialog [data-table-size="rows"]').fill('3')
  await page.locator('.table-dialog [data-table-size="columns"]').fill('3')
  await page.locator('.table-dialog [data-dialog-ok]').click()
  const table = page.locator('.lw-word-page table').first()
  await expect(table.locator('td')).toHaveCount(9)
  await table.locator('td').first().click()
  const names = ['a1', 'b1', 'c1', 'a2', 'b2', 'c2', 'a3', 'b3', 'c3']
  for (const [k, t] of names.entries()) {
    if (k) await page.keyboard.press('Tab')
    await page.keyboard.insertText(t)
  }
  /** Each row's shown cells as text[colspan x rowspan]. */
  const shape = (): Promise<string[]> =>
    table.evaluate((t: any) =>
      Array.from(t.querySelectorAll('tr'), (tr: any) =>
        Array.from(tr.querySelectorAll('td'))
          .filter((td: any) => (globalThis as any).getComputedStyle(td).display !== 'none')
          .map((td: any) => `${td.textContent}${td.colSpan > 1 || td.rowSpan > 1 ? `[${td.colSpan}x${td.rowSpan}]` : ''}`)
          .join(' ')
      )
    )
  await expect.poll(shape).toEqual(['a1 b1 c1', 'a2 b2 c2', 'a3 b3 c3'])

  // Merge cells is greyed until a selection runs over two cells; then the selected cells are tinted.
  await hook(page, 'caretAfter', 'a1')
  await expect(btn(page, 'word.mergeCells')).toHaveAttribute('aria-disabled', 'true')
  await hook(page, 'selectBetween', ['a1', 'b2'])
  await expect(table.locator('td.lw-wcell-sel')).toHaveCount(4)
  await btn(page, 'word.mergeCells').click()
  await expect.poll(shape).toEqual(['a1b1a2b2[2x2] c1', 'c2', 'a3 b3 c3'])
  expect(await table.locator('tr').first().locator('td').first().locator('.lw-wp').count()).toBe(4)

  // Split it back through the dialog, then Undo brings the merge back.
  await btn(page, 'word.splitCell').click()
  await page.locator('.lw-split-dialog [data-split="columns"]').fill('2')
  await page.locator('.lw-split-dialog [data-split="rows"]').fill('2')
  await page.locator('.lw-split-dialog [data-dialog-ok]').click()
  // The dialog runs the split once it has closed and given the focus back.
  await expect.poll(shape).toEqual(['a1b1a2b2  c1', '  c2', 'a3 b3 c3'])
  await page.keyboard.press('Control+z')
  await expect.poll(shape).toEqual(['a1b1a2b2[2x2] c1', 'c2', 'a3 b3 c3'])

  // A number of rows that doesn't divide the merged rows: the dialog says why and stays.
  await hook(page, 'caretAfter', 'b2')
  await btn(page, 'word.splitCell').click()
  await page.locator('.lw-split-dialog [data-split="columns"]').fill('1')
  await page.locator('.lw-split-dialog [data-split="rows"]').fill('3')
  await page.locator('.lw-split-dialog [data-dialog-ok]').click()
  await expect(page.locator('.lw-split-dialog [role="alert"]')).toContainText('merged over 2 rows')
  await page.locator('.lw-split-dialog .btn:not(.primary)').click()

  // Split c3 into two columns: c1 and c2 widen over the new grid column.
  await hook(page, 'caretAfter', 'c3')
  await btn(page, 'word.splitCell').click()
  await page.locator('.lw-split-dialog [data-split="columns"]').fill('2')
  await page.locator('.lw-split-dialog [data-split="rows"]').fill('1')
  await page.locator('.lw-split-dialog [data-dialog-ok]').click()
  const final = ['a1b1a2b2[2x2] c1[2x1]', 'c2[2x1]', 'a3 b3 c3 ']
  await expect.poll(shape).toEqual(final)

  const out = join(tmpDir('press-e2e-word-merge-'), 'Merged.docx')
  await hook(page, 'saveTo', out)
  await expect.poll(() => existsSync(out)).toBe(true)
  await expect.poll(() => dirty(page)).toBe(false)
  const xml = documentXml(out)
  expect((xml.match(/<w:gridCol /g) ?? []).length).toBe(4)
  // Saved as Word writes merges: tcW, gridSpan and vMerge in that order.
  expect(xml).toMatch(/<w:tcPr><w:tcW w:w="\d+" w:type="dxa"\/><w:gridSpan w:val="2"\/><w:vMerge w:val="restart"\/><\/w:tcPr>/)
  expect(xml).toMatch(/<w:tcPr><w:tcW w:w="\d+" w:type="dxa"\/><w:gridSpan w:val="2"\/><w:vMerge\/><\/w:tcPr>/)
  expect((xml.match(/<w:gridSpan w:val="2"\/>/g) ?? []).length).toBe(4)

  await page.keyboard.press('Control+w')
  await expect(bar(page)).toHaveCount(0)
  await openWord(page, out)
  await expect.poll(shape).toEqual(final)

  const lo = libreOfficeText(out)
  if (lo === null) test.info().annotations.push({ type: 'LibreOffice', description: 'not installed: the file was not opened in it' })
  else for (const t of ['a1', 'b2', 'c1', 'c2', 'a3', 'c3']) expect(lo).toContain(t)
})
