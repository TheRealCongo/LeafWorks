// Print Layout for Word documents (word/printLayout.ts): the default view, one sheet per page with the Pages readout
// counting the same pages, sheets the size Page setup gives, each page's text starting at its sheet's top margin
// (after a page break too), the toggle to the continuous view kept in settings across a restart, and Export PDF
// printing the text with none of the layout's own markup.
import { readFileSync } from 'fs'
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { ROOT } from './docs'
import { closeLikeUser, launch, settingsSaved, tmpDir, type Launched } from './helpers'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

interface Layout {
  layout: string | null
  pages: number | null
  margin: { top: number; bottom: number }
  sheets: { top: number; height: number; width: number }[]
  wordsTop: number | null
}

const layoutOf = (page: Page, words?: string): Promise<Layout> => page.evaluate((w) => (globalThis as any).__press.word.layout(w), words)
const pagesReadout = (page: Page) => page.locator('.readout[data-readout="pages"] .val')

async function newWord(page: Page): Promise<void> {
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.newWord'))
  await page.locator('[data-word-bar]').waitFor()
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
