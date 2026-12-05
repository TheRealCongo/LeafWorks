// The Outline pane for a Word document (pages/write/WordOutline.tsx): its headings, a jump to one in Print Layout and
// in the continuous view, "you are here" while scrolling, folding and the keys, and a refresh after an edit.
import { copyFileSync } from 'fs'
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { ROOT } from './docs'
import { launch, tmpDir, type Launched } from './helpers'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

const hook = <T>(page: Page, fn: string, arg?: unknown): Promise<T> => page.evaluate(([f, a]) => (globalThis as any).__press.word[f as string](a), [fn, arg] as const)

/** The text of the paragraph holding the caret, and how far below the top of the page view that paragraph is. */
const caret = (page: Page): Promise<{ text: string; below: number } | null> =>
  page.evaluate(() => {
    const g = globalThis as any
    const node = g.getSelection().anchorNode
    const p = (node?.nodeType === 1 ? node : node?.parentElement)?.closest('.lw-wp')
    if (!p) return null
    return { text: p.textContent, below: p.getBoundingClientRect().top - g.document.querySelector('.lw-word-scroll').getBoundingClientRect().top }
  })

/** Scrolls the page view so the paragraph with these words is at its top (`edge` px below it). */
const scrollTo = (page: Page, words: string, edge = 4): Promise<void> =>
  page.evaluate(([w, e]) => {
    const g = globalThis as any
    const host = g.document.querySelector('.lw-word-scroll')
    const p = [...g.document.querySelectorAll('.lw-word-page .lw-wp')].find((x: any) => x.textContent === w)
    host.scrollTop += p.getBoundingClientRect().top - host.getBoundingClientRect().top - (e as number)
  }, [words, edge] as const)

test('the Outline lists a Word document\'s headings, jumps to them, follows scrolling, folds and refreshes', async () => {
  launched = await launch()
  const { page } = launched
  const path = join(tmpDir('press-e2e-woutline-'), 'Toc.docx')
  copyFileSync(join(ROOT, 'tests/fixtures/word/toc-word.docx'), path)
  await page.evaluate((p) => (globalThis as any).__press.open(p), path)
  await page.locator('[data-word-bar]').waitFor()

  // Long enough to scroll: each body paragraph thirty times over.
  const json = await hook<any>(page, 'json')
  json.content = json.content.flatMap((n: any) => (/body text\.$/.test(n.content?.[0]?.text ?? '') ? Array.from({ length: 30 }, () => n) : [n]))
  expect(await hook<boolean>(page, 'load', json)).toBe(true)

  // One row per heading, indented by level; the table of contents' entries and the empty heading are not rows.
  const rows = page.locator('[data-word-outline] [role="treeitem"]')
  await expect(rows).toHaveText(['Introduction', 'Background', 'Method'])
  expect(await rows.evaluateAll((els) => els.map((e) => e.getAttribute('aria-level')))).toEqual(['1', '2', '1'])
  const pad = await rows.evaluateAll((els) => els.map((e) => parseFloat((globalThis as any).getComputedStyle(e).paddingLeft)))
  expect(pad[1]).toBeGreaterThan(pad[0])

  // A click puts the caret on the heading and scrolls it to the top (Print Layout, the default).
  await expect(page.locator('.lw-word-scroll')).toHaveAttribute('data-layout', 'print')
  await rows.filter({ hasText: 'Method' }).click()
  await expect.poll(() => caret(page)).toMatchObject({ text: 'Method' })
  const at = (await caret(page))!
  expect(at.below).toBeGreaterThanOrEqual(0)
  expect(at.below).toBeLessThan(60)
  await expect(page.locator('[data-outline-here]')).toHaveText('Method')

  // "You are here" follows scrolling: the last heading at the top of the page view.
  await scrollTo(page, 'Background')
  await expect(page.locator('[data-outline-here]')).toHaveText('Background')
  await expect(page.locator('[data-outline-here]')).toHaveAttribute('aria-current', 'location')
  // The Introduction heading just above the top: its body text fills the view.
  await scrollTo(page, 'Introduction', -100)
  await expect(page.locator('[data-outline-here]')).toHaveText('Introduction')
  await page.evaluate(() => ((globalThis as any).document.querySelector('.lw-word-scroll').scrollTop = 0))
  // Above the first heading (the contents), no row is marked.
  await expect(page.locator('[data-outline-here]')).toHaveCount(0)

  // Folding: Introduction holds Background. The arrow keys move between rows, fold and unfold; Enter jumps.
  await page.locator('[data-word-outline] [aria-label="Fold Introduction"]').click()
  await expect(rows).toHaveText(['Introduction', 'Method'])
  await expect(rows.first()).toHaveAttribute('aria-expanded', 'false')
  await rows.first().focus()
  await page.keyboard.press('ArrowRight')
  await expect(rows).toHaveText(['Introduction', 'Background', 'Method'])
  await page.keyboard.press('ArrowLeft')
  await expect(rows).toHaveText(['Introduction', 'Method'])
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowDown')
  await expect(rows.nth(1)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => caret(page)).toMatchObject({ text: 'Background' })
  await expect(page.locator('[data-outline-here]')).toHaveText('Background')

  // The continuous view: a jump lands on the heading as well.
  await page.evaluate(() => (globalThis as any).__press.runCommand('word.continuousView'))
  await expect(page.locator('.lw-word-scroll')).toHaveAttribute('data-layout', 'continuous')
  await rows.filter({ hasText: 'Introduction' }).click()
  await expect.poll(() => caret(page)).toMatchObject({ text: 'Introduction' })
  const top = (await caret(page))!
  expect(top.below).toBeGreaterThanOrEqual(0)
  expect(top.below).toBeLessThan(60)
  await rows.filter({ hasText: 'Method' }).focus()
  await page.keyboard.press('Space')
  await expect.poll(() => caret(page)).toMatchObject({ text: 'Method' })

  // An edit refreshes the list: the heading's new words show in its row.
  await page.keyboard.press('End')
  await page.keyboard.type(' and timings')
  await expect(rows).toHaveText(['Introduction', 'Background', 'Method and timings'])
})
