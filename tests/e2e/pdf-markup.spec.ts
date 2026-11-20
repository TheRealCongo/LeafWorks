// Brief 07: opening odd PDFs, the annotation tools, filling forms and placing text on a form without fields.
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { PDFDict, PDFDocument, PDFName, StandardFonts } from 'pdf-lib'
import { launch, type Launched } from './helpers'
import { BROKEN_PDF, ENCRYPTED_PDF, FORM_PDF, SCANNED_PDF, copyPdf, damagedButReadable, pdfPagesText, pdfState, queuePick, readBytes, showPdfPage, viewerReady, writeBytes } from './pdfs'
// The functions given to page.evaluate run in the window; these names are its globals.
declare const document: any
declare const window: any
declare const MouseEvent: any


let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

async function plain(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  for (let i = 1; i <= 2; i++) {
    const p = doc.addPage([612, 792])
    p.drawText(`Plain page ${i}`, { x: 72, y: 700, size: 22, font })
    p.drawText('The quick brown fox jumps over the lazy dog.', { x: 72, y: 660, size: 12, font })
  }
  return doc.save()
}

async function openAndWait(page: Page, path: string): Promise<string> {
  const id = (await page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), path)) as string
  await page.waitForFunction((want) => (globalThis as any).__press.pdf.bridge.getState().current?.id === want, id)
  return id
}

/** The annotation types in a saved PDF, read with pdf-lib. */
async function annotTypes(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes)
  const out: string[] = []
  for (const page of doc.getPages()) {
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const dict = doc.context.lookup(ref) as PDFDict
      out.push(String(dict.get(PDFName.of('Subtype'))?.toString()).replace('/', ''))
    }
  }
  return out.sort()
}

test('an encrypted PDF asks for its password, then opens read-only; a scan says it has no text', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const opening = page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), ENCRYPTED_PDF)
  await page.locator('.popup input.field').fill('nope')
  await page.locator('.popup .btn.primary').click()
  await expect(page.locator('.popup')).toContainText("didn't work")
  await page.locator('.popup input.field').fill('press')
  await page.locator('.popup .btn.primary').click()
  const id = (await opening) as string
  expect(id).toBeTruthy()
  await page.waitForFunction((want) => (globalThis as any).__press.pdf.bridge.getState().current?.id === want, id)
  await expect(page.locator('[data-pdf-flag="locked"]')).toContainText('protected')
  const rotate = page.locator('[data-tool-id="rotate-right"]')
  await expect(rotate).toBeDisabled()
  await expect(rotate).toHaveAttribute('title', /protected/)
  // The thumbnail buttons are off too, and say why.
  await expect(page.locator('[data-page-op="delete"]')).toBeDisabled()

  const scanned = await openAndWait(page, SCANNED_PDF)
  await expect(page.locator('[data-pdf-flag="notext"]')).toContainText('no text', { timeout: 15_000 })
  await page.evaluate(() => (globalThis as any).__press.runCommand('edit.find'))
  await expect(page.locator('[data-find-unreadable]')).toContainText("can't search")
  expect((await pdfState(page))!.id).toBe(scanned)
})

test('a damaged PDF that pdf.js can rebuild offers Open anyway, and then it cannot be changed', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const opening = page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), damagedButReadable())
  const dialog = page.locator('.popup[role="dialog"]')
  await expect(dialog).toContainText('damaged')
  await dialog.getByRole('button', { name: 'Open anyway' }).click()
  const id = (await opening) as string
  expect(id).toBeTruthy()
  await expect(page.locator('[data-pdf-flag="locked"]')).toContainText('damaged')
  await expect(page.locator('[data-tool-id="rotate-right"]')).toBeDisabled()
  expect((await pdfState(page))?.pages).toBe(3)
})

test('a PDF that is cut short and cannot be rebuilt says so and opens nothing', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  expect(await page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), BROKEN_PDF)).toBeNull()
  await expect(page.locator('.notices .toast').last()).toContainText('damaged or cut short')
  expect(await pdfState(page)).toBeNull()
})

test('ink, free text, a stamp and an underline are written into the saved file with the profile name', async () => {
  launched = await launch()
  const { page } = launched
  await page.evaluate(() => (globalThis as any).__press.settings.setState((s: any) => ({ settings: { ...s.settings, profile: { ...s.settings.profile, name: 'Pat Reviewer' } } })))
  const src = writeBytes('Marks.pdf', await plain())
  await showPdfPage(page)
  const id = await openAndWait(page, src)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.bridge.getState().current.viewer.getPageView(0)?.renderingState === 3)

  // Ink: drag across the page.
  await page.locator('[data-tool="ink"]').click()
  const cap = page.locator('.press-capture[data-capture="1"]')
  const box = (await cap.boundingBox())!
  await page.mouse.move(box.x + 100, box.y + 300)
  await page.mouse.down()
  for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + 100 + i * 15, box.y + 300 + Math.sin(i) * 20, { steps: 2 })
  await page.mouse.up()
  expect(await page.evaluate(() => (globalThis as any).__press.pdf.store.getState().docs[0].pending.map((m: any) => m.kind))).toEqual(['ink'])

  // Free text.
  await page.locator('[data-tool="text"]').click()
  await page.locator('.press-capture[data-capture="1"]').click({ position: { x: 120, y: 420 } })
  await page.locator('.popup input.field').fill('Approve this section')
  await page.locator('.popup .btn.primary').click()
  await expect(page.locator('.press-mark.text')).toHaveCount(1)

  // A stamp: pick APPROVED, then place it.
  await page.locator('[data-tool="stamp"]').click()
  await page.locator('[data-choice="APPROVED"]').click()
  await page.locator('.press-capture[data-capture="1"]').click({ position: { x: 300, y: 520 } })
  await expect(page.locator('.press-mark.stamp')).toHaveCount(1)

  // Underline: Shift+H cycles highlight to underline; select text and mark it.
  await page.locator('.viewer-scroll').focus()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Shift+H')
  expect(await page.evaluate(() => (globalThis as any).__press.pdf.ui.getState().variant)).toBe('underline')
  await page.evaluate(() => {
    const span = [...document.querySelectorAll('.textLayer span')].find((s) => s.textContent?.includes('quick brown fox'))!
    const sel = window.getSelection()!
    sel.removeAllRanges()
    const r = document.createRange()
    r.selectNodeContents(span)
    sel.addRange(r)
    span.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].pending.some((m: any) => m.kind === 'underline'))

  // Marks can be dragged: move the stamp, and the store follows.
  const before = await page.evaluate(() => (globalThis as any).__press.pdf.store.getState().docs[0].pending.find((m: any) => m.kind === 'stamp').rect)
  await page.locator('[data-tool="select"]').click()
  const stamp = page.locator('.press-mark.stamp')
  const sb = (await stamp.boundingBox())!
  await page.mouse.move(sb.x + 20, sb.y + 10)
  await page.mouse.down()
  await page.mouse.move(sb.x + 60, sb.y + 50, { steps: 4 })
  await page.mouse.up()
  const after = await page.evaluate(() => (globalThis as any).__press.pdf.store.getState().docs[0].pending.find((m: any) => m.kind === 'stamp').rect)
  expect(after.x).toBeGreaterThan(before.x + 20)

  // Save as: the file has all four, by the profile name.
  const out = join(src.replace(/[^\\/]+$/, ''), 'Marks (reviewed).pdf')
  await page.evaluate((p) => (globalThis as any).__press.pdf.actions.savePdf(undefined, { as: true, path: p }), out)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].name === 'Marks (reviewed).pdf')
  const types = await annotTypes(readBytes(out))
  expect(types).toEqual(['FreeText', 'Ink', 'Stamp', 'Underline'])
  const doc = await PDFDocument.load(readBytes(out))
  const authors = doc.getPage(0).node.Annots()!.asArray().map((r) => String((doc.context.lookup(r) as any).get(doc.context.obj('T'))?.decodeText?.() ?? ''))
  expect(new Set(authors.filter(Boolean))).toEqual(new Set(['Pat Reviewer']))
  expect((await pdfState(page))!.id).toBe(id)
})

test('the tool keys work in the viewer and can be turned off in Settings', async () => {
  launched = await launch()
  const { page } = launched
  const src = writeBytes('Keys.pdf', await plain())
  await showPdfPage(page)
  await openAndWait(page, src)
  const tool = (): Promise<string> => page.evaluate(() => (globalThis as any).__press.pdf.ui.getState().tool)
  await page.locator('.viewer-scroll').focus()
  await page.keyboard.press('h')
  expect(await tool()).toBe('highlight')
  await page.keyboard.press('Escape')
  expect(await tool()).toBe('select')
  await page.keyboard.press('n')
  expect(await tool()).toBe('note')
  await page.keyboard.press('Escape')
  // Off: the letters do nothing.
  await page.evaluate(() => (globalThis as any).__press.settings.setState((s: any) => ({ settings: { ...s.settings, pdf: { ...s.settings.pdf, toolKeys: false } } })))
  await page.locator('.viewer-scroll').focus()
  await page.keyboard.press('h')
  expect(await tool()).toBe('select')
  await expect(page.locator('[data-tool="highlight"]')).not.toHaveAttribute('title', /\(H\)/)
})

test('form fields: typing on the page is saved, and Flatten on save removes the fields', async () => {
  launched = await launch()
  const { page } = launched
  const src = copyPdf(FORM_PDF, 'Form.pdf')
  await showPdfPage(page)
  const id = await openAndWait(page, src)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.bridge.getState().current.viewer.getPageView(0)?.renderingState === 3)
  const input = page.locator('.annotationLayer input[type="text"]').first()
  await input.waitFor()
  await input.fill('Typed on the page')
  await input.blur()
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].formEdits === true)
  expect((await pdfState(page))!.dirty).toBe(true)

  // The Forms tab lists every field.
  await page.locator('[data-tools-tab="forms"]').click()
  await expect(page.locator('[data-form-list] li')).toHaveCount(8)

  // Flatten on save, then Save as.
  await page.locator('[data-forms-tab] .toggle').click()
  const out = join(src.replace(/[^\\/]+$/, ''), 'Form (flat).pdf')
  await page.evaluate((p) => (globalThis as any).__press.pdf.actions.savePdf(undefined, { as: true, path: p }), out)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].name === 'Form (flat).pdf')
  const saved = await PDFDocument.load(readBytes(out))
  expect(saved.getForm().getFields()).toHaveLength(0)
  const live = await PDFDocument.load(new Uint8Array(await page.evaluate(() => Array.from((globalThis as any).__press.pdf.store.getState().docs[0].bytes as Uint8Array))))
  expect(live.getForm().getFields().length).toBeGreaterThan(0)
  void id
})

test('a form without fields takes text, a check mark, a cross and the date, burned into the page on save', async () => {
  launched = await launch()
  const { page } = launched
  const src = writeBytes('Paper.pdf', await plain())
  await showPdfPage(page)
  await openAndWait(page, src)
  await page.locator('[data-tools-tab="forms"]').click()
  await expect(page.locator('[data-forms-tab]')).toContainText('no form fields')
  const place = async (kind: string, y: number): Promise<void> => {
    await page.locator(`[data-fill="${kind}"]`).click()
    await page.locator('.press-capture[data-capture="1"]').click({ position: { x: 200, y } })
  }
  await place('check', 200)
  await place('cross', 240)
  await place('date', 280)
  await page.locator('[data-fill="text"]').click()
  await page.locator('.press-capture[data-capture="1"]').click({ position: { x: 200, y: 330 } })
  await page.locator('.popup input.field').fill('Filled in by hand')
  await page.locator('.popup .btn.primary').click()
  await expect(page.locator('.press-mark.burn')).toHaveCount(4)
  const out = join(src.replace(/[^\\/]+$/, ''), 'Paper (filled).pdf')
  await page.evaluate((p) => (globalThis as any).__press.pdf.actions.savePdf(undefined, { as: true, path: p }), out)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].name === 'Paper (filled).pdf')
  const st = (await pdfState(page))!
  await viewerReady(page, st.id, 1)
  const text = (await pdfPagesText(page, st.id))[0]
  expect(text).toContain('Filled in by hand')
  expect(text).toMatch(/\d{1,2} [A-Z][a-z]{2} \d{4}/)
  void queuePick
})
