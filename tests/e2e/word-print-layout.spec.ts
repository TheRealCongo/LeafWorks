// Print Layout for Word documents (word/printLayout.ts): the default view, one sheet per page with the Pages readout
// counting the same pages, sheets the size Page setup gives, each page's text starting at its sheet's top margin
// (after a page break too), the toggle to the continuous view kept in settings across a restart, and Export PDF
// printing the text with none of the layout's own markup. Then each sheet's faint header and footer with its page
// numbers, a table split by rows, a selection across two sheets, the pending state while text runs past the last
// sheet, the budgets for a document of more than 60 pages, and the hidden layout window going when LeafWorks closes.
import { copyFileSync, readFileSync } from 'fs'
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { ROOT } from './docs'
import { closeLikeUser, launch, settingsSaved, tmpDir, type Launched } from './helpers'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

interface Story {
  text: string
  opacity: number
}

interface Layout {
  layout: string | null
  pages: number | null
  pending: boolean
  margin: { top: number; bottom: number }
  sheets: { top: number; height: number; width: number; header: Story | null; footer: Story | null }[]
  wordsTop: number | null
}

const layoutOf = (page: Page, words?: string): Promise<Layout> => page.evaluate((w) => (globalThis as any).__press.word.layout(w), words)
const pagesReadout = (page: Page) => page.locator('.readout[data-readout="pages"] .val')
const hook = (page: Page, fn: string, arg?: unknown) => page.evaluate(([f, a]) => (globalThis as any).__press.word[f as string](a), [fn, arg] as const)

async function newWord(page: Page): Promise<void> {
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.newWord'))
  await page.locator('[data-word-bar]').waitFor()
}

const para = (text: string) => ({ type: 'wParagraph', content: [{ type: 'text', text }] })
const lines = (n: number, from = 1) => Array.from({ length: n }, (_, i) => para(`Line ${from + i} of the long document.`))

/** Waits until the last layout has drawn one sheet per page and nothing is pending. */
async function settled(page: Page, timeout = 30_000): Promise<Layout> {
  await expect
    .poll(async () => {
      const l = await layoutOf(page)
      return !!l.pages && l.sheets.length === l.pages && !l.pending
    }, { timeout })
    .toBe(true)
  return layoutOf(page)
}

/** Each page's text, read with pdf.js as a reader would. */
async function pagesText(path: string): Promise<string[]> {
  const lib = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const fonts = join(ROOT, 'node_modules/pdfjs-dist/standard_fonts') + '/'
  const task = lib.getDocument({ data: new Uint8Array(readFileSync(path)), verbosity: 0, standardFontDataUrl: fonts })
  const doc = await task.promise
  const out: string[] = []
  for (let n = 1; n <= doc.numPages; n++) {
    const t = await (await doc.getPage(n)).getTextContent()
    out.push(t.items.map((i: any) => i.str).join(' ').replace(/\s+/g, ' ').trim())
  }
  await task.destroy()
  return out
}

test('a new Word document opens in Print Layout: one sheet per page, each page starting at its top margin', async () => {
  launched = await launch()
  const { page } = launched
  await newWord(page)
  await expect(page.locator('.lw-word-scroll')).toHaveAttribute('data-layout', 'print')
  await expect(page.locator('[data-word-view="print"] [data-command="word.printLayout"]')).toHaveAttribute('aria-pressed', 'true')
  await page.locator('.lw-word-page').click()
  for (let i = 1; i <= 110; i++) {
    await page.keyboard.insertText(`Line ${i} of the long document.`)
    await page.keyboard.press('Enter')
  }
  await expect(pagesReadout(page)).toHaveText(/^\d+$/, { timeout: 20_000 })
  await expect.poll(async () => Number(await pagesReadout(page).textContent()), { timeout: 20_000 }).toBeGreaterThanOrEqual(3)
  const count = Number(await pagesReadout(page).textContent())
  // As many sheets as the Pages readout counts, each Letter-sized, a gap apart.
  await expect.poll(async () => (await layoutOf(page)).sheets.length, { timeout: 20_000 }).toBe(count)
  const l = await layoutOf(page)
  expect(l.layout).toBe('print')
  for (const [k, s] of l.sheets.entries()) {
    expect(Math.round(s.width)).toBe(816)
    expect(Math.round(s.height)).toBe(1056)
    expect(s.top).toBeCloseTo(k * (1056 + 20), 0)
  }
  // The paragraph that starts each page sits at its sheet's top margin, and the page before it ends on its own sheet.
  const starts = await page.evaluate(() => {
    const g = globalThis as any
    const box = g.document.querySelector('.lw-wsheets').getBoundingClientRect()
    return Array.from(g.document.querySelectorAll('.lw-word-page [data-sheet]')).map((el: any) => ({
      page: Number(el.dataset.sheet),
      top: el.getBoundingClientRect().top - box.top,
      prevBottom: el.previousElementSibling ? el.previousElementSibling.getBoundingClientRect().bottom - box.top : null
    }))
  })
  expect(starts.map((s) => s.page)).toEqual(Array.from({ length: count - 1 }, (_, i) => i + 2))
  for (const s of starts) {
    const sheet = l.sheets[s.page - 1]
    expect(Math.abs(s.top - (sheet.top + l.margin.top)), `page ${s.page} starts at its top margin`).toBeLessThanOrEqual(1)
    expect(s.prevBottom!).toBeLessThanOrEqual(l.sheets[s.page - 2].top + l.sheets[s.page - 2].height)
  }
})

test('text after Ctrl+Enter starts at the next sheet top margin, and Export PDF prints the text with no layout markup', async () => {
  launched = await launch()
  const { page } = launched
  await newWord(page)
  await page.locator('.lw-word-page').click()
  await page.keyboard.insertText('Before the break.')
  await page.keyboard.press('Control+Enter')
  await page.keyboard.insertText('After the break.')
  await expect(pagesReadout(page)).toHaveText('2', { timeout: 20_000 })
  await expect.poll(async () => (await layoutOf(page)).sheets.length, { timeout: 20_000 }).toBe(2)
  await expect
    .poll(async () => {
      const l = await layoutOf(page, 'After the break.')
      return Math.abs(l.wordsTop! - (l.sheets[1].top + l.margin.top))
    }, { timeout: 20_000 })
    .toBeLessThanOrEqual(3)
  const before = await layoutOf(page, 'Before the break.')
  expect(Math.abs(before.wordsTop! - before.margin.top)).toBeLessThanOrEqual(3)
  // The "Page break" block takes no room: the sheet edge shows the break.
  expect(await page.locator('.lw-word-page .lw-wbreak').evaluate((el) => Math.round((el as any).getBoundingClientRect().height))).toBe(0)

  const out = join(tmpDir('press-e2e-wprint-'), 'Break.pdf')
  await page.evaluate((p) => (globalThis as any).__press.word.exportTo(p), out)
  expect(await pagesText(out)).toEqual(['Before the break.', 'After the break.'])
  // The text in the editor is only what was typed: the sheets' spacers hold none.
  expect(await page.evaluate(() => (globalThis as any).__press.word.text())).toMatch(/^Before the break\.\s?After the break\.$/)
})

test('the sheets follow Page setup: A4 landscape is 1123 pixels wide', async () => {
  launched = await launch()
  const { page } = launched
  await newWord(page)
  await expect.poll(async () => (await layoutOf(page)).sheets.length).toBe(1)
  await page.locator('[data-word-bar] [data-command="word.pageSetup"]').click()
  const dialog = page.locator('.lw-form-dialog')
  await dialog.locator('[data-page="paper"]').selectOption('a4')
  await dialog.locator('[data-page="orientation"]').selectOption('landscape')
  await dialog.locator('[data-dialog-ok]').click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(async () => (await layoutOf(page)).sheets.map((s) => [Math.round(s.width), Math.round(s.height)])).toEqual([[1123, 794]])
  expect(Math.round(await page.locator('.lw-word-page').evaluate((el) => (el as any).getBoundingClientRect().width))).toBe(1123)
})

test('at the smallest window and twice the display scale, the view toggle fits beside the other bar controls', async () => {
  launched = await launch(undefined, { args: ['--force-device-scale-factor=2'] })
  const { page, app } = launched
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1100, 700))
  await expect.poll(async () => (await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize()))[0]).toBeLessThanOrEqual(1101)
  await newWord(page)
  await expect(page.locator('[data-word-view]')).toBeVisible()
  const problems = await page.evaluate(() => {
    const g = globalThis as any
    const out: string[] = []
    const items = [...g.document.querySelectorAll('.topbar button, .topbar .readout, .toolbar button, .statusbar button, .statusbar .ver')].filter((e: any) => e.getClientRects().length && !e.closest('[hidden]')) as any[]
    const name = (e: any): string => e.dataset.command ?? `${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]}`
    for (const e of items) {
      const r = e.getBoundingClientRect()
      if (r.left < -0.5 || r.right > g.innerWidth + 0.5) out.push(`${name(e)} runs off the window`)
    }
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        if (items[i].contains(items[j]) || items[j].contains(items[i])) continue
        const ra = items[i].getBoundingClientRect()
        const rb = items[j].getBoundingClientRect()
        if (Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left) > 1 && Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top) > 1) out.push(`${name(items[i])} overlaps ${name(items[j])}`)
      }
    }
    return out
  })
  expect(problems).toEqual([])
})

test('the toggle switches to the continuous view and back, and the choice is kept after a restart', async () => {
  const userData = tmpDir('press-e2e-wlayout-')
  launched = await launch(userData)
  let page = launched.page
  await newWord(page)
  const host = () => page.locator('.lw-word-scroll')
  await expect(host()).toHaveAttribute('data-layout', 'print')
  await page.locator('[data-command="word.continuousView"]').click()
  await expect(host()).toHaveAttribute('data-layout', 'continuous')
  await expect(page.locator('[data-command="word.continuousView"]')).toHaveAttribute('aria-pressed', 'true')
  // One continuous page: no sheets, and the page itself is white again.
  expect((await layoutOf(page)).sheets).toHaveLength(0)
  expect(await page.locator('.lw-word-page').evaluate((el) => (globalThis as any).getComputedStyle(el).backgroundColor)).toBe('rgb(255, 255, 255)')
  await settingsSaved(page)
  expect(JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).view).toEqual({ zoom: 100, wordLayout: 'continuous' })

  await closeLikeUser(launched.app)
  launched = await launch(userData)
  page = launched.page
  await newWord(page)
  await expect(host()).toHaveAttribute('data-layout', 'continuous')
  // Ctrl K's command switches back.
  await page.evaluate(() => (globalThis as any).__press.runCommand('word.printLayout'))
  await expect(host()).toHaveAttribute('data-layout', 'print')
  await expect.poll(async () => (await layoutOf(page)).sheets.length).toBe(1)
  await settingsSaved(page)
  expect(JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).view).toEqual({ zoom: 100 })
})

test('each sheet shows its header and footer faint, with the page numbers worked out', async () => {
  launched = await launch()
  const { page } = launched
  const path = join(tmpDir('press-e2e-wsheet-hf-'), 'Headers.docx')
  copyFileSync(join(ROOT, 'tests/fixtures/word/header-footer-word.docx'), path)
  await page.evaluate((p) => (globalThis as any).__press.open(p), path)
  await page.locator('[data-word-bar]').waitFor()
  const l = await settled(page)
  expect(l.sheets).toHaveLength(2)
  // A different first page: its own header, and its footer is empty.
  expect(l.sheets[0].header).toMatchObject({ text: 'First page header', opacity: 0.5 })
  expect(l.sheets[0].footer?.text ?? '').toBe('')
  expect(l.sheets[1].header?.text).toBe('Default header')
  expect(l.sheets[1].footer).toMatchObject({ text: expect.stringMatching(/Page 2 of 2/), opacity: 0.5 })
  // Read-only: nothing on the sheets takes a click or the caret, and the text in the editor is only the body.
  const select = await page.locator('.lw-wsheet-story').evaluateAll((els) => els.map((e) => (globalThis as any).getComputedStyle(e).userSelect))
  expect(select.length).toBeGreaterThanOrEqual(3)
  expect(new Set(select)).toEqual(new Set(['none']))
  expect(await hook(page, 'text')).not.toContain('header')
})

test('a table split across sheets starts its next row at the next sheet top margin, its lines kept off the gap', async () => {
  launched = await launch()
  const { page } = launched
  await newWord(page)
  const rows = Array.from({ length: 60 }, (_, i) => ({ type: 'wRow', attrs: { lead: [] }, content: [`Row ${i + 1}`, `Value ${i + 1}`].map((t) => ({ type: 'wCell', content: [para(t)] })) }))
  await hook(page, 'load', { type: 'doc', content: [...lines(30), { type: 'wTable', attrs: { lead: [], borders: true }, content: rows }, para('After the table.')] })
  const l = await settled(page)
  expect(l.sheets.length).toBeGreaterThanOrEqual(2)
  const starts = await page.evaluate(() => {
    const g = globalThis as any
    const box = g.document.querySelector('.lw-wsheets').getBoundingClientRect()
    return Array.from(g.document.querySelectorAll('.lw-word-page tr[data-sheet]')).map((tr: any) => ({
      page: Number(tr.dataset.sheet),
      textTop: tr.querySelector('.lw-wp').getBoundingClientRect().top - box.top,
      prevBottom: tr.previousElementSibling.getBoundingClientRect().bottom - box.top,
      cover: g.getComputedStyle(tr.firstElementChild, '::before').backgroundImage
    }))
  })
  // The table runs onto page 2 by whole rows: the row that starts the sheet is moved there whole.
  expect(starts.length).toBeGreaterThanOrEqual(1)
  for (const s of starts) {
    const sheet = l.sheets[s.page - 1]
    expect(Math.abs(s.textTop - (sheet.top + l.margin.top)), `row on page ${s.page} starts at its top margin`).toBeLessThanOrEqual(3)
    expect(s.prevBottom).toBeLessThanOrEqual(l.sheets[s.page - 2].top + l.sheets[s.page - 2].height)
    expect(s.cover).toContain('linear-gradient')
  }
})

test('a table merged down across sheets keeps its rows on the right sheets, the merge carried on, and prints its text once', async () => {
  launched = await launch()
  const { page } = launched
  await newWord(page)
  // Column two is one cell merged down over all 60 rows.
  const label = (i: number): string => `Row ${String(i + 1).padStart(2, '0')}`
  const rows = Array.from({ length: 60 }, (_, i) => ({
    type: 'wRow',
    attrs: { lead: [] },
    content: [
      { type: 'wCell', attrs: { tcPr: null, span: 1, merge: null }, content: [para(label(i))] },
      { type: 'wCell', attrs: { tcPr: null, span: 1, merge: i === 0 ? 'restart' : 'continue' }, content: [i === 0 ? para('Merged note') : { type: 'wParagraph' }] }
    ]
  }))
  await hook(page, 'load', { type: 'doc', content: [...lines(30), { type: 'wTable', attrs: { lead: [], borders: true }, content: rows }, para('After the table.')] })
  const l = await settled(page)
  expect(l.sheets.length).toBeGreaterThanOrEqual(2)
  const drawn = await page.evaluate(() => {
    const g = globalThis as any
    const box = g.document.querySelector('.lw-wsheets').getBoundingClientRect()
    const trs: any[] = Array.from(g.document.querySelectorAll('.lw-word-page table tr'))
    return {
      firstSpan: trs[0].children[1].rowSpan,
      rows: trs.map((tr) => {
        const r = tr.getBoundingClientRect()
        const cont = tr.querySelector('td.lw-wcont-sheet')
        return {
          label: tr.children[0].textContent,
          top: r.top - box.top,
          bottom: r.bottom - box.top,
          textTop: tr.querySelector('.lw-wp').getBoundingClientRect().top - box.top,
          sheet: tr.dataset.sheet ? Number(tr.dataset.sheet) : null,
          cont: cont ? { shown: g.getComputedStyle(cont).display !== 'none', rowSpan: cont.rowSpan } : null
        }
      })
    }
  })
  const sheetOf = (y: number): number => l.sheets.findIndex((s) => y >= s.top && y < s.top + s.height) + 1
  const starts = drawn.rows.map((r, i) => (r.sheet ? i : -1)).filter((i) => i >= 0)
  expect(starts.length).toBeGreaterThanOrEqual(1)
  // As in Word, the table starts on the first sheet: a page break may fall inside the merge. The merged cell's
  // drawing ends above the first row of the next sheet.
  expect(starts[0]).toBeGreaterThan(0)
  expect(drawn.firstSpan).toBe(starts[0])
  let last = 1
  for (const [i, r] of drawn.rows.entries()) {
    // Each row is whole on one sheet, the sheets in order (a row that starts a sheet from its text: the spacer above
    // its text sits over the sheet before).
    const top = r.sheet ? r.textTop : r.top
    expect(sheetOf(top + 1), `${r.label} is whole on one sheet`).toBe(sheetOf(r.bottom - 1))
    expect(sheetOf(top + 1)).toBeGreaterThanOrEqual(last)
    last = sheetOf(top + 1)
    if (!r.sheet) continue
    // A row that starts a sheet: at its top margin, the merge carried on there by its continuing cell.
    const sheet = l.sheets[r.sheet - 1]
    expect(Math.abs(r.textTop - (sheet.top + l.margin.top)), `${r.label} starts at its top margin`).toBeLessThanOrEqual(3)
    expect(r.cont).toEqual({ shown: true, rowSpan: (starts.find((s) => s > i) ?? drawn.rows.length) - i })
  }

  // Export PDF: each row on the same page as its sheet, and the merged cell's text printed once.
  const out = join(tmpDir('press-e2e-wprint-'), 'Merged.pdf')
  await page.evaluate((p) => (globalThis as any).__press.word.exportTo(p), out)
  const pages = await pagesText(out)
  expect(pages.join(' ').match(/Merged note/g)).toHaveLength(1)
  for (const r of drawn.rows) expect(pages.findIndex((p) => p.includes(r.label!)) + 1, `${r.label} printed on its sheet's page`).toBe(sheetOf((r.sheet ? r.textTop : r.top) + 1))
})

test('selecting across two sheets and pressing Backspace joins the text', async () => {
  launched = await launch()
  const { page } = launched
  await newWord(page)
  await hook(page, 'load', { type: 'doc', content: lines(110) })
  await settled(page)
  // The last line on sheet 1 and the first on sheet 2.
  const [last, first] = await page.evaluate(() => {
    const start = (globalThis as any).document.querySelector('.lw-word-page [data-sheet="2"]')
    return [start.previousElementSibling.textContent, start.textContent]
  })
  await page.locator('.lw-word-page').click()
  await hook(page, 'caretAfter', last)
  await page.waitForTimeout(100)
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Backspace')
  const text = (await hook(page, 'text')) as string
  expect(text).toContain(`${last}${first.slice(1)}`)
  expect(text).not.toContain(first)
})

test('typing past the end of the last sheet adds a sheet, pending until the next layout', async () => {
  launched = await launch()
  const { page } = launched
  await newWord(page)
  await hook(page, 'load', { type: 'doc', content: lines(20) })
  let l = await settled(page)
  expect(l.sheets).toHaveLength(1)
  await page.locator('.lw-word-page').click()
  await hook(page, 'caretAfter', 'Line 20 of')
  await page.waitForTimeout(100)
  // Lines until the text runs past the first sheet's foot: a second sheet shows at once, marked pending.
  let n = 21
  for (; n < 200 && !(await layoutOf(page)).pending; n++) {
    await page.keyboard.press('Enter')
    await page.keyboard.insertText(`Line ${n} of the long document.`)
  }
  l = await layoutOf(page)
  expect(l.pending).toBe(true)
  expect(l.sheets).toHaveLength(2)
  // The next layout puts the page start right: the first line on sheet 2 sits at its top margin.
  l = await settled(page)
  expect(l.pages).toBe(2)
  const firstOnTwo = await page.evaluate(() => (globalThis as any).document.querySelector('.lw-word-page [data-sheet="2"]')?.textContent ?? null)
  expect(firstOnTwo).toMatch(/^Line \d+ of/)
  const at = await layoutOf(page, firstOnTwo!)
  expect(Math.abs(at.wordsTop! - (at.sheets[1].top + at.margin.top))).toBeLessThanOrEqual(3)
})

/** Layout time (from the change to the sheets drawn for every page, less the pause the page map waits for typing). */
const LAYOUT_BUDGET_MS = 8_000
/** Key to paint at a person's pace, 95th percentile. */
const TYPING_P95_BUDGET_MS = 50

test('a document of more than 60 pages lays out within its budget and typing in it stays responsive', async () => {
  // Chromium's own software compositor, as the press-e2e-feel-tests skill measures typing (swiftshader adds 48-64 ms).
  launched = await launch(undefined, { args: ['--disable-gpu'] })
  const { page } = launched
  await newWord(page)
  const t0 = Date.now()
  await hook(page, 'load', { type: 'doc', content: lines(3000) })
  const l = await settled(page, 120_000)
  const layoutMs = Date.now() - t0 - 1200
  expect(l.pages!).toBeGreaterThan(60)
  await page.locator('.lw-word-page').click()
  await hook(page, 'caretAfter', 'Line 1500 of')
  await page.waitForTimeout(300)
  await page.keyboard.type(' warm-up..', { delay: 40 })
  await page.evaluate(() => {
    const g = globalThis as any
    g.__keyDurations = []
    g.__keyObserver = new g.PerformanceObserver((list: any) => {
      for (const e of list.getEntries()) if (e.name === 'keydown') g.__keyDurations.push(e.duration)
    })
    g.__keyObserver.observe({ type: 'event', durationThreshold: 16 })
  })
  const typed = ' and a sentence typed in the middle of a long document'
  await page.keyboard.type(typed, { delay: 40 })
  await page.waitForTimeout(300)
  const reported = (await page.evaluate(() => {
    const g = globalThis as any
    g.__keyObserver.disconnect()
    return g.__keyDurations
  })) as number[]
  // Presses under 16 ms are not reported: they count as 0.
  const all = [...reported, ...Array(Math.max(0, typed.length - reported.length)).fill(0)].sort((a, b) => a - b)
  const p95 = all[Math.ceil(all.length * 0.95) - 1]
  console.log(`Print Layout, ${l.pages} pages: layout ${layoutMs} ms; typing p95 ${p95} ms (${reported.length} of ${typed.length} presses reported)`)
  expect(layoutMs).toBeLessThanOrEqual(LAYOUT_BUDGET_MS)
  expect(p95).toBeLessThanOrEqual(TYPING_P95_BUDGET_MS)
})

test('the hidden layout window is kept between layouts and goes when LeafWorks closes', async () => {
  launched = await launch()
  const { page, app } = launched
  const path = join(tmpDir('press-e2e-wsheet-close-'), 'Headers.docx')
  copyFileSync(join(ROOT, 'tests/fixtures/word/header-footer-word.docx'), path)
  await page.evaluate((p) => (globalThis as any).__press.open(p), path)
  await page.locator('[data-word-bar]').waitFor()
  await settled(page)
  const hidden = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.webContents.isOffscreen()).length)
  expect(await hidden()).toBe(1)
  // Closing the one window the user sees ends LeafWorks: the hidden one doesn't keep it running.
  const exited = new Promise<'exited'>((resolve) => app.once('close', () => resolve('exited')))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.webContents.isOffscreen()).forEach((w) => w.close())).catch(() => {})
  const timeout = new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 10_000))
  expect(await Promise.race([exited, timeout])).toBe('exited')
  launched = null
})
