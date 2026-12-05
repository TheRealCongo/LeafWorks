/**
 * Print Layout for a Word document: each page drawn as a sheet of its page size, with the gap between sheets, as in
 * Word. The text stays one editable flow (one ProseMirror editor). Where the hidden layout says a page starts
 * (store/words.ts page map), pageMarks.ts puts a spacer: a margin on the paragraph that starts the page, padding on a
 * table row that starts it, or an empty block inside a paragraph split across two pages. This file sizes those
 * spacers so each page's first line lands at its sheet's top margin, and draws the sheets behind the editor.
 *
 * One read pass (where each spacer sits now) and one write pass (a style element with the new sizes, and the sheets)
 * per layout. Between page maps the spacers follow the edits and are sized again after each change, so the text
 * after a page start stays on its sheet while the text above it grows or shrinks.
 */
import type { PageSetup } from './docx'

/** A sheet's size and margins and the gap between two sheets, in CSS pixels. */
export interface SheetGeom {
  width: number
  height: number
  top: number
  right: number
  bottom: number
  left: number
  gap: number
}

/** The grey space between two sheets, in CSS pixels. */
export const SHEET_GAP = 20

/** A page setup (twips) as sheet geometry (CSS pixels: 15 twips each). */
export function sheetGeom(page: PageSetup): SheetGeom {
  const px = (twips: number): number => twips / 15
  return { width: px(page.width), height: px(page.height), top: px(page.top), right: px(page.right), bottom: px(page.bottom), left: px(page.left), gap: SHEET_GAP }
}

/** Where sheet `page` (1 is the first) starts, from the top of the first. */
export const sheetTop = (page: number, g: SheetGeom): number => (page - 1) * (g.height + g.gap)

/**
 * The spacer for each page start, in order: `raw` is where the spacer's top would be with no spacers at all (from
 * the top of the first sheet). Each spacer ends at its sheet's top margin, counting the spacers above it. A start the
 * text has already run past (the page map is behind the edits) gets none, and `over` says so.
 */
export function spacerHeights(starts: { page: number; raw: number }[], g: SheetGeom): { heights: number[]; over: boolean } {
  const heights: number[] = []
  let above = 0
  let over = false
  for (const s of starts) {
    const want = sheetTop(s.page, g) + g.top - (s.raw + above)
    if (want < -0.5) over = true
    const h = Math.max(0, want)
    heights.push(h)
    above += h
  }
  return { heights, over }
}

/**
 * How many sheets to draw: as many as the layout found pages, and more while the text (its last line ends at
 * `contentBottom`) runs past the last of them before the next layout.
 */
export function sheetCount(pages: number, contentBottom: number, g: SheetGeom): number {
  return Math.max(1, pages, Math.ceil((contentBottom + g.gap) / (g.height + g.gap)))
}

/** What a page-start spacer is: a paragraph's margin, a table row's padding, or a block inside a paragraph. */
type SpacerKind = 'para' | 'row' | 'gap'

/** What one layout wrote, so the next can tell where the text would be without it. */
interface Laid {
  /** Spacer heights by kind and page ("para:3"). */
  heights: Map<string, number>
  css: string
  sheets: string
}

/** The parts of a Word session the layout uses (store/words.ts WordSession). */
export interface SheetHost {
  id: string
  page: PageSetup
  editor: { view: { dom: HTMLElement } }
  host: HTMLElement
  sheets: HTMLElement
  sheetCss: HTMLStyleElement
  /** The page count from the last page map. */
  pages?: number
  detached?: boolean
}

const laid = new WeakMap<SheetHost, Laid>()

const kindOf = (el: HTMLElement): SpacerKind => (el.classList.contains('lw-wsheet-gap') ? 'gap' : el.tagName === 'TR' ? 'row' : 'para')

/** Sizes the page-start spacers and draws the sheets (Print Layout); in the continuous view, takes both away. */
export function layoutSheets(s: SheetHost): void {
  if (s.detached) return
  const before = laid.get(s)
  if (s.host.dataset.layout !== 'print') {
    if (before) {
      s.sheetCss.textContent = ''
      s.sheets.replaceChildren()
      laid.delete(s)
    }
    return
  }
  const dom = s.editor.view.dom
  // Not on screen (another tab, another page): nothing can be measured; the Editor pane lays it out when it shows it.
  if (!dom.isConnected || !dom.getClientRects().length) return
  const g = sheetGeom(s.page)
  // Read: where each spacer and the last line are now, and so where they would be with no spacers.
  const base = dom.getBoundingClientRect().top
  const marks = Array.from(dom.querySelectorAll<HTMLElement>('[data-sheet]'))
  const starts: { page: number; raw: number; kind: SpacerKind }[] = []
  let above = 0
  for (const el of marks) {
    const kind = kindOf(el)
    const page = Number(el.dataset.sheet)
    const cur = before?.heights.get(`${kind}:${page}`) ?? 0
    const top = el.getBoundingClientRect().top - base
    // A paragraph's margin is above its box; a row's padding and a gap block's height are inside theirs.
    starts.push({ page, kind, raw: (kind === 'para' ? top - cur : top) - above })
    above += cur
  }
  const last = dom.lastElementChild
  const lastBottom = last ? last.getBoundingClientRect().bottom - base : 0
  // Write: the spacers' sizes and the sheets.
  const { heights } = spacerHeights(starts, g)
  const next = new Map<string, number>()
  const scope = `.lw-word-scroll[data-layout="print"] .lw-word-page[data-word="${s.id}"]`
  const rules: string[] = []
  starts.forEach((st, i) => {
    const h = Math.round(heights[i] * 100) / 100
    next.set(`${st.kind}:${st.page}`, h)
    if (st.kind === 'para') rules.push(`${scope} .lw-wsheet-start[data-sheet="${st.page}"]:not(tr) { margin-top: ${h}px; }`)
    else if (st.kind === 'row') rules.push(`${scope} tr[data-sheet="${st.page}"] > td { padding-top: ${h}px; }`)
    else rules.push(`${scope} .lw-wsheet-gap[data-sheet="${st.page}"] { height: ${h}px; }`)
  })
  const total = [...next.values()].reduce((a, b) => a + b, 0)
  const n = sheetCount(s.pages ?? 1, lastBottom - above + total, g)
  rules.push(`${scope} { min-height: ${n * g.height + (n - 1) * g.gap}px; }`)
  const css = rules.join('\n')
  if (s.sheetCss.textContent !== css) s.sheetCss.textContent = css
  const sheetsKey = `${n}|${g.height}`
  if (before?.sheets !== sheetsKey || s.sheets.childElementCount !== n) {
    const els: HTMLElement[] = []
    for (let k = 1; k <= n; k++) {
      const el = document.createElement('div')
      el.className = 'lw-wsheet'
      el.dataset.sheetPage = String(k)
      el.style.top = `${sheetTop(k, g)}px`
      el.style.height = `${g.height}px`
      els.push(el)
    }
    s.sheets.replaceChildren(...els)
  }
  laid.set(s, { heights: next, css, sheets: sheetsKey })
}

const pending = new WeakSet<SheetHost>()

/** Sizes the spacers again in the next frame (after an edit), once however many edits come before it. */
export function layoutSheetsSoon(s: SheetHost): void {
  if (s.detached || s.host.dataset.layout !== 'print' || pending.has(s)) return
  pending.add(s)
  requestAnimationFrame(() => {
    pending.delete(s)
    layoutSheets(s)
  })
}
