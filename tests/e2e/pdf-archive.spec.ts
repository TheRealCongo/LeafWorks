// PDF/A files open view-only, as Acrobat opens them: a banner says so and Enable editing turns the tools on. A file
// LeafWorks may not change (PDF/A before Enable editing, or limited by its owner) takes no typing in its form fields,
// and Save refuses values that got in anyway. Saving an edited PDF/A file makes it PDF/A again, or takes the claim
// out and says why.
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { PDFDocument, PDFName } from 'pdf-lib'
import { launch, type Launched } from './helpers'
import { FORM_PDF, SCANNED_PDF, folder, pdfState, readBytes, showPdfPage, writeBytes } from './pdfs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

/** A copy of a fixture whose XMP says it is PDF/A-2b. */
async function claimPdfA(src: string, name: string): Promise<string> {
  const doc = await PDFDocument.load(readBytes(src))
  const xmp = doc.context.stream('<rdf:Description xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdfaid:part="2" pdfaid:conformance="B"/>', { Type: 'Metadata', Subtype: 'XML' })
  doc.catalog.set(PDFName.of('Metadata'), doc.context.register(xmp))
  return writeBytes(name, await doc.save())
}

async function openShown(page: Page, path: string): Promise<string> {
  const id = (await page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), path)) as string
  expect(id).toBeTruthy()
  await waitShown(page, id, 0)
  return id
}

async function waitShown(page: Page, id: string, minVersion: number): Promise<void> {
  await page.waitForFunction(
    ([want, v]) => {
      const b = (globalThis as any).__press.pdf.bridge.getState().current
      return !!b && b.id === want && b.version >= v && b.viewer.getPageView(0)?.renderingState === 3
    },
    [id, minVersion] as const
  )
}

const formEdits = (page: Page, id: string): Promise<boolean> => page.evaluate((i) => (globalThis as any).__press.pdf.store.getState().docs.find((d: any) => d.id === i).formEdits, id)

/**
 * Clicks the first text field on the page as a person would and types into it; returns what the field then holds.
 * The text has none of the viewer's tool keys (H, N, T, D, S, R), so typing that misses the field picks no tool.
 */
async function typeInField(page: Page, text: string): Promise<string> {
  const input = page.locator('.annotationLayer input[type="text"]').first()
  await input.waitFor({ state: 'attached' })
  const box = await input.boundingBox()
  if (!box) throw new Error('The text field has no box on the page')
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await page.keyboard.type(text)
  // Tab through the page as well: a view-only file's fields can't be reached that way either.
  await page.keyboard.press('Tab')
  await page.keyboard.type(text)
  return input.inputValue()
}

test('a PDF/A file opens view-only; Enable editing turns the tools on and runs the no-text scan', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const id = await openShown(page, await claimPdfA(SCANNED_PDF, 'Archive scan.pdf'))

  const flag = page.locator('[data-pdf-flag="pdfa"]')
  await expect(flag).toContainText('archive (PDF/A)')
  await expect(page.locator('[data-pdf-flag="locked"]')).toHaveCount(0)
  await expect(page.locator('.viewer-bar [data-tool="highlight"]')).toBeDisabled()
  await expect(page.locator('[data-tool-id="rotate-right"]')).toBeDisabled()
  await expect(page.locator('[data-tool-id="ocr"]')).toBeDisabled()
  // Reading tools still work on it.
  await expect(page.locator('[data-tool-id="convert"]')).toBeEnabled()
  // The scan for pages without text waits for Enable editing.
  await page.waitForTimeout(500)
  expect((await pdfState(page))!.noText).toEqual([])
  await expect(page.locator('[data-pdf-flag="notext"]')).toHaveCount(0)

  // Properties says why and what to do.
  await page.locator('[data-tool-id="properties"]').click()
  await expect(page.locator('[data-properties-security]')).toContainText('Click Enable editing in the banner to change it.')
  await page.locator('.popup button.btn', { hasText: /^Close$/ }).click()

  await flag.locator('[data-pdfa-enable]').click()
  await waitShown(page, id, 1)
  await expect(flag).toHaveCount(0)
  expect((await pdfState(page))!.locked).toBeNull()
  await expect(page.locator('.viewer-bar [data-tool="highlight"]')).toBeEnabled()
  await expect(page.locator('[data-tool-id="rotate-right"]')).toBeEnabled()
  await expect(page.locator('[data-pdf-flag="notext"]')).toContainText('no text', { timeout: 15_000 })
  // The claim is remembered, so saving makes the file PDF/A again.
  expect(await page.evaluate((i) => (globalThis as any).__press.pdf.store.getState().docs.find((d: any) => d.id === i).archive, id)).toBe('PDF/A-2b')
  expect((await pdfState(page))!.dirty).toBe(false)
})

test('a PDF/A form takes no typing until Enable editing; after it, typing marks it changed', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const id = await openShown(page, await claimPdfA(FORM_PDF, 'Archive form.pdf'))
  await expect(page.locator('[data-pdf-flag="pdfa"]')).toBeVisible()

  expect(await typeInField(page, 'quiz')).toBe('')
  expect(await formEdits(page, id)).toBe(false)
  expect((await pdfState(page))!.dirty).toBe(false)

  await page.locator('[data-pdfa-enable]').click()
  await waitShown(page, id, 1)
  const input = page.locator('.annotationLayer input[type="text"]').first()
  await input.waitFor()
  await input.fill('Typed after')
  await input.blur()
  await expect.poll(() => formEdits(page, id)).toBe(true)
  expect((await pdfState(page))!.dirty).toBe(true)
})

test('a form limited by its owner takes no typing, and Save refuses values that got in anyway', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const doc = await PDFDocument.load(readBytes(FORM_PDF))
  doc.encrypt({ userPassword: 'open', ownerPassword: 'owner-only', permissions: { modifying: false, printing: 'highResolution', copying: true, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true } })
  const limited = writeBytes('Limited form.pdf', await doc.save())
  const opening = page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), limited)
  await page.locator('.popup input.field').fill('open')
  await page.locator('.popup .btn.primary').click()
  const id = (await opening) as string
  await waitShown(page, id, 0)
  await expect(page.locator('[data-pdf-flag="locked"]')).toContainText('owner limited')
  await expect(page.locator('[data-pdfa-enable]')).toHaveCount(0)

  expect(await typeInField(page, 'quiz')).toBe('')
  expect(await formEdits(page, id)).toBe(false)

  // Values that reach the file some other way are still not written.
  await page.evaluate((i) => (globalThis as any).__press.pdf.actions.patchPdf(i, { formEdits: true }), id)
  const out = join(folder(), 'Limited (copy).pdf')
  expect(await page.evaluate(([i, p]) => (globalThis as any).__press.pdf.actions.savePdf(i, { as: true, path: p }), [id, out] as const)).toBe(false)
  await expect(page.locator('.notices .toast').last()).toContainText('owner limited')
  expect(existsSync(out)).toBe(false)
})
