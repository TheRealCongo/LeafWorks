// Brief 07: the viewer's controls and the Tools dialogs: zoom and layout, Find, outline, focus mode, convert, export,
// print (no dialog in a test run), properties, hidden information, page marks, crop, replace, drag to reorder, saved
// signatures, pictures to PDF, and reopening at the last page.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { PDFDocument, StandardFonts, PDFName } from 'pdf-lib'
import { launch, type Launched } from './helpers'
import { FIX, TEXT_PDF, copyPdf, folder, lastCopied, pdfPagesText, pdfState, queuePick, readBytes, showPdfPage, viewerReady, writeBytes } from './pdfs'
// The functions given to page.evaluate run in the window; these names are its globals.
type HTMLElement = any


let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

async function openAndWait(page: Page, path: string): Promise<string> {
  const id = (await page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), path)) as string
  await page.waitForFunction((want) => (globalThis as any).__press.pdf.bridge.getState().current?.id === want, id)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.bridge.getState().current.viewer.getPageView(0)?.renderingState === 3)
  return id
}

const viewerProp = (page: Page, expr: string): Promise<any> => page.evaluate((e) => new Function('v', `return ${e}`)((globalThis as any).__press.pdf.bridge.getState().current.viewer), expr)

async function start(): Promise<{ page: Page; path: string; id: string }> {
  launched = await launch()
  const { page } = launched
  const path = copyPdf(TEXT_PDF, 'Fieldnotes.pdf')
  await showPdfPage(page)
  const id = await openAndWait(page, path)
  return { page, path, id }
}

test('every Tools command is in the palette list and runs on the focused PDF', async () => {
  const { page } = await start()
  const ids: string[] = await page.evaluate(() => Object.keys((globalThis as any).__press.registry.getState().commands).filter((k) => k.startsWith('pdf.')))
  const tools = await page.locator('[data-tool-id]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.toolId))
  expect(tools.length).toBeGreaterThanOrEqual(30)
  for (const t of tools) expect(ids).toContain(`pdf.${t}`)
  // Each band is named, and a command carries its band in its label.
  const labels: string[] = await page.evaluate(() => Object.values((globalThis as any).__press.registry.getState().commands).filter((c: any) => c.id.startsWith('pdf.')).map((c: any) => c.label))
  for (const band of ['Organize', 'Mark up', 'Forms and sign', 'Protect', 'Convert']) {
    await expect(page.locator(`[data-band="${band}"]`)).toHaveCount(1)
    expect(labels.some((l) => l.startsWith(`${band}: `))).toBe(true)
  }
  // Running one by id works: Extract opens its dialog.
  await page.evaluate(() => (globalThis as any).__press.runCommand('pdf.extract'))
  await expect(page.locator('.popup')).toContainText('Extract pages')
})

test('zoom, fit, the page box and the layout menu drive the viewer', async () => {
  const { page } = await start()
  await page.locator('select[aria-label="Zoom"]').selectOption('2')
  expect(await viewerProp(page, 'v.currentScale')).toBeCloseTo(2, 1)
  await page.locator('select[aria-label="Zoom"]').selectOption('0.5')
  expect(await viewerProp(page, 'v.currentScale')).toBeCloseTo(0.5, 1)
  await page.getByRole('button', { name: 'Zoom in' }).click()
  expect(await viewerProp(page, 'v.currentScale')).toBeCloseTo(0.75, 1)
  await page.getByRole('button', { name: 'Fit page' }).click()
  expect(await viewerProp(page, 'v.currentScaleValue')).toBe('page-fit')
  const box = page.locator('input[aria-label="Page number"]')
  await box.fill('3')
  await box.press('Enter')
  await page.waitForFunction(() => (globalThis as any).__press.pdf.bridge.getState().current.viewer.currentPageNumber === 3)
  await page.locator('select[aria-label="Page layout"]').selectOption('two-up')
  await expect(page.getByText('Cover page alone')).toBeVisible()
  expect(await viewerProp(page, 'v.spreadMode')).toBe(1)
  await page.getByText('Cover page alone').click()
  expect(await viewerProp(page, 'v.spreadMode')).toBe(2)
  await page.locator('select[aria-label="Page layout"]').selectOption('single')
  expect(await viewerProp(page, 'v.scrollMode')).toBe(3)
  await page.locator('select[aria-label="Page layout"]').selectOption('continuous')
  expect(await viewerProp(page, 'v.scrollMode')).toBe(0)
})

test('Find counts matches, lists them by page, and F11 hides the panes until Esc', async () => {
  const { page } = await start()
  await page.evaluate(() => (globalThis as any).__press.runCommand('edit.find'))
  const input = page.locator('[data-findbar] input').first()
  await input.fill('the')
  await expect(page.locator('[data-find-count]')).toContainText('of')
  await page.locator('[data-find-list-toggle]').click()
  await expect(page.locator('[data-find-results] li').first()).toContainText('Page')
  await input.fill('zzzz-not-here')
  await expect(page.locator('[data-find-count]')).toContainText('No matches')
  await page.getByRole('button', { name: 'Close find' }).click()
  await expect(page.locator('[data-findbar]')).toHaveCount(0)

  await page.evaluate(() => (globalThis as any).__press.runCommand('view.focus'))
  await expect(page.locator('html[data-pdf-focus]')).toHaveCount(1)
  await expect(page.locator('header.topbar')).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(page.locator('html[data-pdf-focus]')).toHaveCount(0)
  await expect(page.locator('header.topbar')).toBeVisible()
})

test('the outline is editable: add at the current page, rename, delete', async () => {
  const { page, id } = await start()
  await page.locator('[data-thumbs-tab="outline"]').click()
  await expect(page.locator('[data-pdf-outline]')).toHaveCount(0)
  await page.evaluate(() => ((globalThis as any).__press.pdf.bridge.getState().current.viewer.currentPageNumber = 2))
  await page.locator('[data-outline-add]').click()
  await page.locator('.popup input.field').fill('Contact details')
  await page.locator('.popup .btn.primary').click()
  await expect(page.locator('[data-pdf-outline] li')).toHaveCount(1)
  await expect(page.locator('[data-pdf-outline] li').first()).toContainText('Contact details')
  await expect(page.locator('[data-pdf-outline] li').first()).toContainText('2')
  await page.locator('[data-pdf-outline] li button').first().click()
  await page.locator('[data-pdf-outline]').press('F2')
  await page.locator('.popup input.field').fill('Contacts')
  await page.locator('.popup .btn.primary').click()
  await expect(page.locator('[data-pdf-outline] li').first()).toContainText('Contacts')
  await page.locator('[data-pdf-outline] li button').first().click()
  await page.locator('[data-pdf-outline]').press('Delete')
  await expect(page.locator('[data-pdf-outline]')).toHaveCount(0)
  expect((await pdfState(page))!.id).toBe(id)
})

test('Convert to document opens a draft in Write; Export writes pictures and text; Print stops before the dialog', async () => {
  const { page, path } = await start()
  await page.evaluate(() => (globalThis as any).__press.runCommand('pdf.convert'))
  await page.waitForFunction(() => (globalThis as any).__press.page && (globalThis as any).__press.pages.getState().page === 'write')
  const text: string = await page.evaluate(() => (globalThis as any).__press.store.text())
  expect(text).toContain('Field Notes')
  expect(text).toContain('Contact Sheet')
  await showPdfPage(page)

  // Export: pages as pictures beside the PDF, then the text.
  await page.locator('[data-tool-id="export"]').click()
  await page.locator('.popup input.field').first().fill('1-2')
  await page.locator('[data-dialog-ok]').click()
  const dir = path.replace(/[^\\/]+$/, '')
  await expect.poll(() => readdirSync(dir).filter((f) => f.endsWith('.png')).length, { timeout: 15_000 }).toBe(2)
  const png = readFileSync(join(dir, 'Fieldnotes (page 1).png'))
  expect(png.subarray(1, 4).toString()).toBe('PNG')
  await page.locator('[data-tool-id="export"]').click()
  await page.locator('[data-export-what]').selectOption('text')
  await page.locator('[data-dialog-ok]').click()
  await expect.poll(() => existsSync(join(dir, 'Fieldnotes.txt')), { timeout: 15_000 }).toBe(true)
  expect(readFileSync(join(dir, 'Fieldnotes.txt'), 'utf8')).toContain('Secret code: TANGO-4471')

  // Print: Ctrl+P opens the dialog; in a test run it builds the pages and opens nothing.
  await page.evaluate(() => (globalThis as any).__press.runCommand('pdf.print.key'))
  await page.locator('[data-print-which]').selectOption('current')
  await page.locator('[data-dialog-ok]').click()
  await expect(page.locator('.notices .toast').last()).toContainText('no print dialog was opened', { timeout: 15_000 })
  const last = await page.evaluate(() => (globalThis as any).press.test.lastPrint())
  expect(last).toMatchObject({ dryRun: true, pages: 1, printed: false })
  expect(last.sizes).toEqual([[612, 792]])
  expect(last.pixels).toEqual([[1700, 2200]])
  // Sharp prints twice the detail.
  await page.evaluate(() => (globalThis as any).__press.runCommand('pdf.print.key'))
  await page.locator('[data-print-which]').selectOption('current')
  await page.locator('[data-print-quality]').selectOption('sharp')
  await page.locator('[data-dialog-ok]').click()
  await expect.poll(async () => (await page.evaluate(() => (globalThis as any).press.test.lastPrint())).pixels, { timeout: 15_000 }).toEqual([[3400, 4400]])
})

test('properties are editable and saved; Remove hidden information takes out the document information', async () => {
  const { page, id } = await start()
  await page.locator('[data-tool-id="properties"]').click()
  await expect(page.locator('[data-properties-security]')).toContainText('3 pages')
  await page.locator('.popup .field').first().fill('A new title')
  await page.locator('.popup select.field').selectOption('two-up')
  await page.locator('[data-dialog-ok]').click()
  await viewerReady(page, id, 1)
  let bytes = new Uint8Array(await page.evaluate(() => Array.from((globalThis as any).__press.pdf.store.getState().docs[0].bytes as Uint8Array)))
  let doc = await PDFDocument.load(bytes)
  expect(doc.getTitle()).toBe('A new title')
  expect(doc.catalog.lookup(PDFName.of('PageLayout'))?.toString()).toBe('/TwoColumnLeft')

  await page.locator('[data-tool-id="sanitize"]').click()
  await expect(page.locator('[data-sanitize-list] .toggle')).toHaveCount(6)
  await page.locator('[data-dialog-ok]').click()
  await viewerReady(page, id, 2)
  bytes = new Uint8Array(await page.evaluate(() => Array.from((globalThis as any).__press.pdf.store.getState().docs[0].bytes as Uint8Array)))
  doc = await PDFDocument.load(bytes, { updateMetadata: false })
  expect(doc.getTitle() ?? '').toBe('')
  expect(doc.getAuthor() ?? '').toBe('')
})

test('header, footer and a running number go on every page; crop and replace change the pages', async () => {
  const { page, id } = await start()
  await page.locator('[data-tool-id="page-marks"]').click()
  await page.getByLabel('Header, left').fill('Confidential')
  await page.getByLabel('Footer, centre').fill('Page {page} of {pages}')
  await expect(page.locator('[data-marks-preview] canvas')).toBeVisible()
  await page.locator('[data-dialog-ok]').click()
  await viewerReady(page, id, 1)
  const texts = await pdfPagesText(page, id)
  for (const [i, t] of texts.entries()) {
    expect(t).toContain('Confidential')
    expect(t).toContain(`Page ${i + 1} of 3`)
  }

  // Crop: 20 mm off every side of page 1 only.
  await page.locator('[data-thumb="1"]').click()
  await page.locator('[data-page-op="crop"]').click()
  await expect(page.locator('.popup')).toContainText('does not remove it')
  await page.locator('[data-dialog-ok]').click()
  await viewerReady(page, id, 2)
  const bytes = new Uint8Array(await page.evaluate(() => Array.from((globalThis as any).__press.pdf.store.getState().docs[0].bytes as Uint8Array)))
  const doc = await PDFDocument.load(bytes)
  const crop = doc.getPage(0).getCropBox()
  expect(crop.x).toBeGreaterThan(20)
  expect(crop.width).toBeLessThan(612 - 40)
  expect(doc.getPage(1).getCropBox().width).toBe(612)

  // Replace page 3 with page 1 of another file.
  const other = await PDFDocument.create()
  other.addPage([300, 300]).drawText('REPLACED', { x: 20, y: 150, size: 24, font: await other.embedFont(StandardFonts.Helvetica) })
  const otherPath = writeBytes('Other.pdf', await other.save())
  await page.locator('[data-thumb="3"]').click()
  await page.locator('[data-page-op="replace"]').click()
  await queuePick(page, 'pdf', [otherPath])
  await page.locator('.popup .btn', { hasText: 'Choose the other PDF' }).click()
  await page.locator('[data-dialog-ok]').click()
  await viewerReady(page, id, 3)
  expect((await pdfPagesText(page, id))[2]).toContain('REPLACED')
  expect((await pdfState(page))!.pages).toBe(3)
})

test('thumbnails reorder by dragging; a page can be inserted blank and from another PDF', async () => {
  const { page, id } = await start()
  await page.locator('[data-thumb="3"]').dragTo(page.locator('[data-thumb="1"]'), { targetPosition: { x: 40, y: 10 } })
  await viewerReady(page, id, 1)
  expect((await pdfPagesText(page, id)).map((t) => t.split(' ')[0])).toEqual(['Closing', 'Field', 'Contact'])
  await page.locator('[data-thumb="1"]').click()
  await page.locator('[data-page-op="insert-blank"]').click()
  await viewerReady(page, id, 2)
  expect((await pdfState(page))!.pages).toBe(4)
  const other = writeBytes('Two.pdf', await (async () => { const d = await PDFDocument.create(); d.addPage([200, 200]); d.addPage([200, 200]); return d.save() })())
  await queuePick(page, 'pdf', [other])
  await page.locator('[data-page-op="insert-from"]').click()
  await viewerReady(page, id, 3)
  expect((await pdfState(page))!.pages).toBe(6)
})

test('a drawn signature can be kept, found again in the list and deleted; pictures make a PDF', async () => {
  const { page } = await start()
  await page.locator('[data-tool="signature"]').click()
  const pad = page.locator('[data-pad-canvas]')
  const box = (await pad.boundingBox())!
  await page.mouse.move(box.x + 40, box.y + 100)
  await page.mouse.down()
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + 40 + i * 30, box.y + 100 + Math.cos(i) * 40, { steps: 2 })
  await page.mouse.up()
  await page.getByText('Save for later').click()
  await page.getByLabel('Name', { exact: true }).fill('My signature')
  await page.locator('[data-pad-use]').click()
  await expect(page.locator('.notices .toast').last()).toContainText('Click the page')
  await page.locator('[data-tool="select"]').click()
  await page.locator('[data-tool="signature"]').click()
  await expect(page.locator('[data-saved-signature]')).toHaveCount(1)
  await page.getByRole('button', { name: 'Delete My signature' }).click()
  await expect(page.locator('[data-saved-signature]')).toHaveCount(0)
  await page.locator('.popup .close').click()

  // A picture makes a one-page PDF.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const pic = join(folder(), 'dot.png')
  writeFileSync(pic, png)
  await queuePick(page, 'image', [pic])
  await page.locator('[data-tool-id="from-pictures"]').click()
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs.some((d: any) => d.name === 'Pictures.pdf'))
  await queuePick(page, 'clipboard', Array.from(png))
  await page.locator('[data-tool-id="from-clipboard"]').click()
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs.some((d: any) => d.name === 'Clipboard.pdf'))
})

test('a PDF reopens at the page it was closed on and is listed in Recent; the DOC readout lists every open file', async () => {
  const { page, path, id } = await start()
  await page.evaluate(() => ((globalThis as any).__press.pdf.bridge.getState().current.viewer.currentPageNumber = 2))
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].page === 2)
  await expect(page.locator('[data-readout="doc"] .val')).toHaveText('Fieldnotes.pdf')
  await page.evaluate((i) => (globalThis as any).__press.pdf.actions.closePdf(i), id)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs.length === 0)
  const recent = await page.evaluate(() => (globalThis as any).__press.settings.getState().settings.recent)
  expect(recent[0]).toMatchObject({ kind: 'pdf', page: 2 })
  await page.evaluate(() => (globalThis as any).__press.page('library'))
  await expect(page.locator('[data-recent-path]').first()).toContainText('Fieldnotes.pdf')
  await showPdfPage(page)
  await page.evaluate((p) => (globalThis as any).__press.open(p), path)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0]?.page === 2)
  expect(existsSync(FIX)).toBe(true)
  void readBytes
})

test('Copy command puts the matching command line on the clipboard in the Tools dialogs', async () => {
  const { page, path } = await start()
  const copy = async (tool: string): Promise<string | null> => {
    await page.locator(`[data-tool-id="${tool}"]`).click()
    await page.locator('[data-copy-command]').click()
    await expect(page.locator('.notices .toast').last()).toContainText('Command copied')
    const line = await lastCopied(page)
    await page.keyboard.press('Escape')
    await expect(page.locator('.popup')).toHaveCount(0)
    return line
  }
  const exe = 'LeafWorks.exe pdf'
  expect(await copy('sanitize')).toBe(`${exe} sanitize ${path} -o "Fieldnotes (edited).pdf"`)
  expect(await copy('split')).toBe(`${exe} split ${path} --ranges "1-2,3-3" -o Parts`)
  expect(await copy('extract')).toBe(`${exe} merge ${path} --pages 1 -o "Fieldnotes (extracted).pdf"`)
  await page.locator('[data-tool-id="export"]').click()
  await page.locator('[data-export-what]').selectOption('text')
  await page.locator('[data-copy-command]').click()
  expect(await lastCopied(page)).toBe(`${exe} text ${path} > Fieldnotes.txt`)
  await page.locator('[data-export-what]').selectOption('png')
  await page.locator('[data-copy-command]').click()
  expect(await lastCopied(page)).toBe(`${exe} export-images ${path} --pages 1 --dpi 150 -o Pictures`)
  await page.keyboard.press('Escape')

  await page.locator('[data-tool-id="page-marks"]').click()
  await page.getByLabel('Header, left').fill('Unit use only')
  await page.locator('[data-copy-command]').click()
  expect(await lastCopied(page)).toBe(`${exe} stamp ${path} --header-left "Unit use only" --footer-center "{page} of {pages}" -o "Fieldnotes (edited).pdf"`)
  await page.keyboard.press('Escape')

  // Merge lists the open file and the file added from disk, with the page range typed for it.
  const other = copyPdf(TEXT_PDF, 'Other.pdf')
  await page.locator('[data-tool-id="merge"]').click()
  await queuePick(page, 'merge', [other])
  await page.locator('[data-merge-add]').click()
  await expect(page.locator('[data-merge-item]')).toHaveCount(2)
  await page.getByLabel('Pages of Other.pdf').fill('1-2')
  await page.locator('[data-copy-command]').click()
  expect(await lastCopied(page)).toBe(`${exe} merge ${path} ${other} --pages 1-2 -o Merged.pdf`)
})

