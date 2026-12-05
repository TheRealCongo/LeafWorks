/**
 * Pagination. The only file that knows which engine lays out pages (Paged.js 0.4.3); everything else calls
 * paginate(). The same function draws the Proof page's Pages pane and the hidden render window that prints the PDF,
 * so the preview is exactly the PDF.
 *
 * Two things Paged.js 0.4.3 doesn't do on its own, found in spike S1:
 * - keep-with-next (break-after: avoid). Before layout, chains of blocks that must stay with the block after them
 *   (part headers, bands, decks, subheads, lead-ins ending in ':') are measured and wrapped in a .keep element when
 *   they fit on one page. Tables and figures that fit get .fits. Anything taller than a page may split.
 * - repeating a split table's header. RepeatTableHead puts the source table's <thead> back at the top of each
 *   continuation before its rows are laid out, so the space is counted.
 */
import { Handler, Previewer, registerHandlers } from 'pagedjs'
import type { Sheet } from '@shared/styles/sheets'
import { pageNumberText } from '../word/docx'

export interface PaginateResult {
  pages: number
  ms: number
}

/** Letter, 72 pt top and 56.4 pt bottom margin: the text block's height, in CSS px (1 pt = 4/3 px). */
export const PAGE_BODY_PX = (792 - 72 - 56.4) * (4 / 3)
/** The text block's width in CSS px. */
export const PAGE_TEXT_PX = 485.28 * (4 / 3)

const KEEP_WITH_NEXT = '.part-header, .band, p.deck, h3.subhead, p.lead-in, section.front > h1'

class RepeatTableHead extends Handler {
  onPageLayout(wrapper: HTMLElement): void {
    const source = (this as unknown as { chunker: { source: ParentNode } }).chunker.source
    for (const table of Array.from(wrapper.querySelectorAll<HTMLTableElement>('table[data-split-from]'))) {
      if (table.querySelector(':scope > thead')) continue
      const original = source.querySelector(`table[data-ref="${table.dataset.ref}"]`)
      const head = original?.querySelector(':scope > thead')
      if (!head) continue
      const copy = head.cloneNode(true) as HTMLElement
      // The copy must not look like the original to Paged.js's own bookkeeping.
      copy.removeAttribute('data-ref')
      copy.querySelectorAll('[data-ref]').forEach((el) => el.removeAttribute('data-ref'))
      const colgroup = table.querySelector(':scope > colgroup')
      table.insertBefore(copy, colgroup ? colgroup.nextSibling : table.firstChild)
    }
  }
}

/**
 * Paged.js 0.4.3 marks every element that has a style attribute as not displayed (data-undisplayed), whatever the style
 * says; it meant elements with display:none. A figure carries its width as `style="--w:..%"`, so it counted as not
 * displayed. Paged.js then passes over it when it hands a `break-after: avoid` on to the block that follows: the deck
 * above the figure put its avoid on the keep group after the figure, not on the figure. Two groups that fit a page one
 * by one were chained, did not fit together, and moved as one, which left the forced-break section's start on a page
 * of its own (an empty page, the contents one page short). Only an inline `display: none` leaves an element out.
 */
class InlineStyleIsDisplayed extends Handler {
  filter(content: ParentNode): void {
    for (const el of Array.from(content.querySelectorAll<HTMLElement>('[data-undisplayed][style]'))) {
      if (el.style.display !== 'none') delete el.dataset.undisplayed
    }
  }
}

/**
 * A Word table's cell merged down over rows that a page break splits: Paged.js starts the next page's rows with a copy
 * of the cell, text and all, so the columns line up there. As in Word, the text stays where the merged cell starts and
 * the part on the next page is empty. pagedWord (store/words.ts) marks a merged cell with the rows it covers
 * (data-wrows); Paged.js's copy covers fewer. It is emptied before its content is laid out.
 */
class EmptyMergedCellCopy extends Handler {
  renderNode(_clone: Node, node: Node): void {
    if (node.nodeName !== 'TD') return
    const td = node as HTMLTableCellElement
    const rows = Number(td.dataset.wrows)
    if (rows > 1 && td.rowSpan < rows) td.replaceChildren()
  }
}

let registered = false
function register(): void {
  if (registered) return
  registered = true
  registerHandlers(RepeatTableHead, InlineStyleIsDisplayed, EmptyMergedCellCopy)
}

/**
 * Wraps keep-with-next chains that fit on a page in <div class="keep">, and marks tables and figures that fit with
 * .fits. `article` must be laid out (in the document, styled, at the text width) when this runs.
 */
export function markKeeps(article: HTMLElement, pageBodyPx = PAGE_BODY_PX): void {
  const height = (from: Element, to: Element): number => to.getBoundingClientRect().bottom - from.getBoundingClientRect().top
  // A style's blocks sit in sections, or (the Memorandum style) straight in the article: both are containers.
  for (const section of [article, ...Array.from(article.children)]) {
    const kids = Array.from(section.children)
    let i = 0
    while (i < kids.length) {
      if (!kids[i].matches(KEEP_WITH_NEXT)) {
        i++
        continue
      }
      // The chain runs to the first block that doesn't keep with its next, which joins it.
      let j = i
      while (j < kids.length - 1 && kids[j].matches(KEEP_WITH_NEXT)) j++
      const group = kids.slice(i, j + 1)
      // Some styles (the Memorandum) keep a lead-in with the first item of the list it introduces, not the whole list.
      const list = group[group.length - 1]
      const firstOnly = group.length > 1 && list.matches('ul.bullets') && list.children.length > 1 && getComputedStyle(article).getPropertyValue('--keep-list').trim() === 'first'
      const end = firstOnly ? (list.firstElementChild as Element) : list
      if (group.length > 1 && height(group[0], end) <= pageBodyPx) {
        const keep = document.createElement('div')
        keep.className = 'keep'
        section.insertBefore(keep, group[0])
        if (firstOnly) {
          const head = document.createElement('ul')
          head.className = 'bullets head'
          head.appendChild(end)
          list.classList.add('tail')
          group[group.length - 1] = head
        }
        for (const el of group) keep.appendChild(el)
      }
      i = j + 1
    }
  }
  for (const el of Array.from(article.querySelectorAll('figure.table, figure.figure, ul.bullets'))) {
    if (el.getBoundingClientRect().height <= pageBodyPx) el.classList.add('fits')
  }
}

/** Waits for every image under `root` to load or fail. */
async function imagesReady(root: ParentNode): Promise<void> {
  const imgs = Array.from(root.querySelectorAll('img'))
  await Promise.all(
    imgs.map((img) =>
      img.complete
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            img.addEventListener('load', () => resolve(), { once: true })
            img.addEventListener('error', () => resolve(), { once: true })
          })
    )
  )
}

/**
 * Lays out `html` (an <article class="doc"> from toHtml) in pages inside `into`, with the style's sheets.
 * Resolves with the page count and the time it took. `into` is emptied first.
 */
export async function paginate(html: string, sheets: Sheet[], into: HTMLElement): Promise<PaginateResult> {
  register()
  const t0 = performance.now()

  // 1. Measure the content at the text width with the style applied, then mark what must stay together.
  const measure = document.createElement('div')
  measure.setAttribute('aria-hidden', 'true')
  measure.style.cssText = `position:absolute;left:-100000px;top:0;width:${PAGE_TEXT_PX}px;visibility:hidden;`
  const style = document.createElement('style')
  style.textContent = sheets.map((s) => s.text).join('\n')
  measure.appendChild(style)
  const holder = document.createElement('div')
  holder.innerHTML = html
  measure.appendChild(holder)
  document.body.appendChild(measure)
  try {
    await document.fonts.ready
    await imagesReady(holder)
    const article = holder.querySelector<HTMLElement>('article.doc')
    if (article) markKeeps(article)
  } finally {
    measure.remove()
  }

  // 2. Lay out the pages.
  into.replaceChildren()
  const content = document.createDocumentFragment()
  while (holder.firstChild) content.appendChild(holder.firstChild)
  content.querySelectorAll('style').forEach((s) => s.remove())
  const previewer = new Previewer()
  const flow = await previewer.preview(content, sheets.map((s) => ({ [s.url]: s.text })), into)
  fillPageFields(into)
  numberFootnotes(into)
  return { pages: flow.total, ms: performance.now() - t0 }
}

/**
 * Footnotes Paged.js moved to the foot of their pages (`float: footnote`): each call and its note get their number,
 * 1, 2, 3 through the document, as `data-fn`. Paged.js's own footnote counter is not used: it reads 0 once the
 * document's own counter rules (list numbers) are in play.
 */
export function numberFootnotes(into: ParentNode): void {
  into.querySelectorAll<HTMLElement>('[data-footnote-call]').forEach((call, i) => {
    const n = String(i + 1)
    call.dataset.fn = n
    const note = into.querySelector<HTMLElement>(`[data-footnote-marker="${CSS.escape(call.dataset.ref ?? '')}"]`)
    if (note) note.dataset.fn = n
  })
}

/**
 * Page-number fields (a Word document's headers and footers, `[data-wfield]`): each page gets its own number in the
 * section's format, counted from its first number, and the page count.
 */
export function fillPageFields(into: ParentNode): void {
  const pages = Array.from(into.querySelectorAll<HTMLElement>('.pagedjs_page'))
  pages.forEach((page, i) => {
    for (const el of Array.from(page.querySelectorAll<HTMLElement>('[data-wfield]'))) {
      const start = Number(el.dataset.start) || 1
      el.textContent = el.dataset.wfield === 'PAGE' ? pageNumberText(start + i, el.dataset.fmt ?? 'decimal') : String(pages.length)
    }
  })
}
