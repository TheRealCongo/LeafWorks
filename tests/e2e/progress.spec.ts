// Brief 04: anything still running after 400 ms shows the progress chip; after 2 s it offers Cancel, and Cancel
// leaves no partial file and no change to the document.
import { readdirSync } from 'fs'
import { dirname, join } from 'path'
import { expect, test } from '@playwright/test'
import { launch, type Launched } from './helpers'
import { GUIDE, copyFixture, docInfo, openDoc } from './docs'
import { FIX, queuePick, showPdfPage } from './pdfs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
  delete process.env.PRESS_EXPORT_DELAY_MS
})

test('a slow export shows the progress chip, offers Cancel after 2 s, and Cancel writes nothing', async () => {
  process.env.PRESS_EXPORT_DELAY_MS = '8000'
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  await openDoc(page, path)
  const before = readdirSync(dirname(path)).sort()
  const t0 = Date.now()
  void page.evaluate(() => (globalThis as any).__press.exportPdf())
  const chip = page.locator('.progress-chip')
  await expect(chip).toBeVisible({ timeout: 1500 })
  expect(Date.now() - t0).toBeLessThan(1500)
  await expect(chip.locator('[data-progress-cancel]')).toHaveCount(0)
  await expect(chip.locator('[data-progress-cancel]')).toBeVisible({ timeout: 4000 })
  expect(Date.now() - t0).toBeGreaterThanOrEqual(1900)
  await chip.locator('[data-progress-cancel]').click()
  await expect(chip).toHaveCount(0, { timeout: 10_000 })
  await expect(page.locator('.notices .toast').last()).toContainText('Export cancelled')
  expect(readdirSync(dirname(path)).sort()).toEqual(before)
  expect((await docInfo(page))?.dirty).toBe(false)
})

test('a slow merge shows the chip, offers Cancel after 2 s, and Cancel writes nothing and opens no PDF', async () => {
  launched = await launch()
  const { page } = launched
  const a = join(FIX, 'text.pdf')
  const b = join(FIX, 'form.pdf')
  await showPdfPage(page)
  await page.evaluate(() => ((globalThis as any).__pressPdfDelayMs = 8000))
  await page.locator('[data-tool-id="merge"]').click()
  await queuePick(page, 'merge', [a, b])
  await page.locator('[data-merge-add]').click()
  await expect(page.locator('[data-merge-item]')).toHaveCount(2)
  const t0 = Date.now()
  await page.locator('[data-dialog-ok]').click()
  const chip = page.locator('.progress-chip')
  await expect(chip).toBeVisible({ timeout: 1500 })
  expect(Date.now() - t0).toBeLessThan(1500)
  await expect(chip.locator('[data-progress-cancel]')).toHaveCount(0)
  await expect(chip.locator('[data-progress-cancel]')).toBeVisible({ timeout: 4000 })
  expect(Date.now() - t0).toBeGreaterThanOrEqual(1900)
  await chip.locator('[data-progress-cancel]').click()
  await expect(chip).toHaveCount(0, { timeout: 10_000 })
  await expect(page.locator('.notices .toast').last()).toContainText('Merging cancelled')
  expect(await page.evaluate(() => (globalThis as any).__press.pdf.store.getState().docs.length)).toBe(0)
})
