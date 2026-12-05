// Save as PDF/A (archive): the dialog lists what will be fixed and what can't be, offers 2u only when every font maps
// to Unicode, and writes "<name> (PDF-A).pdf" as a copy with the claim, an output intent, an ID and embedded fonts,
// never encrypted and never over the original. PRESS_PDFA_OUT keeps the written copies for veraPDF.
import { existsSync } from 'fs'
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { launch, type Launched } from './helpers'
import { FORM_PDF, TEXT_PDF, copyPdf, openPdf, queuePick, readBytes, showPdfPage, signedPdf, writeBytes } from './pdfs'
import { expectArchive, rareFont, withoutUnicode } from './pdfaFiles'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

async function openTool(page: Page): Promise<void> {
  await page.locator('[data-tool-id="pdfa"]').click()
  await expect(page.locator('[data-pdfa-report]')).toBeVisible({ timeout: 30_000 })
}

const lastToast = (page: Page) => page.locator('.notices .toast').last()

test('text.pdf: the dialog lists the fixes, offers 2u, and writes a PDF/A-2u copy beside the untouched original', async () => {
  test.setTimeout(120_000)
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const src = copyPdf(TEXT_PDF, 'Report.pdf')
  const original = readBytes(src)
  await openPdf(page, src)
  await openTool(page)
  await expect(page.locator('[data-pdfa-blocker]')).toHaveCount(0)
  await expect(page.locator('[data-pdfa-fix]').first()).toContainText('Helvetica')
  const level = page.locator('[data-pdfa-level]')
  await expect(level).toHaveValue('2b')
  await expect(level.locator('option[value="2u"]')).toHaveJSProperty('disabled', false)
  await expect(page.locator('[data-pdfa-signed]')).toHaveCount(0)
  await level.selectOption('2u')

  const out = join(src.replace(/[^\\/]+$/, ''), 'Report (PDF-A).pdf')
  await queuePick(page, 'save', out)
  await page.locator('[data-pdfa-convert]').click()
  await expect(lastToast(page)).toContainText('Saved Report (PDF-A).pdf as PDF/A-2u.', { timeout: 30_000 })
  await expectArchive(out, 'U')
  expect(readBytes(src)).toEqual(original)
  expect((await page.evaluate(() => (globalThis as any).__press.pdf.store.getState().docs.length)) as number).toBe(1)

  // The copy opens as an archive.
  await openPdf(page, out)
  await expect(page.locator('[data-pdf-flag="pdfa"]')).toContainText('archive (PDF/A)')
})

test('form.pdf: the missing field look is drawn and the copy is PDF/A-2b; picking the original is refused', async () => {
  test.setTimeout(120_000)
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const src = copyPdf(FORM_PDF, 'Form.pdf')
  const original = readBytes(src)
  await openPdf(page, src)
  await openTool(page)
  await expect(page.locator('[data-pdfa-blocker]')).toHaveCount(0)
  await expect(page.locator('[data-pdfa-fix]', { hasText: 'Drew the look' })).toHaveCount(1)

  // Picking the original's own name writes nothing.
  await queuePick(page, 'save', src)
  await page.locator('[data-pdfa-convert]').click()
  await expect(lastToast(page)).toContainText('never replaces the original')
  expect(readBytes(src)).toEqual(original)

  const out = join(src.replace(/[^\\/]+$/, ''), 'Form (PDF-A).pdf')
  await queuePick(page, 'save', out)
  await page.locator('[data-pdfa-convert]').click()
  await expect(lastToast(page)).toContainText('Saved Form (PDF-A).pdf as PDF/A-2b.', { timeout: 30_000 })
  await expectArchive(out, 'B')
  expect(readBytes(src)).toEqual(original)
})

test('2u is off when a font has no Unicode map, a blocker turns Convert off, and a signed file warns first', async () => {
  test.setTimeout(120_000)
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const cancel = async (): Promise<void> => {
    await page.locator('.popup button.btn', { hasText: /^Cancel$/ }).click()
    await expect(page.locator('[data-pdfa-report]')).toHaveCount(0)
  }

  await openPdf(page, await withoutUnicode())
  await openTool(page)
  await expect(page.locator('[data-pdfa-blocker]')).toHaveCount(0)
  // Playwright's toBeDisabled doesn't read an option's own disabled flag, so the property is checked.
  await expect(page.locator('[data-pdfa-level] option[value="2u"]')).toHaveJSProperty('disabled', true)
  await expect(page.locator('.popup')).toContainText('PDF/A-2u needs every font to say which characters it draws')
  await expect(page.locator('[data-pdfa-convert]')).toBeEnabled()
  await cancel()

  const rare = await rareFont()
  await openPdf(page, rare)
  await openTool(page)
  await expect(page.locator('[data-pdfa-blocker]')).toContainText('Zz Rare Display')
  await expect(page.locator('[data-pdfa-convert]')).toBeDisabled()
  await expect(page.locator('[data-pdfa-level]')).toBeDisabled()
  await cancel()
  expect(existsSync(rare.replace(/\.pdf$/, ' (PDF-A).pdf'))).toBe(false)

  await openPdf(page, writeBytes('Signed.pdf', await signedPdf()))
  await openTool(page)
  await expect(page.locator('[data-pdfa-signed]')).toContainText("won't keep a valid signature")
  await cancel()
})
