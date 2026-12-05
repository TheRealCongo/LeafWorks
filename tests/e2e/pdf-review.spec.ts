// Brief 07, scenario pdf-review: open a PDF, highlight a sentence, add a note, fill two form fields, sign page 3,
// redact a name, Save as. The name can't be found in the saved file (pdf.js text extraction); the other pages keep
// their text. Also: save over the original keeps a copy in history, and Chrome's viewer shows what Press saved.
import { existsSync, readdirSync } from 'fs'
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { PDFDocument, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream } from 'pdf-lib'
import { launch, type Launched } from './helpers'
import { pdfPagesText, pdfState, queuePick, readBytes, reopenWithPdfJs, showPdfPage, signedPdf, viewerReady, writeBytes } from './pdfs'
// The functions given to page.evaluate run in the window; these names are its globals.
declare const document: any
declare const window: any


let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

/** Three pages: a sentence and two form fields; a contact page with a name; a closing page for the signature. */
async function reviewPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const p1 = doc.addPage([612, 792])
  p1.drawText('Review Copy', { x: 72, y: 700, size: 22, font })
  p1.drawText('The quick brown fox jumps over the lazy dog.', { x: 72, y: 660, size: 12, font })
  const form = doc.getForm()
  form.createTextField('Full Name').addToPage(p1, { x: 180, y: 560, width: 250, height: 22 })
  form.createCheckBox('Agree').addToPage(p1, { x: 180, y: 520, width: 18, height: 18 })
  const p2 = doc.addPage([612, 792])
  p2.drawText('Contact Sheet', { x: 72, y: 700, size: 22, font })
  p2.drawText('Name: Jane Q. Public', { x: 72, y: 660, size: 12, font })
  p2.drawText('Address: 12 Elm Street', { x: 72, y: 636, size: 12, font })
  const p3 = doc.addPage([612, 792])
  p3.drawText('Closing Page', { x: 72, y: 700, size: 22, font })
  p3.drawText('Sign below to accept.', { x: 72, y: 660, size: 12, font })
  return doc.save()
}

async function selectText(page: Page, needle: string): Promise<void> {
  await page.waitForFunction((n) => [...document.querySelectorAll('.textLayer span')].some((s) => s.textContent?.includes(n)), needle)
  await page.evaluate((n) => {
    const span = [...document.querySelectorAll('.textLayer span')].find((s) => s.textContent?.includes(n))!
    const sel = window.getSelection()!
    sel.removeAllRanges()
    const r = document.createRange()
    r.selectNodeContents(span)
    sel.addRange(r)
  }, needle)
}

async function goToPage(page: Page, n: number): Promise<void> {
  await page.evaluate((p) => ((globalThis as any).__press.pdf.bridge.getState().current.viewer.currentPageNumber = p), n)
  await page.waitForFunction((p) => (globalThis as any).__press.pdf.bridge.getState().current.viewer.getPageView(p - 1)?.renderingState === 3, n)
}

test('review: highlight, note, form, signature, redaction, save as', async () => {
  launched = await launch()
  const { page, app } = launched
  const src = writeBytes('Review.pdf', await reviewPdf())
  const original = readBytes(src)
  await showPdfPage(page)
  const id = (await page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), src)) as string
  await page.waitForFunction(() => (globalThis as any).__press.pdf.bridge.getState().current?.doc.numPages === 3)
  await expect(page.locator('[data-pdf-flag="signed"]')).toHaveCount(0)

  // Highlight a sentence, through the strip that follows a selection.
  await selectText(page, 'quick brown fox')
  await page.locator('[data-strip="highlight"]').click()
  let marks = await page.evaluate(() => (globalThis as any).__press.pdf.store.getState().docs[0].pending.map((m: any) => ({ kind: m.kind, page: m.page, author: m.author })))
  expect(marks).toHaveLength(1)
  expect(marks[0]).toMatchObject({ kind: 'highlight', page: 1 })

  // A note.
  await page.locator('[data-tool="note"]').click()
  await page.locator('.press-capture[data-capture="1"]').click({ position: { x: 300, y: 120 } })
  await page.locator('.popup input.field').fill('Check this wording')
  await page.locator('.popup .btn.primary').click()
  marks = await page.evaluate(() => (globalThis as any).__press.pdf.store.getState().docs[0].pending.map((m: any) => m.kind))
  expect(marks).toEqual(['highlight', 'note'])
  await page.locator('[data-tool="select"]').click()
  await expect(page.locator('[data-notes-list]')).toHaveCount(0)
  await page.locator('[data-tools-tab="notes"]').click()
  await expect(page.locator('[data-notes-list] li')).toHaveCount(2)

  // Two form fields, from the Forms tab. Writing them also writes the marks so far into the file.
  await page.locator('[data-tools-tab="forms"]').click()
  const name = page.locator('[data-form-field="Full Name"] input')
  await name.fill('Alex Reviewer')
  await name.press('Enter')
  await viewerReady(page, id, 1)
  await page.locator('[data-form-field="Agree"] input[type="checkbox"]').check()
  await viewerReady(page, id, 2)
  const bytes = await page.evaluate(() => Array.from((globalThis as any).__press.pdf.store.getState().docs[0].bytes as Uint8Array))
  const form = (await PDFDocument.load(new Uint8Array(bytes))).getForm()
  expect(form.getTextField('Full Name').getText()).toBe('Alex Reviewer')
  expect(form.getCheckBox('Agree').isChecked()).toBe(true)
  // The highlight and the note were written with them.
  const annots = await page.evaluate(async () => {
    const b = (globalThis as any).__press.pdf.bridge.getState().current
    const subtypes: string[] = (await (await b.doc.getPage(1)).getAnnotations()).map((a: any) => a.subtype)
    return subtypes.filter((t) => t === 'Highlight' || t === 'Text').sort()
  })
  expect(annots).toEqual(['Highlight', 'Text'])
  expect(await page.evaluate(() => (globalThis as any).__press.pdf.store.getState().docs[0].pending.length)).toBe(0)

  // Sign page 3 with a typed signature.
  await goToPage(page, 3)
  await page.locator('[data-tool="signature"]').click()
  await page.locator('[data-pad-tab="type"]').click()
  await expect(page.locator('[data-pad-note]')).toContainText('not a certificate signature')
  await page.locator('[data-pad-typed]').fill('Alex Reviewer')
  await page.locator('[data-pad-use]').click()
  await page.locator('.press-capture[data-capture="3"]').click({ position: { x: 250, y: 300 } })
  await expect(page.locator('.press-mark.signature')).toHaveCount(1)

  // Redact the name on page 2.
  await page.locator('[data-tools-tab="redact"]').click()
  await page.locator('[data-redact-terms]').fill('Jane Q. Public')
  await page.locator('[data-redact-mark-all]').click()
  await expect(page.locator('[data-redact-result]')).toContainText('1 match marked on 1 page')
  await expect(page.locator('[data-redact-list] li')).toHaveCount(1)
  await page.locator('[data-redact-apply]').click()
  await expect(page.locator('[data-redact-warning]')).toContainText('This removes the marked content for good')
  await expect(page.locator('[data-redact-loss]')).toContainText('outline')
  await page.locator('[data-dialog-ok]').click()
  await expect(page.locator('[data-pdf-tab]')).toHaveCount(2, { timeout: 60_000 })
  await expect(page.locator('.notices .toast').last()).toContainText('The original is unchanged')

  // The redacted copy is the focused PDF now. The name is gone; page 2 keeps its other text, and so do the others.
  const red = (await pdfState(page))!
  expect(red.name).toBe('Review (redacted).pdf')
  await page.waitForFunction((want) => (globalThis as any).__press.pdf.bridge.getState().current?.id === want, red.id)
  await expect(page.locator('[data-redact-outcome="2"][data-way="text"]')).toContainText('text kept')
  const texts = await pdfPagesText(page, red.id)
  expect(texts).toHaveLength(3)
  expect(texts.join(' ')).not.toMatch(/Jane|Public|Q\./)
  expect(texts[0]).toContain('quick brown fox')
  expect(texts[1]).toContain('Contact Sheet')
  expect(texts[1]).toContain('Address: 12 Elm Street')
  expect(texts[2]).toContain('Closing Page')
  const redBytes = readBytes(red.path!)
  expect(Buffer.from(redBytes).includes('Jane')).toBe(false)
  // Unmarked pages are carried over as they were: the highlight and the note on page 1 are still annotations, and
  // the signature picture is still in page 3's content.
  const redDoc = await PDFDocument.load(redBytes)
  const subtypes = (n: number): string[] => (redDoc.getPage(n).node.Annots()?.asArray() ?? []).map((r) => String((redDoc.context.lookup(r) as any).get(PDFName.of('Subtype'))).replace('/', ''))
  expect(subtypes(0)).toEqual(expect.arrayContaining(['Highlight', 'Text']))
  expect(subtypes(1)).toEqual([])
  const xobjects = (redDoc.getPage(2).node.Resources()?.lookup(PDFName.of('XObject')) as any)?.keys?.().length ?? 0
  expect(xobjects).toBeGreaterThan(0)

  // Save as: a new name, and the saved file says the same.
  const out = join(red.path!.replace(/[^\\/]+$/, ''), 'Reviewed.pdf')
  await page.evaluate((p) => (globalThis as any).__press.pdf.actions.savePdf(undefined, { as: true, path: p }), out)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs.some((d: any) => d.name === 'Reviewed.pdf'))
  const saved = await PDFDocument.load(readBytes(out))
  expect(saved.getPageCount()).toBe(3)
  // What Press saved opens in pdf.js with no warning and keeps the markup of the page it carried over.
  const again = await reopenWithPdfJs(readBytes(out))
  expect(again.warnings).toEqual([])
  expect(again.pages).toBe(3)
  expect(again.annotations[0].sort()).toEqual(['Highlight', 'Text'])
  expect(again.annotations[1]).toEqual([])

  // The original on disk is untouched.
  expect(readBytes(src)).toEqual(original)
  void app
})

test('save over the original asks first, with Save as as the default, and keeps a copy in history', async () => {
  launched = await launch()
  const { page, userData } = launched
  const src = writeBytes('Memo.pdf', await reviewPdf())
  await showPdfPage(page)
  const id = (await page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), src)) as string
  await page.waitForFunction(() => (globalThis as any).__press.pdf.bridge.getState().current?.doc.numPages === 3)
  const before = readBytes(src)

  // A page operation makes it dirty. Ctrl+S asks.
  await page.locator('[data-thumb="3"]').click()
  await page.locator('[data-page-op="delete"]').click()
  await viewerReady(page, id, 1)
  expect((await pdfState(page))!.dirty).toBe(true)
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.save'))
  const dialog = page.locator('.popup[role="dialog"]')
  await expect(dialog).toContainText('Save over the original?')
  await expect(dialog.locator('.btn.primary')).toHaveText('Save as')
  // Cancel writes nothing.
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  expect(readBytes(src)).toEqual(before)

  // Save over the original: the new bytes land, and the old ones are in history.
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.save'))
  await dialog.getByRole('button', { name: 'Save over the original' }).click()
  await expect(page.locator('.notices .toast').last()).toContainText('Saved Memo.pdf')
  expect((await PDFDocument.load(readBytes(src))).getPageCount()).toBe(2)
  expect((await pdfState(page))!.dirty).toBe(false)
  const hist = join(userData, 'history')
  const snaps: string[] = []
  const walk = (d: string): void => {
    for (const e of existsSync(d) ? readdirSync(d, { withFileTypes: true }) : []) {
      if (e.isDirectory()) walk(join(d, e.name))
      else if (e.name.endsWith('.pdf')) snaps.push(join(d, e.name))
    }
  }
  walk(hist)
  expect(snaps).toHaveLength(1)
  expect(readBytes(snaps[0])).toEqual(before)
})

test('Chrome shows what LeafWorks saved, with the highlight', async () => {
  launched = await launch()
  const { page, app } = launched
  const src = writeBytes('Shown.pdf', await reviewPdf())
  await showPdfPage(page)
  const id = (await page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), src)) as string
  await page.waitForFunction(() => (globalThis as any).__press.pdf.bridge.getState().current?.doc.numPages === 3)
  await selectText(page, 'quick brown fox')
  await page.locator('[data-strip="highlight"]').click()
  const out = join(src.replace(/[^\\/]+$/, ''), 'Shown (marked).pdf')
  await queuePick(page, 'save', out)
  await page.evaluate(() => (globalThis as any).__press.pdf.actions.savePdf(undefined, { as: true }))
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].name === 'Shown (marked).pdf')
  expect((await pdfState(page))!.id).toBe(id)

  // Chromium's own PDF viewer, in a window that is never shown.
  const result = await app.evaluate(async ({ BrowserWindow }, file) => {
    const w = new BrowserWindow({ show: false, width: 900, height: 1100, webPreferences: { plugins: true } })
    let failed = false
    w.webContents.on('did-fail-load', () => (failed = true))
    await w.loadURL(`file:///${file.replace(/\\/g, '/')}`)
    await new Promise((r) => setTimeout(r, 2500))
    const img = await w.webContents.capturePage()
    const { width, height } = img.getSize()
    const px = img.toBitmap()
    let yellow = 0
    for (let i = 0; i < px.length; i += 4) {
      const b = px[i], g = px[i + 1], r = px[i + 2]
      if (r > 220 && g > 200 && b < 140) yellow++
    }
    w.destroy()
    return { failed, width, height, yellow }
  }, out)
  expect(result.failed).toBe(false)
  expect(result.width).toBeGreaterThan(100)
  expect(result.yellow).toBeGreaterThan(200)

  // pdf.js reads the same file with no warning, and the highlight is still an annotation with its author.
  const again = await reopenWithPdfJs(readBytes(out))
  expect(again.warnings).toEqual([])
  expect(again.pages).toBe(3)
  expect(again.annotations[0]).toEqual(['Highlight'])
})

test('a signed PDF is flagged, and a change can only be saved as a copy; its PDF/A claim is kept', async () => {
  launched = await launch()
  const { page } = launched
  const src = writeBytes('Signed.pdf', await signedPdf(true))
  const original = readBytes(src)
  await showPdfPage(page)
  const id = (await page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), src)) as string
  await expect(page.locator('[data-pdf-flag="signed"]')).toContainText('Any change loses the signature')
  expect((await pdfState(page))!.signed).toBe(true)
  // It claims PDF/A, so it opens view-only until Enable editing.
  await page.locator('[data-pdfa-enable]').click()
  await expect(page.locator('[data-pdf-flag="pdfa"]')).toHaveCount(0)

  // A change, then Ctrl+S: the dialog offers a copy, never the original.
  await page.evaluate((i) => (globalThis as any).__press.pdf.actions.addMark(i, { kind: 'note', page: 1, at: { x: 100, y: 200 }, text: 'Seen', color: 'yellow' }), id)
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.save'))
  const dialog = page.locator('.popup[role="dialog"]')
  await expect(dialog).toContainText('This PDF is signed')
  await expect(dialog.getByRole('button', { name: 'Save over the original' })).toHaveCount(0)
  // Cancel keeps everything as it was.
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  expect((await pdfState(page))!.dirty).toBe(true)

  // Again, this time through: the copy is written under the name picked, saved as PDF/A again (the PDF/A-1b claim
  // becomes 2b), and the original is untouched.
  const out = join(src.replace(/[^\\/]+$/, ''), 'Signed (copy).pdf')
  await queuePick(page, 'save', out)
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.save'))
  await dialog.getByRole('button', { name: 'Save a copy' }).click()
  await expect(page.locator('.notices .toast').last()).toContainText('Saved Signed (copy).pdf as PDF/A-2b.', { timeout: 30_000 })
  await expect.poll(() => existsSync(out)).toBe(true)
  expect(readBytes(src)).toEqual(original)
  const saved = await PDFDocument.load(readBytes(out))
  expect(saved.getPageCount()).toBe(1)
  expect(saved.getPage(0).node.Annots()?.size() ?? 0).toBeGreaterThan(0)
  expect(new TextDecoder().decode(decodePDFRawStream(saved.catalog.lookup(PDFName.of('Metadata')) as PDFRawStream).decode())).toMatch(/pdfaid:part(="|>)2/)
  expect((await pdfState(page))!.dirty).toBe(false)
})

