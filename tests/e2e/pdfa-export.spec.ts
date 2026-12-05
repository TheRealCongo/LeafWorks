// PDF/A on Export PDF: the chip in the Export pane turns it on for documents and Word documents alike, and the
// written files carry the PDF/A-2u XMP, the sRGB output intent and an ID. PRESS_PDFA_OUT keeps a copy of the files
// for a validator (veraPDF) to check. With a Word document in front, the Proof panes speak to it.
import { copyFileSync, existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { expect, test } from '@playwright/test'
import { PDFArray, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib'
import { GUIDE, ROOT, copyFixture, openDoc } from './docs'
import { launch, tmpDir, type Launched } from './helpers'
import { queuePick } from './pdfs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

async function archived(path: string): Promise<void> {
  const doc = await PDFDocument.load(readFileSync(path), { updateMetadata: false })
  const xmp = new TextDecoder().decode(decodePDFRawStream(doc.catalog.lookup(PDFName.of('Metadata')) as PDFRawStream).decode())
  expect(xmp).toMatch(/pdfaid:part(="|>)2/)
  expect(xmp).toMatch(/pdfaid:conformance(="|>)U/)
  expect(doc.catalog.lookup(PDFName.of('OutputIntents'), PDFArray).size()).toBe(1)
  expect(doc.context.trailerInfo.ID).toBeTruthy()
  const keep = process.env.PRESS_PDFA_OUT
  if (keep) copyFileSync(path, join(keep, path.split(/[\\/]/).pop()!))
}

test('the PDF/A chip makes Export PDF write PDF/A-2u, for a document and for a Word document', async () => {
  test.setTimeout(240_000)
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))
  await page.evaluate(() => (globalThis as any).__press.runCommand('proof.open'))
  const chip = page.locator('[data-export-opt="pdfa"]')
  await expect(chip).toHaveAttribute('aria-pressed', 'false')
  await chip.click()
  await expect(chip).toHaveAttribute('aria-pressed', 'true')
  expect(await page.evaluate(() => (globalThis as any).__press.settings.getState().settings.pdf.archive)).toBe(true)
  await page.evaluate(() => (globalThis as any).__press.exportPdf())
  await expect.poll(() => page.evaluate(() => (globalThis as any).__press.lastExport()), { timeout: 120_000 }).not.toBeNull()
  const r = await page.evaluate(() => (globalThis as any).__press.lastExport())
  expect(r.issues.filter((i: any) => i.severity === 'error')).toEqual([])
  await archived(r.path)

  // A Word document exported with the same setting.
  const docx = join(tmpDir('press-e2e-pdfa-word-'), 'Briefing.docx')
  copyFileSync(join(ROOT, 'tests/fixtures/word/briefing-libreoffice.docx'), docx)
  await page.evaluate((p) => (globalThis as any).__press.open(p), docx)
  await page.locator('[data-word-bar]').waitFor()
  const out = join(tmpDir('press-e2e-pdfa-word-out-'), 'Briefing.pdf')
  await queuePick(page, 'docsave', out)
  await page.keyboard.press('Control+e')
  await expect.poll(() => existsSync(out), { timeout: 30_000 }).toBe(true)
  await archived(out)
})

test('with a Word document in front, Proof shows its Export PDF button and PDF/A choice, and Preflight says its checks are for TG documents', async () => {
  launched = await launch()
  const { page } = launched
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.newWord'))
  await page.locator('[data-word-bar]').waitFor()
  await page.evaluate(() => (globalThis as any).__press.runCommand('proof.open'))

  await expect(page.locator('[data-preflight-word]')).toContainText('TG documents')
  const pane = page.locator('[data-export-word]')
  await expect(pane).toBeVisible()
  const chip = pane.locator('[data-export-opt="pdfa"]')
  await expect(chip).toHaveAttribute('aria-pressed', 'false')
  await chip.click()
  await expect(chip).toHaveAttribute('aria-pressed', 'true')

  const out = join(tmpDir('press-e2e-proof-word-'), 'New.pdf')
  await queuePick(page, 'docsave', out)
  await pane.locator('[data-export]').click()
  await expect.poll(() => existsSync(out), { timeout: 30_000 }).toBe(true)
  await archived(out)
})
