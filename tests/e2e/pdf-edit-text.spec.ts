// Edit text: the rail button and the E key pick the tool; a click on a line opens a box with its words; Enter writes
// the new words into the PDF as one undo step, and the saved file no longer holds the old ones. A signed file is only
// saved as a copy; a PDF/A file needs Enable editing first.
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib'
import { launch, type Launched } from './helpers'
import { TEXT_PDF, copyPdf, folder, pdfPagesText, readBytes, showPdfPage, signedPdf, viewerReady, writeBytes } from './pdfs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

async function openShown(page: Page, path: string): Promise<string> {
  const id = (await page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), path)) as string
  expect(id).toBeTruthy()
  await viewerReady(page, id, 0)
  return id
}

const tool = (page: Page): Promise<string> => page.evaluate(() => (globalThis as any).__press.pdf.ui.getState().tool)
const version = (page: Page, id: string): Promise<number> => page.evaluate((i) => (globalThis as any).__press.pdf.store.getState().docs.find((d: any) => d.id === i).version, id)

/** Clicks the line of the page that shows `words`, with the Edit text tool on, and returns its editing box. */
async function openLine(page: Page, words: string) {
  const span = page.locator('.textLayer span', { hasText: words }).first()
  await span.waitFor({ state: 'attached' })
  const box = await span.boundingBox()
  if (!box) throw new Error(`No box for "${words}"`)
  await page.mouse.click(box.x + Math.min(20, box.width / 2), box.y + box.height / 2)
  const edit = page.locator('[data-text-edit]')
  await expect(edit).toBeVisible()
  return edit
}

/** Every stream of a saved file, decoded, as text: what a reader of the bytes could find. */
async function allStreams(path: string): Promise<string> {
  const doc = await PDFDocument.load(readBytes(path), { updateMetadata: false })
  const parts: string[] = []
  for (const [, obj] of doc.context.enumerateIndirectObjects()) if (obj instanceof PDFRawStream) parts.push(Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1'))
  return parts.join('\n')
}

test('the button and E pick Edit text; Enter changes the line, Ctrl+Z puts it back, and Save as leaves out the old words', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const id = await openShown(page, copyPdf(TEXT_PDF, 'Edit me.pdf'))

  const button = page.locator('.viewer-bar [data-tool="edittext"]')
  await button.click()
  expect(await tool(page)).toBe('edittext')
  await expect(button).toHaveAttribute('aria-pressed', 'true')
  await page.locator('.viewer-bar [data-tool="select"]').click()
  expect(await tool(page)).toBe('select')
  await page.locator('[data-viewer-scroll]').focus()
  await page.keyboard.press('e')
  expect(await tool(page)).toBe('edittext')

  // Esc closes the box and leaves the line as it was.
  let edit = await openLine(page, 'quick brown fox')
  await expect(edit).toHaveValue('The quick brown fox jumps over the lazy dog.')
  await edit.fill('Not kept')
  await edit.press('Escape')
  await expect(edit).toHaveCount(0)
  expect(await version(page, id)).toBe(0)

  edit = await openLine(page, 'quick brown fox')
  await edit.fill('A slower fox naps by the gate.')
  await edit.press('Enter')
  await viewerReady(page, id, 1)
  await expect.poll(async () => (await pdfPagesText(page, id))[0]).toContain('A slower fox naps by the gate.')
  expect((await pdfPagesText(page, id))[0]).not.toContain('quick brown')
  // The words are really in the page: the text layer and Find see them.
  await expect(page.locator('.textLayer span', { hasText: 'A slower fox' }).first()).toBeAttached()

  const out = join(folder(), 'Edited.pdf')
  await page.evaluate(([i, p]) => (globalThis as any).__press.pdf.actions.savePdf(i, { as: true, path: p }), [id, out] as const)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].name === 'Edited.pdf')
  const streams = await allStreams(out)
  expect(streams).not.toContain('quick brown')
  expect(streams).not.toContain(Buffer.from('quick brown', 'latin1').toString('hex'))

  await page.locator('[data-viewer-scroll]').focus()
  await page.keyboard.press('Control+z')
  await viewerReady(page, id, 2)
  await expect.poll(async () => (await pdfPagesText(page, id))[0]).toContain('The quick brown fox jumps over the lazy dog.')
})

test('longer words warn that they may run into what follows, and a changed line left by clicking away says it was not kept', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const id = await openShown(page, copyPdf(TEXT_PDF, 'Notices.pdf'))
  await page.locator('.viewer-bar [data-tool="edittext"]').click()

  let edit = await openLine(page, 'quick brown fox')
  await edit.fill('Changed words that are not kept')
  await page.locator('.viewer-bar [data-tool="edittext"]').focus()
  await expect(edit).toHaveCount(0)
  await expect(page.locator('[data-notice="warn"]').last()).toContainText('wasn’t kept')
  expect(await version(page, id)).toBe(0)

  edit = await openLine(page, 'quick brown fox')
  await edit.fill('The quick brown fox jumps over the lazy dog, then runs all the way home.')
  await edit.press('Enter')
  await viewerReady(page, id, 1)
  await expect(page.locator('[data-notice="warn"]').last()).toContainText('may run into')
})

test('a Cyrillic edit on a Helvetica line is drawn with the Liberation Sans substitute', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const id = await openShown(page, copyPdf(TEXT_PDF, 'Cyrillic.pdf'))
  await page.locator('.viewer-bar [data-tool="edittext"]').click()
  const edit = await openLine(page, 'Alpha paragraph')
  await edit.fill('Привет, лиса и собака.')
  await edit.press('Enter')
  await viewerReady(page, id, 1)
  await expect.poll(async () => (await pdfPagesText(page, id))[0]).toContain('Привет, лиса и собака.')
  const out = join(folder(), 'Cyrillic (edited).pdf')
  await page.evaluate(([i, p]) => (globalThis as any).__press.pdf.actions.savePdf(i, { as: true, path: p }), [id, out] as const)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].name === 'Cyrillic (edited).pdf')
  const saved = await PDFDocument.load(readBytes(out), { updateMetadata: false })
  const fonts: string[] = []
  for (const [, obj] of saved.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict && obj.get(PDFName.of('Type')) === PDFName.of('Font')) fonts.push(String(obj.get(PDFName.of('BaseFont'))))
  }
  expect(fonts.some((f) => /LiberationSans/.test(f))).toBe(true)
})

test('editing a signed PDF is allowed, and Save only offers a copy', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const id = await openShown(page, writeBytes('Signed.pdf', await signedPdf()))
  await expect(page.locator('[data-pdf-flag="signed"]')).toBeVisible()
  await page.locator('.viewer-bar [data-tool="edittext"]').click()
  const edit = await openLine(page, 'Signed page')
  await edit.fill('Signed copy')
  await edit.press('Enter')
  await viewerReady(page, id, 1)
  await expect.poll(async () => (await pdfPagesText(page, id))[0]).toContain('Signed copy')
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.save'))
  const dialog = page.locator('.popup[role="dialog"]')
  await expect(dialog).toContainText('This PDF is signed')
  await expect(dialog.getByRole('button', { name: 'Save over the original' })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Save a copy' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
})

test('a PDF/A file needs Enable editing before Edit text works', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const doc = await PDFDocument.load(readBytes(TEXT_PDF))
  const xmp = doc.context.stream('<rdf:Description xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdfaid:part="2" pdfaid:conformance="B"/>', { Type: 'Metadata', Subtype: 'XML' })
  doc.catalog.set(PDFName.of('Metadata'), doc.context.register(xmp))
  const id = await openShown(page, writeBytes('Archive.pdf', await doc.save()))

  await expect(page.locator('.viewer-bar [data-tool="edittext"]')).toBeDisabled()
  await expect(page.locator('[data-tool-id="edit-text"]')).toBeDisabled()
  await page.locator('[data-viewer-scroll]').focus()
  await page.keyboard.press('e')
  expect(await tool(page)).toBe('select')

  await page.locator('[data-pdfa-enable]').click()
  await viewerReady(page, id, 1)
  await page.locator('[data-tool-id="edit-text"]').click()
  expect(await tool(page)).toBe('edittext')
  const edit = await openLine(page, 'Alpha paragraph')
  await edit.fill('Beta paragraph.')
  await edit.press('Enter')
  await viewerReady(page, id, 2)
  await expect.poll(async () => (await pdfPagesText(page, id))[0]).toContain('Beta paragraph.')
})
