/**
 * Checks on the laid-out pages, run after every pagination (brief 04). They see what the source checks can't: what
 * ends a page, and what doesn't fit. Each issue names the block it is about (its id in the HTML from toHtml).
 */

export type LayoutCode = 'band-at-bottom' | 'header-at-bottom' | 'widow-lead-in' | 'figure-overflow' | 'table-cell-overflow'

export interface LayoutIssue {
  code: LayoutCode
  severity: 'error' | 'warning'
  page: number
  /** The block id from the HTML (a split element carries it as data-id), or null when it has none. */
  id: string | null
  message: string
}

const FLOW = 'p, h1, h2, h3, li, aside, figure, tr, .part-header, .band'

function blockId(el: Element): string | null {
  const own = el.closest('[id], [data-id]')
  if (!own) return null
  return own.getAttribute('id') ?? own.getAttribute('data-id')
}

function text(el: Element): string {
  const t = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
  return t.length > 60 ? `${t.slice(0, 60)}…` : t
}

/** The page number Paged.js gave a page box. */
export function pageNumber(page: Element, index: number): number {
  return Number(page.getAttribute('data-page-number')) || index + 1
}

/** Runs the checks on the page boxes under `root`. The last page is never checked for what ends it. */
export function layoutChecks(root: ParentNode): LayoutIssue[] {
  const pages = Array.from(root.querySelectorAll('.pagedjs_page'))
  const issues: LayoutIssue[] = []
  pages.forEach((page, index) => {
    const n = pageNumber(page, index)
    const area = page.querySelector('.pagedjs_page_content') ?? page
    const areaBox = area.getBoundingClientRect()

    if (index < pages.length - 1) {
      let last: Element | null = null
      let bottom = -Infinity
      for (const el of Array.from(area.querySelectorAll(FLOW))) {
        const r = el.getBoundingClientRect()
        if (r.height === 0) continue
        if (r.bottom >= bottom - 0.5) {
          bottom = r.bottom
          last = el
        }
      }
      // A band's own lines are inside it: take the outermost flow element that ends at the bottom.
      const ender = last?.closest('.band, .part-header, p.lead-in') ?? last
      if (ender?.matches('.band')) {
        issues.push({ code: 'band-at-bottom', severity: 'error', page: n, id: blockId(ender), message: `A title band ends page ${n}: "${text(ender)}". Move it, or the text after it, so they share a page.` })
      } else if (ender?.matches('.part-header')) {
        issues.push({ code: 'header-at-bottom', severity: 'error', page: n, id: blockId(ender), message: `A part header ends page ${n}: "${text(ender)}".` })
      } else if (ender?.matches('p.lead-in')) {
        issues.push({ code: 'widow-lead-in', severity: 'warning', page: n, id: blockId(ender), message: `A lead-in ending in ':' ends page ${n}, away from what it introduces.` })
      }
    }

    for (const fig of Array.from(area.querySelectorAll('figure.figure'))) {
      if (fig.getBoundingClientRect().height > areaBox.height + 1) {
        issues.push({ code: 'figure-overflow', severity: 'error', page: n, id: blockId(fig), message: `A figure on page ${n} is taller than the text block. Make it narrower in the Inspector.` })
      }
    }
    for (const cell of Array.from(area.querySelectorAll('td, th')) as HTMLElement[]) {
      if (cell.scrollWidth > cell.clientWidth + 1) {
        issues.push({ code: 'table-cell-overflow', severity: 'warning', page: n, id: blockId(cell), message: `A table cell on page ${n} is wider than its column: "${text(cell)}". Widen the column or shorten the text.` })
      }
    }
  })
  return issues
}

/** The page each id in `ids` lands on (the first page where it appears). */
export function pagesOf(root: ParentNode, ids: Iterable<string>): Record<string, number> {
  const out: Record<string, number> = {}
  const pages = Array.from(root.querySelectorAll('.pagedjs_page'))
  const want = new Set(ids)
  pages.forEach((page, index) => {
    for (const el of Array.from(page.querySelectorAll('[id], [data-id]'))) {
      const id = el.getAttribute('id') ?? el.getAttribute('data-id')
      if (id && want.has(id) && !(id in out)) out[id] = pageNumber(page, index)
    }
  })
  return out
}
