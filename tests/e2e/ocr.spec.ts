// Recognize text (OCR) in the PDF page: a scan says it has no text and offers Recognize text; recognizing from the
// banner or from Tools > Convert reads every page (the chip says which), the words become findable and survive Save
// as, nothing goes over the network, Cancel leaves the file as it was, and a PDF its owner locked can't be changed.
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { closeLikeUser, launch, tmpDir, type Launched } from './helpers'
import { chipLabels, networkRequests, ownerLimitedScan, recordChipLabels, scanOfTextPdf, writeScan } from './ocr'
import { pdfPagesText, pdfState, showPdfPage, viewerReady } from './pdfs'

let launched: Launched | undefined

test.afterEach(async () => {
  if (launched) await closeLikeUser(launched.app)
  launched = undefined
})

async function open(page: Page, path: string): Promise<string> {
  const id = (await page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), path)) as string
  await page.waitForFunction((want) => {
    const b = (globalThis as any).__press.pdf.bridge.getState().current
    return !!b && b.id === want && b.viewer.getPageView(b.viewer.currentPageNumber - 1)?.renderingState === 3
  }, id)
  return id
}

/** Waits for a recognize run to finish: its done message, then the new bytes drawn and the text scan done. */
async function recognized(page: Page, id: string, version: number): Promise<void> {
  await expect(page.locator('[data-notice="ok"]').filter({ hasText: /Recognized \d+ words on 3 pages\. Find and copy now see them\./ })).toBeVisible({ timeout: 90_000 })
  await viewerReady(page, id, version + 1)
  await expect.poll(async () => (await pdfState(page))?.noText, { timeout: 15_000 }).toEqual([])
  await expect(page.locator('[data-pdf-flag="notext"]')).toHaveCount(0)
}

async function expectFound(page: Page, words: string, count: string): Promise<void> {
  await page.evaluate(() => (globalThis as any).__press.runCommand('edit.find'))
  await page.locator('[data-findbar] input').first().fill(words)
  await expect(page.locator('[data-find-count]')).toHaveText(count, { timeout: 10_000 })
  await page.getByRole('button', { name: 'Close find' }).click()
}

test('a scan is recognized from the banner and from Tools, page by page, offline, and keeps its text after Save as', async () => {
  test.setTimeout(240_000)
  const scan = await scanOfTextPdf()
  launched = await launch()
  const { app, page } = launched
  await showPdfPage(page)

  // From the banner.
  const a = await open(page, await writeScan('Scan A.pdf', scan))
  const flag = page.locator('[data-pdf-flag="notext"]')
  await expect(flag).toContainText('3 pages have no text', { timeout: 15_000 })
  await expect(flag.locator('[data-ocr-open]')).toHaveText('Recognize text')
  await flag.locator('[data-ocr-open]').click()
  const dialog = page.locator('.popup[role="dialog"]')
  await expect(dialog.locator('[data-ocr-language]')).toContainText('Language: English')
  await expect(dialog.locator('[data-ocr-language]')).toContainText('on this PC')
  await expect(dialog.locator('[data-ocr-pages]')).toHaveValue('notext')
  await recordChipLabels(page)
  const v0 = (await pdfState(page))!.version
  await dialog.locator('[data-ocr-run]').click()
  await recognized(page, a, v0)
  expect(await chipLabels(page)).toEqual(expect.arrayContaining(['Recognizing text: page 2 of 3', 'Recognizing text: page 3 of 3']))
  expect((await pdfState(page))!.undo).toBe(1)
  expect((await pdfPagesText(page, a))[0]).toContain('The quick brown fox jumps over the lazy dog.')
  await expectFound(page, 'quick brown fox', '1 of 1')

  // Save as, close, open the saved copy again: the words are still there.
  const target = join(tmpDir('press-e2e-ocr-'), 'Scan A (text).pdf')
  await page.evaluate((p) => (globalThis as any).__press.pdf.actions.savePdf(undefined, { as: true, path: p }), target)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs.some((d: any) => d.name === 'Scan A (text).pdf'))
  const saved = (await pdfState(page))!.id
  await page.evaluate((id) => (globalThis as any).__press.pdf.actions.closePdf(id), saved)
  const again = await open(page, target)
  await expect.poll(async () => (await pdfState(page))?.noText, { timeout: 15_000 }).toEqual([])
  await expect(page.locator('[data-pdf-flag="notext"]')).toHaveCount(0)
  expect((await pdfPagesText(page, again))[1]).toContain('Jane Q. Public')

  // From Tools > Convert, on a second copy.
  const b = await open(page, await writeScan('Scan B.pdf', scan))
  await expect(page.locator('[data-pdf-flag="notext"]')).toBeVisible({ timeout: 15_000 })
  await page.locator('[data-tools-tab="tools"]').click()
  await page.locator('[data-tool-id="ocr"]').click()
  await recordChipLabels(page)
  const v1 = (await pdfState(page))!.version
  await page.locator('.popup[role="dialog"] [data-ocr-run]').click()
  await recognized(page, b, v1)
  expect(await chipLabels(page)).toEqual(expect.arrayContaining(['Recognizing text: page 2 of 3', 'Recognizing text: page 3 of 3']))
  await expectFound(page, 'quick brown fox', '1 of 1')

  // The engine, the model and the worker all came from the app: no request left the PC.
  expect(await networkRequests(app)).toEqual([])
})

test('Cancel leaves the scan as it was; a scan its owner locked offers no Recognize text', async () => {
  test.setTimeout(120_000)
  const scan = await scanOfTextPdf()
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const id = await open(page, await writeScan('Scan C.pdf', scan))
  await expect(page.locator('[data-pdf-flag="notext"]')).toBeVisible({ timeout: 15_000 })
  const before = (await pdfState(page))!
  const bytesBefore = await page.evaluate((want) => (globalThis as any).__press.pdf.store.getState().docs.find((d: any) => d.id === want).bytes.length, id)
  await page.evaluate(() => ((globalThis as any).__pressPdfDelayMs = 8000))
  await page.locator('[data-ocr-open]').click()
  await page.locator('.popup[role="dialog"] [data-ocr-run]').click()
  const chip = page.locator('.progress-chip')
  await expect(chip).toHaveAttribute('data-progress', 'Recognizing text', { timeout: 1500 })
  await expect(chip.locator('[data-progress-cancel]')).toBeVisible({ timeout: 4000 })
  await chip.locator('[data-progress-cancel]').click()
  await expect(chip).toHaveCount(0, { timeout: 10_000 })
  await expect(page.locator('[data-notice="info"]').filter({ hasText: 'Recognizing text cancelled. The PDF is as it was.' })).toBeVisible()
  await page.evaluate(() => ((globalThis as any).__pressPdfDelayMs = 0))
  const after = (await pdfState(page))!
  expect({ version: after.version, undo: after.undo, dirty: after.dirty, noText: after.noText }).toEqual({ version: before.version, undo: before.undo, dirty: before.dirty, noText: [1, 2, 3] })
  expect(await page.evaluate((want) => (globalThis as any).__press.pdf.store.getState().docs.find((d: any) => d.id === want).bytes.length, id)).toBe(bytesBefore)

  // Owner limits: it still says the pages have no text, but there is nothing to press, and the tool is off.
  const limited = await ownerLimitedScan(scan)
  const opening = page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), limited)
  await page.locator('.popup input.field').fill('open')
  await page.locator('.popup .btn.primary').click()
  const lid = (await opening) as string
  await page.waitForFunction((want) => (globalThis as any).__press.pdf.bridge.getState().current?.id === want, lid)
  await expect(page.locator('[data-pdf-flag="locked"]')).toContainText('owner limited')
  await expect(page.locator('[data-pdf-flag="notext"]')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('[data-ocr-open]')).toHaveCount(0)
  await page.locator('[data-tools-tab="tools"]').click()
  await expect(page.locator('[data-tool-id="ocr"]')).toBeDisabled()
})
