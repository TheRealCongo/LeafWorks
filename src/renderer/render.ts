// The render page. Two users: the hidden render window that prints a PDF (src/main/render/renderWindow.ts) and the
// Proof page's Pages pane, which shows it in a frame. Both lay out pages with the same paginate().
import type { Sheet } from '@shared/styles/sheets'
import type { WordPageStart } from '@shared/api'
import { paginate } from './paged/paginate'
import { layoutChecks, pagesOf, type LayoutIssue } from './paged/layoutChecks'
import * as pdfjs from 'pdfjs-dist'
import { WorkerMessageHandler } from 'pdfjs-dist/build/pdf.worker.mjs'

export interface RenderOutcome {
  pages: number
  ms: number
  /** The page of each requested id (outline entries, contents). */
  anchors: Record<string, number>
  layout: LayoutIssue[]
}

/** A PDF page drawn to a PNG (base64), for the agent tools pdf_render_page and render_page. */
export interface PageImage {
  png: string
  width: number
  height: number
  pages: number
}

declare global {
  interface Window {
    __pressRender: (html: string, sheets: Sheet[], ids?: string[]) => Promise<RenderOutcome>
    __pressRenderPdfPage: (base64: string | null, page: number, scale: number, maxSide?: number) => Promise<PageImage>
  }
}

let running: Promise<RenderOutcome> | null = null
/** The style elements Paged.js added for the pages on show; removed when the next layout starts. */
let shownStyles: Element[] = []

/**
 * Lays out a document in a fresh container and swaps it in when done, with only its own styles in the window.
 * Calls made while one runs wait for it.
 */
async function render(html: string, sheets: Sheet[], ids: string[] = []): Promise<RenderOutcome> {
  while (running) await running.catch(() => undefined)
  const job = (async () => {
    const shown = document.getElementById('pages')!
    // The last layout's styles go before this one starts: a rule that only they had (a style made bigger, then put
    // back with Undo) would otherwise still apply to these pages. The windows are hidden, so nobody sees the old
    // pages without them meanwhile.
    for (const el of shownStyles) el.remove()
    shownStyles = []
    const next = document.createElement('div')
    next.className = 'pages-next'
    next.style.cssText = 'position:absolute;left:0;top:0;visibility:hidden;'
    document.body.appendChild(next)
    const before = new Set(Array.from(document.head.children))
    try {
      const r = await paginate(html, sheets, next)
      const out: RenderOutcome = { pages: r.pages, ms: r.ms, anchors: pagesOf(next, ids), layout: layoutChecks(next) }
      shown.replaceChildren(...Array.from(next.childNodes))
      shownStyles = Array.from(document.head.children).filter((el) => !before.has(el))
      return out
    } catch (e) {
      for (const el of Array.from(document.head.children)) if (!before.has(el)) el.remove()
      throw e
    } finally {
      next.remove()
    }
  })()
  running = job
  try {
    return await job
  } finally {
    running = null
  }
}

window.__pressRender = render

/**
 * Lays out a Word document (store/words.ts pagedWord with `map`) and says where each page after the first starts.
 * Paragraphs carry `data-wpi` (their index), `data-wpo` (where their text starts in the document's paragraph, for one
 * split at a page break) and `data-wlen` (their text's length): a paragraph Paged.js split across pages continues with
 * the rest of its text, so the page starts that many characters in. Table rows carry `data-wri` (their index): a page
 * that starts with a whole row names it, so the editor moves the row, not the paragraph in its first cell.
 */
async function wordMap(html: string, sheets: Sheet[]): Promise<{ pages: number; starts: WordPageStart[] }> {
  const r = await render(html, sheets, [])
  const starts: WordPageStart[] = []
  document.querySelectorAll('#pages .pagedjs_page').forEach((p, i) => {
    if (i === 0) return
    const el = p.querySelector<HTMLElement>('.pagedjs_page_content [data-wpi]')
    if (!el) return
    const len = Number(el.dataset.wlen) || 0
    const cont = el.hasAttribute('data-split-from') ? Math.max(0, len - (el.textContent ?? '').length) : 0
    const start: WordPageStart = { page: i + 1, wpi: Number(el.dataset.wpi), offset: (Number(el.dataset.wpo) || 0) + cont }
    // A row Paged.js split (taller than a page) continues here: the page starts inside it, at the paragraph.
    const row = el.closest<HTMLElement>('tr[data-wri]')
    if (row && !row.hasAttribute('data-split-from')) start.row = Number(row.dataset.wri)
    starts.push(start)
  })
  // The pages are not shown in this window: let them go now rather than hold them until the next layout.
  document.getElementById('pages')?.replaceChildren()
  return { pages: r.pages, starts }
}

declare global {
  interface Window {
    __pressWordMap: typeof wordMap
  }
}
window.__pressWordMap = wordMap

// pdf.js runs its worker on this thread: nothing is fetched or started, and the window needs no worker permission.
;(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = { WorkerMessageHandler }

/** The long side of a rendered page, at most, in pixels. */
const MAX_SIDE = 1600

/** The PDF the last call handed over, kept open so that drawing many pages of one file reads it once. */
let openPdf: { task: ReturnType<typeof pdfjs.getDocument>; doc: Awaited<ReturnType<typeof pdfjs.getDocument>['promise']> } | null = null

async function pdfDocument(base64: string | null): Promise<NonNullable<typeof openPdf>['doc']> {
  if (base64 !== null) {
    await openPdf?.task.destroy()
    openPdf = null
    const task = pdfjs.getDocument({ data: Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)) })
    openPdf = { task, doc: await task.promise }
  }
  if (!openPdf) throw new Error('No PDF was given to draw.')
  return openPdf.doc
}

/**
 * Draws one page of a PDF (scale 1 is one pixel per point) to a PNG no longer than `maxSide` on its long side. The
 * bytes come as base64 the first time; null draws another page of the same PDF.
 */
async function renderPdfPage(base64: string | null, pageNumber: number, scale: number, maxSide = MAX_SIDE): Promise<PageImage> {
  const doc = await pdfDocument(base64)
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > doc.numPages) {
    throw new Error(`Page ${pageNumber} doesn't exist; the PDF has ${doc.numPages} page${doc.numPages === 1 ? '' : 's'}.`)
  }
  const page = await doc.getPage(pageNumber)
  const base = page.getViewport({ scale: 1 })
  const s = Math.min(scale > 0 ? scale : 1, maxSide / Math.max(base.width, base.height))
  const viewport = page.getViewport({ scale: s })
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.floor(viewport.width))
  canvas.height = Math.max(1, Math.floor(viewport.height))
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  await page.render({ canvasContext: ctx, canvas, viewport }).promise
  page.cleanup()
  return { png: canvas.toDataURL('image/png').split(',')[1], width: canvas.width, height: canvas.height, pages: doc.numPages }
}

window.__pressRenderPdfPage = renderPdfPage
