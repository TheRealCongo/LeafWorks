import { readFileSync } from 'fs'
import { expect, test } from '@playwright/test'
import { launch, type Launched } from './helpers'
import { GUIDE, copyFixture, cursorAtEnd, docInfo, docText, openDoc } from './docs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

const historyCount = (page: import('@playwright/test').Page): Promise<number> =>
  page.evaluate(async () => (await (globalThis as any).__press.store.history()).length)

test('save twice, restore the first snapshot from History, then undo', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  const first = readFileSync(path, 'utf8')
  await openDoc(page, path)

  await page.keyboard.press('Control+s')
  await expect.poll(() => historyCount(page)).toBe(1)
  await cursorAtEnd(page, '1-1')
  await page.keyboard.type(' Second version.')
  await page.keyboard.press('Control+s')
  await expect.poll(() => historyCount(page)).toBe(2)
  const second = readFileSync(path, 'utf8')
  expect(second).toContain(' Second version.')

  await page.locator('[data-history]').click()
  await expect(page.locator('[data-history-entry]')).toHaveCount(2)
  // Newest first: the second entry is the first save.
  await page.locator('[data-history-entry]').nth(1).click()
  await expect(page.locator('.history-preview')).toContainText('Bifrost Studio')
  await page.locator('[data-history-restore]').click()
  await expect(page.locator('.history')).toHaveCount(0)

  await expect.poll(() => docText(page)).toBe(first)
  // Restore doesn't save.
  expect(readFileSync(path, 'utf8')).toBe(second)
  expect((await docInfo(page))?.dirty).toBe(true)

  await page.evaluate(() => (globalThis as any).document.querySelector('.doc-surface').focus())
  await page.keyboard.press('Control+z')
  await expect.poll(() => docText(page)).toBe(second)
  expect((await docInfo(page))?.dirty).toBe(false)
})
