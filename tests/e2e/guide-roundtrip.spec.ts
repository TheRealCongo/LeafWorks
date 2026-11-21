import { readFileSync } from 'fs'
import { join } from 'path'
import { expect, test } from '@playwright/test'
import { launch, type Launched } from './helpers'
import { GUIDE, TG, copyFixture, docInfo, openDoc } from './docs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

for (const [name, src] of [
  ['the Studio guide', GUIDE],
  ['a CRLF document', join(TG, 'crlf.md')],
  ['a document with a BOM', join(TG, 'bom.md')]
] as const) {
  test(`opening and saving ${name} writes the same bytes`, async () => {
    launched = await launch()
    const { page } = launched
    const path = copyFixture(src)
    const before = readFileSync(path)
    await openDoc(page, path)
    await expect(page.locator('.readout[data-readout="doc"] .val')).toHaveText(path.split(/[\\/]/).pop()!)
    expect((await docInfo(page))?.dirty).toBe(false)
    await page.keyboard.press('Control+s')
    await expect.poll(async () => (await page.evaluate(() => (globalThis as any).__press.store.history())).length).toBeGreaterThan(0)
    expect(readFileSync(path).equals(before)).toBe(true)
  })
}

test('the guide opens in under 2 s, and the Outline and title follow it', async () => {
  launched = await launch()
  const { page, app } = launched
  const path = copyFixture(GUIDE)
  const ms = await page.evaluate(async (p) => {
    const t0 = performance.now()
    await (globalThis as any).__press.open(p)
    await new Promise((r) => (globalThis as any).requestAnimationFrame(() => r(null)))
    return performance.now() - t0
  }, path)
  console.log(`guide opened in ${ms.toFixed(0)} ms`)
  expect(ms).toBeLessThan(2000)
  await expect(page.locator('[data-outline-num="1-22"]')).toBeVisible()
  const title = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle())
  expect(title).toBe('ClipWorks User Guide.md — LeafWorks')
})

test('figures beside the document show in the Draft view', async () => {
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))
  const img = page.locator('.doc-surface figure img').first()
  await img.scrollIntoViewIfNeeded()
  await expect.poll(() => img.evaluate((el: any) => el.complete && el.naturalWidth), { timeout: 10000 }).toBeGreaterThan(0)
  await expect(page.locator('.doc-surface .figure-missing:visible')).toHaveCount(0)
})
