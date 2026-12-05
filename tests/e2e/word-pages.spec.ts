// A Word document's pages: Export PDF, the Proof page's Pages pane and Print lay it out with its headers, footers and
// page numbers (Paged.js running elements, the numbers worked out per page). The fixture was made by Word: a default
// header, a different first page with its own header and an empty footer, and "Page X of Y" in the default footer,
// which Word saved as "Page 1 of 1" on a two-page document.
import { copyFileSync, existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { ROOT } from './docs'
import { launch, tmpDir, type Launched } from './helpers'
import { queuePick } from './pdfs'

const FIXTURE = join(ROOT, 'tests/fixtures/word/header-footer-word.docx')

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

function copyWord(): string {
  const to = join(tmpDir('press-e2e-wpages-'), 'Headers.docx')
  copyFileSync(FIXTURE, to)
  return to
}

async function openWord(page: Page, path: string): Promise<void> {
  await page.evaluate((p) => (globalThis as any).__press.open(p), path)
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
    out.push(t.items.map((i: any) => i.str).join(' ').replace(/\s+/g, ' '))
  }
  await task.destroy()
  return out
}

test('Export PDF puts each page its header and footer, with the page numbers worked out', async () => {
  launched = await launch()
  const { page } = launched
  await openWord(page, copyWord())
  const out = join(tmpDir('press-e2e-wpages-pdf-'), 'Headers.pdf')
  await queuePick(page, 'docsave', out)
  await page.keyboard.press('Control+e')
  await expect.poll(() => existsSync(out), { timeout: 30_000 }).toBe(true)
  const pages = await pagesText(out)
  expect(pages).toHaveLength(2)
  // A different first page: its own header, and its footer is empty.
  expect(pages[0]).toContain('First page header')
  expect(pages[0]).toContain('Page one body.')
  expect(pages[0]).not.toContain('Default header')
  expect(pages[0]).not.toMatch(/Page \d of/)
  expect(pages[1]).toContain('Default header')
  expect(pages[1]).toContain('Page two body.')
  expect(pages[1]).toMatch(/Page 2 of 2/)
})

test('footnotes print at the foot of the page and endnotes after the text; the editor numbers the references', async () => {
  launched = await launch()
  const { page } = launched
  const path = join(tmpDir('press-e2e-wnotes-'), 'Notes.docx')
  copyFileSync(join(ROOT, 'tests/fixtures/word/notes-word.docx'), path)
  await openWord(page, path)
  // In the editor: 1 for the footnote, i for the endnote, each with its note's text on hover.
  const refs = page.locator('.lw-word-page .lw-wrawi[data-note]')
  await expect(refs).toHaveCount(2)
  expect(await refs.evaluateAll((rs: any[]) => rs.map((r) => [r.dataset.wrawi, (globalThis as any).getComputedStyle(r, '::before').content, r.title]))).toEqual([
    ['footnote', 'counter(wfn)', 'This is the footnote text.'],
    ['endnote', 'counter(wen, lower-roman)', 'This is the endnote text.']
  ])
  const out = join(tmpDir('press-e2e-wnotes-pdf-'), 'Notes.pdf')
  await queuePick(page, 'docsave', out)
  await page.keyboard.press('Control+e')
  await expect.poll(() => existsSync(out), { timeout: 30_000 }).toBe(true)
  const [text] = await pagesText(out)
  // The body, then the endnote after it, and the footnote at the foot of the page.
  expect(text).toMatch(/A sentence with a footnote\.\s*1\s*Another with an endnote\.\s*i/)
  expect(text).toMatch(/i\s*This is the endnote text\./)
  expect(text).toMatch(/1\s*This is the footnote text\.\s*$/)
})

test("the table of contents updates from the headings with their pages, and Word's own field is kept", async () => {
  launched = await launch()
  const { page } = launched
  const path = join(tmpDir('press-e2e-wtoc-'), 'Toc.docx')
  copyFileSync(join(ROOT, 'tests/fixtures/word/toc-word.docx'), path)
  await openWord(page, path)
  const entries = page.locator('.lw-word-page .lw-wp[data-style^="TOC"]')
  await expect(entries).toHaveCount(3)
  // Drawn as Word draws them: the page number at the right edge after a dotted leader.
  const look = await entries.first().evaluate((p: any) => {
    const g = globalThis as any
    // The leader is on the tab, or on the run span around it (Word's runs carry their own properties).
    const tab = p.querySelector('.lw-wtab')
    const item = tab.parentElement === p ? tab : tab.parentElement
    return { display: g.getComputedStyle(p).display, leader: g.getComputedStyle(item).borderBottomStyle, gap: item.getBoundingClientRect().width }
  })
  expect(look).toMatchObject({ display: 'flex', leader: 'dotted' })
  expect(look.gap).toBeGreaterThan(200)
  // A page break before "Method" puts it on page 2; Update gives it 2.
  await page.locator('.lw-word-page').click()
  const hook = (fn: string, arg?: unknown) => page.evaluate(([f, a]) => (globalThis as any).__press.word[f as string](a), [fn, arg] as const)
  await hook('caretAfter', 'Background body text.')
  await page.waitForTimeout(100)
  await page.keyboard.press('Control+Enter')
  await page.locator('[data-word-bar] [data-command="word.toc"]').click()
  await expect(page.locator('[data-notice="ok"]').filter({ hasText: 'Table of contents updated' })).toBeVisible({ timeout: 20_000 })
  const texts = await entries.evaluateAll((ps: any[]) => ps.map((p) => p.textContent.replace(/\s+/g, ' ').trim()))
  expect(texts).toEqual(['Introduction 1', 'Background 1', 'Method 2'])
  await page.keyboard.press('Control+s')
  await expect.poll(() => page.evaluate(() => { const st = (globalThis as any).__press.word.store.getState(); return st.docs.find((d: any) => d.id === st.focused)?.dirty })).toBe(false)
  const { strFromU8, unzipSync } = await import('fflate')
  const xml = strFromU8(unzipSync(new Uint8Array(readFileSync(path)))['word/document.xml'])
  expect(xml.match(/ TOC \\o "1-3" /g)).toHaveLength(1)
  expect(xml).toContain('PAGEREF _Toc247251782 \\h')
})

test('a numbered list and a bulleted list print with their numbers and bullets', async () => {
  launched = await launch()
  const { page } = launched
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.newWord'))
  await page.locator('[data-word-bar]').waitFor()
  await page.locator('.lw-word-page').click()
  await page.locator('[data-word-bar] [data-command="word.numbering"]').click()
  for (const t of ['First step', 'Second step', 'Third step']) {
    await page.keyboard.insertText(t)
    await page.keyboard.press('Enter')
  }
  await page.keyboard.press('Enter')
  await page.locator('[data-word-bar] [data-command="word.bullets"]').click()
  await page.keyboard.insertText('A point')
  const out = join(tmpDir('press-e2e-wlist-pdf-'), 'List.pdf')
  await queuePick(page, 'docsave', out)
  await page.keyboard.press('Control+e')
  await expect.poll(() => existsSync(out), { timeout: 30_000 }).toBe(true)
  const [text] = await pagesText(out)
  expect(text).toMatch(/1\.\s*First step\s*2\.\s*Second step\s*3\.\s*Third step/)
  expect(text).toMatch(/•\s*A point/)
})

test('the continuous view shows where each page starts, the same place the Pages pane starts it, and the page count', async () => {
  launched = await launch()
  const { page } = launched
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.newWord'))
  await page.locator('[data-word-bar]').waitFor()
  // Page lines belong to the continuous view; Print Layout (the default) draws sheets instead (word-print-layout.spec).
  await page.evaluate(() => (globalThis as any).__press.runCommand('word.continuousView'))
  await expect(page.locator('.lw-word-scroll')).toHaveAttribute('data-layout', 'continuous')
  await page.locator('.lw-word-page').click()
  for (let i = 1; i <= 110; i++) {
    await page.keyboard.insertText(`Line ${i} of the long document.`)
    await page.keyboard.press('Enter')
  }
  const marks = page.locator('.lw-word-page .lw-wpage-mark')
  await expect(marks.first()).toBeAttached({ timeout: 20_000 })
  // One line for each page after the first, numbered in order, and the Pages readout counts them all.
  await expect(page.locator('.readout[data-readout="pages"] .val')).toHaveText(/^\d+$/, { timeout: 20_000 })
  const count = Number(await page.locator('.readout[data-readout="pages"] .val').textContent())
  expect(count).toBeGreaterThanOrEqual(3)
  await expect.poll(() => marks.evaluateAll((ms: any[]) => ms.map((m) => m.dataset.page))).toEqual(Array.from({ length: count - 1 }, (_, i) => String(i + 2)))
  // Each line sits on the paragraph that starts its page in the laid-out pages.
  const editorStarts = await marks.evaluateAll((ms: any[]) => ms.map((m) => m.closest('.lw-wp').textContent))
  await page.locator('[data-page-tab="proof"]').click()
  const frame = page.frameLocator('[data-pages-frame]')
  await expect(frame.locator('.pagedjs_page')).toHaveCount(count, { timeout: 30_000 })
  const paneStarts = await frame.locator('.pagedjs_page').evaluateAll((ps: any[]) => ps.slice(1).map((p) => p.querySelector('.pagedjs_page_content .lw-wp').textContent))
  expect(editorStarts).toEqual(paneStarts)
  // The page lines are not part of what prints.
  expect(await frame.locator('.lw-wpage-mark').count()).toBe(0)
})

test('the Pages pane lays a Word document out as it prints, and Print (Ctrl+P) lays out the same pages', async () => {
  launched = await launch()
  const { page } = launched
  await openWord(page, copyWord())
  await page.locator('[data-page-tab="proof"]').click()
  const frame = page.frameLocator('[data-pages-frame]')
  await expect(frame.locator('.pagedjs_page')).toHaveCount(2, { timeout: 30_000 })
  await expect(page.locator('[data-page-size]')).toHaveText('Letter, 612 × 792 pt')
  await expect(page.locator('.readout[data-readout="pages"] .val')).toHaveText('2')
  await expect(frame.locator('.pagedjs_page').nth(0)).toContainText('First page header')
  await expect(frame.locator('.pagedjs_page').nth(1)).toContainText('Page 2 of 2')
  // The header sits in the top margin, above the body text, and the footer below it.
  const box = await frame.locator('.pagedjs_page').nth(1).evaluate((p: any) => {
    const r = (sel: string) => p.querySelector(sel).getBoundingClientRect()
    const g = globalThis as any
    const body = [...p.querySelectorAll('.lw-wp')].find((e: any) => e.textContent.includes('Page two body.') && !e.closest('.lw-wstory'))
    return { page: r('.pagedjs_sheet'), header: r('.pagedjs_margin-top-center .lw-wstory'), footer: r('.pagedjs_margin-bottom-center .lw-wstory'), body: body.getBoundingClientRect(), zoom: Number(g.getComputedStyle(g.document.getElementById('pages')).zoom) || 1 }
  })
  expect(box.header.bottom).toBeLessThanOrEqual(box.body.top)
  expect(box.footer.top).toBeGreaterThanOrEqual(box.body.bottom)
  // Half an inch (48 px at 96 dpi) from the top edge, as the file's pgMar@header says (the pane is zoomed to fit).
  expect(Math.abs((box.header.top - box.page.top) / box.zoom - 48)).toBeLessThan(3)
  // The header spans the text width (6.5 in, 624 px) and starts where the body text starts, as in Word.
  expect(Math.abs(box.header.width / box.zoom - 624)).toBeLessThan(4)
  expect(Math.abs(box.header.left - box.body.left)).toBeLessThan(2)

  await page.locator('[data-page-tab="write"]').click()
  await page.locator('.lw-word-page').click()
  await page.keyboard.press('Control+p')
  await expect.poll(() => page.evaluate(() => (globalThis as any).press.test.lastWordPrint()), { timeout: 30_000 }).toMatchObject({ dryRun: true, pages: 2, printed: false })
})
