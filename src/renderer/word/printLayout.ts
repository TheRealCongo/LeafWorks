/**
 * Print Layout for a Word document: each page drawn as a sheet of its page size, with the gap between sheets, as in
 * Word. The text stays one editable flow (one ProseMirror editor). Where the hidden layout says a page starts
 * (store/words.ts page map), pageMarks.ts puts a spacer: a margin on the paragraph that starts the page, padding on a
 * table row that starts it, or an empty block inside a paragraph split across two pages. This file sizes those
 * spacers so each page's first line lands at its sheet's top margin, and draws the sheets behind the editor.
 *
 * One read pass (where each spacer sits now) and one write pass (a style element with the new sizes, and the sheets)
 * per layout. Between page maps the spacers follow the edits and are sized again after each change, so the text
 * after a page start stays on its sheet while the text above it grows or shrinks; when the text runs past a page
 * start the sheets are marked pending until the next page map. Each sheet carries its header and footer, faint and
 * read-only, with the page numbers filled in.
 */
import { pageNumberText, type PageSetup, type StoryKind, type WordStories } from './docx'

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
  /** The headers and footers' settings: a different first page, different even pages, their distances, numbering. */
  stories?: WordStories
  /** A header or footer as HTML, page-number fields as empty `[data-wfield]` spans; null when there is none. */
  running?: (part: 'header' | 'footer', kind: StoryKind) => string | null
}

/**
 * Which header or footer a page shows, as Word picks it (and as Export PDF's @page rules do): the first page's on
 * page 1 of a section with a different first page, the even pages' on even pages when they differ, else the default.
 * A kind the document has no story for leaves the page blank there (Word does the same for a different first page).
 */
export function storyKind(page: number, st: Pick<WordStories, 'titlePg' | 'evenOdd'>): StoryKind {
  if (st.titlePg && page === 1) return 'first'
  if (st.evenOdd && page % 2 === 0) return 'even'
  return 'default'
}

/** A header or footer's HTML with its page-number fields filled in for sheet `page` of `pages`. */
export function fillPageFields(html: string, page: number, pages: number, st: Pick<WordStories, 'pageStart' | 'pageFmt'>): string {
  const fmt = st.pageFmt.replace(/"/g, '')
  return html.replace(/<span data-wfield="(\w+)"><\/span>/g, (_, name: string) => `<span data-wfield="${name}">${name === 'PAGE' ? pageNumberText((st.pageStart ?? 1) + page - 1, fmt) : String(pages)}</span>`)
}

/** One sheet's faint header and footer (read-only, as Word draws them while the body is being edited). */
function sheetStories(s: SheetHost, page: number, pages: number, g: SheetGeom): string {
  const st = s.stories
  if (!st || !s.running) return ''
  const kind = storyKind(page, st)
  let out = ''
  for (const part of ['header', 'footer'] as const) {
    const html = s.running(part, kind)
    if (!html) continue
    const place = part === 'header' ? `top: ${st.headerDist / 15}px` : `bottom: ${st.footerDist / 15}px`
    out += `<div class="lw-wsheet-story lw-wsheet-${part}" data-word="${s.id}" style="${place}; left: ${g.left}px; right: ${g.right}px">${fillPageFields(html, page, pages, st)}</div>`
  }
  return out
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
      s.sheets.removeAttribute('data-pending')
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
  const { heights, over } = spacerHeights(starts, g)
  const next = new Map<string, number>()
  const scope = `.lw-word-scroll[data-layout="print"] .lw-word-page[data-word="${s.id}"]`
  const rules: string[] = []
  let placed = 0
  starts.forEach((st, i) => {
    const h = Math.round(heights[i] * 100) / 100
    next.set(`${st.kind}:${st.page}`, h)
    if (st.kind === 'para') rules.push(`${scope} .lw-wsheet-start[data-sheet="${st.page}"]:not(tr) { margin-top: ${h}px; }`)
    else if (st.kind === 'row') {
      // The row moves to its sheet whole; over the space above it a cover hides the table's lines, so the table ends
      // with a line at the bottom of one sheet and goes on with a line at the top margin of the next (word.css).
      const top = st.raw + placed
      const edge = Math.max(0, sheetTop(st.page, g) - g.gap - top)
      const resume = Math.max(edge, sheetTop(st.page, g) - top)
      rules.push(`${scope} tr[data-sheet="${st.page}"] > td { padding-top: ${h}px; }`)
      rules.push(`${scope} tr[data-sheet="${st.page}"] > td::before { height: ${h}px; background: linear-gradient(#fff ${edge}px, var(--bg) ${edge}px ${resume}px, #fff ${resume}px); }`)
    } else rules.push(`${scope} .lw-wsheet-gap[data-sheet="${st.page}"] { height: ${h}px; }`)
    placed += h
  })
  const total = [...next.values()].reduce((a, b) => a + b, 0)
  const n = sheetCount(s.pages ?? 1, lastBottom - above + total, g)
  rules.push(`${scope} { min-height: ${n * g.height + (n - 1) * g.gap}px; }`)
  const css = rules.join('\n')
  if (s.sheetCss.textContent !== css) s.sheetCss.textContent = css
  // Between page maps: the text ran past a page start or the last sheet, so the sheets are out of date until the next
  // layout (a moment after typing stops). They show it (word.css) and the next page map clears it.
  s.sheets.toggleAttribute('data-pending', over || n > (s.pages ?? 1))
  const stories = (k: number): string => sheetStories(s, k, n, g)
  const sheetsKey = `${n}|${JSON.stringify(g)}|${stories(1)}|${n > 1 ? stories(2) : ''}|${n > 2 ? stories(3) : ''}`
  if (before?.sheets !== sheetsKey || s.sheets.childElementCount !== n) {
    const els: HTMLElement[] = []
    for (let k = 1; k <= n; k++) {
      const el = document.createElement('div')
      el.className = 'lw-wsheet'
      el.dataset.sheetPage = String(k)
      el.style.top = `${sheetTop(k, g)}px`
      el.style.height = `${g.height}px`
      el.innerHTML = stories(k)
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
