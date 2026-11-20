import { readFileSync } from 'fs'
import { expect, test } from '@playwright/test'
import { insertMarkdown } from '../../src/shared/ops/docOps'
import { parseTg } from '../../src/shared/tg/parse'
import { serializeTg } from '../../src/shared/tg/serialize'
import { launch, type Launched } from './helpers'
import { GUIDE, copyFixture, cursorAtEnd, docInfo, docText, openDoc } from './docs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

test('a paragraph typed after 1-22 saves the same file as insertMarkdown', async () => {
  launched = await launch()
  const { page, app } = launched
  const path = copyFixture(GUIDE)
  const src = readFileSync(path, 'utf8')
  const expected = serializeTg(insertMarkdown(parseTg(src, path), { label: '1-22' }, 'after', '0-0. **New.** Text.').doc)

  await openDoc(page, path)
  await cursorAtEnd(page, '1-22')
  await page.keyboard.press('Control+Enter')
  await page.keyboard.type('**New.** Text.')
  await expect.poll(async () => (await docInfo(page))?.dirty).toBe(true)
  // The title shows the unsaved mark.
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle())).toContain('●')
  // The new paragraph took 1-23 and the old 1-23 moved on; the Outline shows it.
  await expect(page.locator('[data-outline-num="1-23"] .txt')).toHaveText('New')

  expect(await docText(page)).toBe(expected)
  await page.keyboard.press('Control+s')
  await expect.poll(async () => (await docInfo(page))?.dirty).toBe(false)
  expect(readFileSync(path, 'utf8')).toBe(expected)
})

test('typing in the middle of the guide stays under 16 ms per transaction', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  await openDoc(page, path)
  await cursorAtEnd(page, '2-5')
  // Warm up, then measure.
  await page.keyboard.type(' warm')
  await page.evaluate(() => (globalThis as any).__press.store.clearTimings())
  await page.keyboard.type(' the quick brown fox jumps over the lazy dog', { delay: 15 })
  const t: number[] = await page.evaluate(() => (globalThis as any).__press.store.timings())
  const max = Math.max(...t)
  const sorted = [...t].sort((a, b) => a - b)
  console.log(`typing: ${t.length} transactions, max ${max.toFixed(2)} ms, median ${sorted[Math.floor(sorted.length / 2)].toFixed(2)} ms`)
  expect(t.length).toBeGreaterThanOrEqual(40)
  expect(max).toBeLessThan(16)
})

test('Ctrl+Z undoes a typed paragraph with its renumbering in one step', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  const src = readFileSync(path, 'utf8')
  await openDoc(page, path)
  await cursorAtEnd(page, '1-22')
  await page.keyboard.press('Control+Enter')
  await expect.poll(() => docText(page)).not.toBe(src)
  await page.keyboard.press('Control+z')
  await expect.poll(() => docText(page)).toBe(src)
  expect((await docInfo(page))?.dirty).toBe(false)
})
