// The Outline (you are here, folding, match counts) and the find bar's "In" scope, in the real app.
import { expect, test, type Page } from '@playwright/test'
import { launch, type Launched } from './helpers'
import { GUIDE, copyFixture, cursorAtEnd, docText, openDoc } from './docs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

const part = (page: Page, text: string) => page.locator('.ol-row.k-part', { hasText: text })

test('the Outline marks the block at the top of the Editor as the writer scrolls', async () => {
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))

  await page.evaluate(() => (globalThis as any).document.querySelector('.doc-surface [data-label="3-2"]').scrollIntoView({ block: 'start' }))
  await expect(page.locator('[data-outline-here]')).toHaveAttribute('data-outline-num', '3-2')
  await expect(page.locator('[data-outline-here]')).toHaveAttribute('aria-current', 'location')
  await expect(page.locator('[data-outline-here]')).toHaveCount(1)

  await page.evaluate(() => (globalThis as any).document.querySelector('.doc-surface [data-label="1-5"]').scrollIntoView({ block: 'start' }))
  await expect(page.locator('[data-outline-here]')).toHaveAttribute('data-outline-num', '1-5')

  await page.evaluate(() => (globalThis as any).document.querySelector('[data-editor-host]').scrollTo(0, 0))
  await expect(page.locator('[data-outline-here]')).toHaveCount(1)
  await expect(page.locator('[data-outline-here]')).toHaveClass(/k-part/)
})

test('keys typed straight after an Outline click land in the block it went to', async () => {
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))

  // No wait between the click and the first key: the caret and the focus must already be in the block.
  await page.locator('[data-outline-num="3-2"]').click()
  await page.keyboard.type('qzx')
  await expect(page.locator('.doc-surface [data-label="3-2"]')).toContainText('qzx')
  expect(await page.locator('.doc-surface').first().innerText()).toContain('qzx')
  expect((await docText(page))!.match(/qzx/g)).toHaveLength(1)

  // The same for a second jump to a block far from the first.
  await page.locator('[data-outline-num="1-5"]').click()
  await page.keyboard.type('wvy')
  await expect(page.locator('.doc-surface [data-label="1-5"]')).toContainText('wvy')
  expect((await docText(page))!.match(/wvy/g)).toHaveLength(1)
})

test('a part folds and unfolds in the Outline', async () => {
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))

  const ch1 = part(page, 'Chapter 1 -')
  await expect(page.locator('[data-outline-num="1-5"]')).toHaveCount(1)
  await expect(ch1).toHaveAttribute('aria-expanded', 'true')
  await ch1.locator('[data-outline-fold]').click()
  await expect(page.locator('[data-outline-num="1-5"]')).toHaveCount(0)
  await expect(ch1).toHaveAttribute('aria-expanded', 'false')
  // Other parts are still open, and the document itself is untouched.
  await expect(page.locator('[data-outline-num="2-1"]')).toHaveCount(1)
  await expect(page.locator('.doc-surface [data-label="1-5"]')).toHaveCount(1)

  // Scrolled to a block in the folded part, the folded part's own row is the marked one.
  await page.evaluate(() => (globalThis as any).document.querySelector('.doc-surface [data-label="1-5"]').scrollIntoView({ block: 'start' }))
  await expect(ch1).toHaveAttribute('data-outline-here', '')

  await ch1.locator('[data-outline-fold]').click()
  await expect(page.locator('[data-outline-num="1-5"]')).toHaveCount(1)
  await expect(ch1).toHaveAttribute('aria-expanded', 'true')
})

test('while Find has a query, each part shows its match count, and the counts add up to the find bar', async () => {
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))
  await expect(page.locator('[data-outline-matches]')).toHaveCount(0)

  await cursorAtEnd(page, '1-5')
  await page.keyboard.press('Control+f')
  await page.locator('[data-find-query]').fill('Setup')
  await expect(page.locator('[data-find-count]')).toContainText(' of ')
  const total = Number((await page.locator('[data-find-count]').innerText()).split(' of ')[1])
  expect(total).toBeGreaterThan(3)

  const read = (): Promise<number[]> => page.locator('[data-outline-matches]').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-outline-matches'))))
  await expect.poll(async () => (await read()).reduce((a, b) => a + b, 0)).toBe(total)
  const counts = await read()
  expect(counts.length).toBeGreaterThan(5)
  // The chapter that tells how to run Setup holds some of them, and a chapter without it shows 0.
  expect(Number(await part(page, 'Chapter 1 -').locator('[data-outline-matches]').getAttribute('data-outline-matches'))).toBeGreaterThan(0)
  expect(counts).toContain(0)

  // No query, no counts.
  await page.locator('[data-find-query]').fill('')
  await expect(page.locator('[data-outline-matches]')).toHaveCount(0)
})

test('the find bar limits the search to one kind of block, and to the selection', async () => {
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))
  await cursorAtEnd(page, '1-5')
  await page.keyboard.press('Control+f')
  const count = async (): Promise<number> => {
    const t = await page.locator('[data-find-count]').innerText()
    return t.includes(' of ') ? Number(t.split(' of ')[1]) : Number(t || 0)
  }
  await page.locator('[data-find-query]').fill('folder')
  await expect.poll(count).toBeGreaterThan(2)
  const all = await count()

  await page.locator('[data-find-scope]').selectOption('table')
  await expect.poll(count).toBeLessThan(all)
  const inTables = await count()
  expect(inTables).toBeGreaterThan(0)
  // Every highlighted match is inside a table.
  expect(await page.locator('.doc-surface .find-hit').evaluateAll((els) => els.filter((e) => !e.closest('[data-tg="table"]')).length)).toBe(0)

  await page.locator('[data-find-scope]').selectOption('para')
  await expect.poll(count).not.toBe(inTables)
  const inParas = await count()
  expect(await page.locator('.doc-surface .find-hit').evaluateAll((els) => els.filter((e) => !e.closest('[data-tg="para"]')).length)).toBe(0)

  await page.locator('[data-find-scope]').selectOption('doc')
  await expect.poll(count).toBeGreaterThan(Math.max(inTables, inParas) - 1)

  // The selection: select the whole of paragraph 1-3's line, then search in it only.
  await page.locator('.doc-surface [data-label="1-3"]').click({ clickCount: 3 })
  await page.locator('[data-find-scope]').selectOption('selection')
  await expect.poll(count).toBeLessThan(all)
  expect(await page.locator('.doc-surface .find-hit').evaluateAll((els) => els.filter((e) => !e.closest('[data-label="1-3"]')).length)).toBe(0)
})
