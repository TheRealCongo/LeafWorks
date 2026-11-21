// The big-document checks for ("Fast with a big document"): a guide five times the size
// of the user guide fixture opens in under 5 s, accepts typing, and the time from a key press to the paint after it
// has a 95th percentile under 33 ms over 200 typed characters (Event Timing API), on it and on the guide itself.
// The big document is made here from the guide's own chapters with the numbers shifted so that every label is unique;
// it is written to a temporary folder and not committed.
import { readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { GUIDE, copyFixture, cursorAtEnd, docInfo, docText, openDoc } from './docs'
import { launch, type Launched } from './helpers'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

/** The chapters are repeated until the document is at least this many times the guide. */
const TIMES = 5

// The suite's usual launch draws with SwiftShader (software OpenGL) in a window off the desktop. Every key press then
// takes 48 to 64 ms to reach the screen, even in a document of three paragraphs, so Event Timing would measure the GPU
// emulation and not Press. These runs use Chromium's plain software compositor instead (what a PC without a graphics
// card uses): the same off-screen window, with the frame drawn in a few milliseconds.
const PLAIN_COMPOSITOR = ['--disable-gpu']

/**
 * The guide with its chapters and appendices repeated until it is `times` times as long. Copy k has its chapter numbers
 * raised by 10k and its appendix letters by 2k, so every label is unique. The last copy is cut after the chapter that
 * takes the text over the mark. `lastLabel` is a paragraph in the first chapter of that last copy.
 */
function makeBigGuide(source: string, times: number): { text: string; copies: number; lastLabel: string } {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const first = lines.findIndex((l) => l.startsWith('# Chapter 1 '))
  const head = lines.slice(0, first).join('\n')
  const chunks = lines
    .slice(first)
    .join('\n')
    .split(/\n(?=# )/)
  const letter = (c: string, k: number): string => String.fromCharCode(c.charCodeAt(0) + 2 * k)
  const shifted = (chunk: string, k: number): string =>
    k === 0
      ? chunk
      : chunk
          // Headings, paragraph labels, captions and references: "Chapter 3", "3-12.", "Table 3-1", "paragraphs 3-12 and 3-13".
          .replace(/(^# Chapter |^|\bTables? |\bFigures? |\bparagraphs? |\bparagraphs? [\d-]+ and |\band |, )(\d{1,2})-(\d{1,3})\b/gm, (_m, pre: string, n: string, m: string) => `${pre}${Number(n) + 10 * k}-${m}`)
          .replace(/^# Chapter (\d+) /gm, (_m, n: string) => `# Chapter ${Number(n) + 10 * k} `)
          .replace(/^# Appendix ([AB]) /gm, (_m, a: string) => `# Appendix ${letter(a, k)} `)
          .replace(/(^|\bTables? |\bFigures? |\bparagraphs? )([AB])-(\d+)/gm, (_m, pre: string, a: string, n: string) => `${pre}${letter(a, k)}-${n}`)
  const parts = [head]
  let length = head.length
  let k = 0
  for (; length < times * source.length; k++) {
    for (const chunk of chunks) {
      const text = shifted(chunk, k)
      parts.push(text)
      length += text.length + 1
      if (length >= times * source.length) break
    }
  }
  return { text: parts.join('\n') + '\n', copies: k, lastLabel: `${10 * (k - 1) + 1}-12` }
}

interface Typed {
  p95: number
  worst: number
  /** How many of the 200 key presses took 16 ms or more (the observer reports nothing for the faster ones). */
  slow: number
}

/** Types 200 characters at the caret, a person's pace, and reads the key-to-paint times of those key presses. */
async function typeAndMeasure(page: Page, label: string): Promise<Typed> {
  await cursorAtEnd(page, label)
  // Warm-up: the first presses after the window has sat idle include one-off work.
  await page.keyboard.type('abcdefghij', { delay: 40 })
  await page.evaluate(() => {
    const g = globalThis as any
    g.__keys = []
    g.__observer?.disconnect()
    g.__observer = new g.PerformanceObserver((list: any) => {
      for (const e of list.getEntries()) if (e.name === 'keydown') g.__keys.push(e.duration)
    })
    g.__observer.observe({ type: 'event', durationThreshold: 16, buffered: false })
    g.__sent = 0
    g.addEventListener('keydown', () => g.__sent++, true)
  })
  const text = 'The quick brown fox jumps over the lazy dog. '.repeat(5).slice(0, 200)
  await page.keyboard.type(text, { delay: 40 })
  // Let the last paint report.
  await page.waitForTimeout(300)
  const { keys, sent } = await page.evaluate(() => ({ keys: (globalThis as any).__keys as number[], sent: (globalThis as any).__sent as number }))
  expect(sent, 'key presses seen by the page').toBe(200)
  // The observer reports only presses of 16 ms or more; the other presses count as 0.
  const slow = Math.min(keys.length, 200)
  const all = [...keys.slice(0, slow), ...new Array(200 - slow).fill(0)].sort((a, b) => a - b)
  const p95 = all[Math.ceil(0.95 * all.length) - 1]
  return { p95, worst: all[all.length - 1], slow }
}

test('a guide five times the size opens in under 5 s, accepts typing, and keeps key-to-paint under 33 ms (p95)', async () => {
  test.setTimeout(240_000)
  const source = readFileSync(GUIDE, 'utf8')
  const { text: bigText, copies, lastLabel } = makeBigGuide(source, TIMES)
  expect(bigText.length / source.length, 'the big document is at least five times the guide').toBeGreaterThanOrEqual(TIMES)
  const path = copyFixture(GUIDE).replace(/ClipWorks User Guide\.md$/, 'Big Guide.md')
  writeFileSync(path, bigText)
  expect(dirname(path)).toContain('press-e2e-doc-')

  launched = await launch(undefined, { args: PLAIN_COMPOSITOR })
  const { page } = launched

  // Open: from the call to the document drawn and painted, last block included.
  const wall = Date.now()
  const inPage: number = await page.evaluate(async (p) => {
    const g = globalThis as any
    const t0 = g.performance.now()
    await g.__press.open(p)
    for (;;) {
      const el = g.document.querySelector('.doc-surface')
      if (el && el.textContent.includes('Appendix')) break
      await new Promise((r) => g.requestAnimationFrame(r))
    }
    await new Promise((r) => g.requestAnimationFrame(() => g.requestAnimationFrame(r)))
    return g.performance.now() - t0
  }, path)
  const opened = Date.now() - wall
  const blocks = await page.locator('.doc-surface [data-tg], .doc-surface p').count()
  console.log(`big document: ${(bigText.length / 1024).toFixed(0)} KB (${(bigText.length / source.length).toFixed(1)}x the guide, ${copies} copies of the chapters, the last one cut short), ${blocks} blocks; opened in ${inPage.toFixed(0)} ms in the page, ${opened} ms with the test's calls`)
  expect(inPage, 'opens in under 5 s').toBeLessThan(5000)
  expect(opened).toBeLessThan(5000)
  expect((await docText(page))!.length).toBeGreaterThanOrEqual(source.length * TIMES)

  // Every label of the repeated chapters exists, so jumping to the last copy works.
  const last = await page.evaluate((l) => (globalThis as any).__press.store.cursorAtEnd(l), lastLabel)
  expect(last, `${lastLabel}, in the last copy of chapter 1, exists`).toBe(true)

  // Typing in the middle of the big document.
  const before = (await docText(page))!
  const big = await typeAndMeasure(page, '25-12')
  const after = (await docText(page))!
  expect(after.length - before.length, 'the typed text is in the document').toBe(210)
  expect(after).toContain('The quick brown fox jumps over the lazy dog.')
  expect((await docInfo(page))?.dirty).toBe(true)
  console.log(`big document: key to paint over 200 characters: p95 ${big.p95} ms, worst ${big.worst} ms, ${big.slow} of 200 presses took 16 ms or more`)
  expect(big.p95, 'key-to-paint p95 on the big document').toBeLessThan(33)
})

test('a jump to the far end of the big document lands on the place and keeps it in view', async () => {
  test.setTimeout(120_000)
  const source = readFileSync(GUIDE, 'utf8')
  const { text: bigText, lastLabel } = makeBigGuide(source, TIMES)
  const path = copyFixture(GUIDE).replace(/ClipWorks User Guide\.md$/, 'Big Guide.md')
  writeFileSync(path, bigText)
  launched = await launch(undefined, { args: PLAIN_COMPOSITOR })
  const { page } = launched
  await openDoc(page, path)
  await page.locator('[data-page-tab="write"]').click()
  const inView = (): Promise<{ text: string; top: number; bottom: number; viewTop: number; viewBottom: number }> =>
    page.evaluate(() => {
      const g = globalThis as any
      const n = g.getSelection()?.anchorNode
      const el = (n?.nodeType === 3 ? n.parentElement : n)?.closest('.doc-surface > *')
      const r = el.getBoundingClientRect()
      const v = g.document.querySelector('.doc-scroll').getBoundingClientRect()
      return { text: (el.textContent as string).slice(0, 40), top: r.top, bottom: r.bottom, viewTop: v.top, viewBottom: v.bottom }
    })
  for (const label of [lastLabel, '25-12', '3-5', lastLabel]) {
    await page.keyboard.press('Control+K')
    await page.keyboard.type(label)
    await page.keyboard.press('Enter')
    await expect(page.locator('.palette')).toHaveCount(0)
    // Layout may still shift while blocks are drawn: look again after it settles.
    await page.waitForTimeout(400)
    const at = await inView()
    expect(at.text.length, `${label}: the caret is in a block`).toBeGreaterThan(0)
    expect(at.bottom, `${label}: below the top of the view`).toBeGreaterThan(at.viewTop)
    expect(at.top, `${label}: above the bottom of the view`).toBeLessThan(at.viewBottom)
  }
})

test('on the guide itself key-to-paint is under 33 ms (p95) over 200 typed characters', async () => {
  test.setTimeout(120_000)
  launched = await launch(undefined, { args: PLAIN_COMPOSITOR })
  const { page } = launched
  const path = copyFixture(GUIDE)
  const wall = Date.now()
  const inPage: number = await page.evaluate(async (p) => {
    const g = globalThis as any
    const t0 = g.performance.now()
    await g.__press.open(p)
    for (;;) {
      const el = g.document.querySelector('.doc-surface')
      if (el && el.textContent.includes('Appendix')) break
      await new Promise((r) => g.requestAnimationFrame(r))
    }
    await new Promise((r) => g.requestAnimationFrame(() => g.requestAnimationFrame(r)))
    return g.performance.now() - t0
  }, path)
  console.log(`guide: opened in ${inPage.toFixed(0)} ms in the page, ${Date.now() - wall} ms with the test's calls`)
  expect(inPage).toBeLessThan(5000)
  const before = (await docText(page))!
  const guide = await typeAndMeasure(page, '5-12')
  expect(((await docText(page))!).length - before.length).toBe(210)
  console.log(`guide: key to paint over 200 characters: p95 ${guide.p95} ms, worst ${guide.worst} ms, ${guide.slow} of 200 presses took 16 ms or more`)
  expect(guide.p95, 'key-to-paint p95 on the guide').toBeLessThan(33)
})
