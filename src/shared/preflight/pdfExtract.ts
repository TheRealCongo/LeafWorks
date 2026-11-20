// Reads a PDF's text and filled rectangles into the shapes preflight/pdf.ts checks. pdfjs-dist's legacy build runs
// in Node without a worker thread: the worker's code is loaded into this thread, so nothing is fetched or spawned.
// Kept apart from pdf.ts so that the checks do not pull pdf.js into the renderer.

import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { WorkerMessageHandler } from 'pdfjs-dist/legacy/build/pdf.worker.mjs'
import type { PdfContent, PdfDocInfo, PdfRect, PdfTextItem } from './pdf'

export interface ExtractOptions {
  /** Folder of pdf.js's standard font files (`pdfjs-dist/standard_fonts`), for PDFs that don't embed their fonts. */
  standardFontDataUrl?: string
  /** Folder of pdf.js's CMaps, for PDFs with CJK text. */
  cMapUrl?: string
  /** Skip the filled rectangles (faster; the band check then can't see bands). Default false. */
  noRects?: boolean
}

type Matrix = number[]
type Rgb = [number, number, number]

// The path ops pdf.js 6 puts in a constructPath: 0 moveTo, 1 lineTo, 2 curveTo, 3 quadraticCurveTo, 4 closePath.
const MOVE_TO = 0
const LINE_TO = 1
const CLOSE = 4

/** pdf.js wants folder paths with forward slashes and a closing slash; Windows paths come with neither. */
function folder(path: string): string {
  const p = path.replace(/\\/g, '/')
  return p.endsWith('/') ? p : `${p}/`
}

function useMainThreadWorker(): void {
  const g = globalThis as { pdfjsWorker?: { WorkerMessageHandler: unknown } }
  if (!g.pdfjsWorker) g.pdfjsWorker = { WorkerMessageHandler }
}

function mul(a: Matrix, b: Matrix): Matrix {
  return pdfjs.Util.transform(a, b)
}

/** An axis-aligned rectangle from a path of 4 corners (or 5, closed back to the first), in device space. */
function rectOfPath(path: ArrayLike<number>, m: Matrix): { x: number; top: number; width: number; height: number } | null {
  const pts: [number, number][] = []
  for (let i = 0; i < path.length; ) {
    const op = path[i++]
    if (op === MOVE_TO || op === LINE_TO) {
      pts.push([path[i], path[i + 1]])
      i += 2
    } else if (op !== CLOSE) return null // a curve: not a rectangle
  }
  if (pts.length === 5 && pts[0][0] === pts[4][0] && pts[0][1] === pts[4][1]) pts.pop()
  if (pts.length !== 4) return null
  const dev = pts.map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]])
  const xs = dev.map((p) => p[0])
  const ys = dev.map((p) => p[1])
  const x0 = Math.min(...xs)
  const x1 = Math.max(...xs)
  const y0 = Math.min(...ys)
  const y1 = Math.max(...ys)
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-3
  if (!dev.every((p) => (near(p[0], x0) || near(p[0], x1)) && (near(p[1], y0) || near(p[1], y1)))) return null
  if (x1 - x0 <= 0 || y1 - y0 <= 0) return null
  return { x: x0, top: y0, width: x1 - x0, height: y1 - y0 }
}

function hexColor(v: unknown): Rgb | null {
  const m = typeof v === 'string' ? /^#([0-9a-f]{6})$/i.exec(v) : null
  if (!m) return null
  const n = parseInt(m[1], 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

/** The filled rectangles of a page: a walk over the operator list that keeps the transform and the fill color. */
function pageRects(list: { fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> }, base: Matrix, page: number): PdfRect[] {
  const { OPS } = pdfjs
  const fills = new Set<number>([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke])
  const colorOps = new Set<number>([OPS.setFillRGBColor, OPS.setFillGray, OPS.setFillCMYKColor, OPS.setFillColor])
  const out: PdfRect[] = []
  let ctm = base
  let fill: Rgb | null = [0, 0, 0]
  const stack: { ctm: Matrix; fill: Rgb | null }[] = []
  for (let i = 0; i < list.fnArray.length; i++) {
    const fn = list.fnArray[i]
    const args = list.argsArray[i] as unknown[] | null
    if (fn === OPS.save || fn === OPS.paintFormXObjectBegin) {
      stack.push({ ctm, fill })
      if (fn === OPS.paintFormXObjectBegin && Array.isArray(args) && Array.isArray(args[0])) ctm = mul(ctm, args[0] as Matrix)
    } else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) {
      const top = stack.pop()
      if (top) {
        ctm = top.ctm
        fill = top.fill
      }
    } else if (fn === OPS.transform && Array.isArray(args)) {
      ctm = mul(ctm, args as Matrix)
    } else if (colorOps.has(fn) && Array.isArray(args)) {
      fill = hexColor(args[0]) ?? null
    } else if (fn === OPS.constructPath && Array.isArray(args) && fills.has(args[0] as number)) {
      const data = args[1] as ArrayLike<number>[] | null
      const path = data?.[0]
      const r = path ? rectOfPath(path, ctm) : null
      if (r) out.push({ page, ...r, fill })
    }
  }
  return out
}

/** What the PDF says about its tagging, language and title. A reader that fails gives nothing, not a guess. */
async function readInfo(doc: pdfjs.PDFDocumentProxy): Promise<PdfDocInfo | undefined> {
  try {
    const meta = await doc.getMetadata()
    const info = meta.info as { Title?: unknown; Language?: unknown }
    const xmpTitle: unknown = meta.metadata?.get('dc:title')
    const title = [info.Title, xmpTitle].find((t): t is string => typeof t === 'string' && t.trim() !== '') ?? null
    // pdf.js hands these back as Maps; older shapes were plain objects.
    const prefs: unknown = await doc.getViewerPreferences()
    const display = prefs instanceof Map && prefs.has('DisplayDocTitle') ? prefs.get('DisplayDocTitle') === true : null
    const mark: unknown = await doc.getMarkInfo()
    const marked = mark instanceof Map ? mark.get('Marked') === true : (mark as { Marked?: unknown } | null)?.Marked === true
    let tree: unknown = null
    try {
      tree = await (await doc.getPage(1)).getStructTree()
    } catch {
      // No structure tree to read.
    }
    return { tagged: marked || tree !== null, language: typeof info.Language === 'string' && info.Language ? info.Language : null, title, displayDocTitle: display }
  } catch {
    return undefined
  }
}

/** Text runs and filled rectangles of every page, in the coordinates preflight/pdf.ts expects. */
export async function extractPdfContent(bytes: Uint8Array, opts: ExtractOptions = {}): Promise<PdfContent> {
  useMainThreadWorker()
  // pdf.js may take over the array it is given, so it gets a copy.
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: false,
    verbosity: 0,
    ...(opts.standardFontDataUrl ? { standardFontDataUrl: folder(opts.standardFontDataUrl) } : {}),
    ...(opts.cMapUrl ? { cMapUrl: folder(opts.cMapUrl), cMapPacked: true } : {})
  })
  try {
    const doc = await task.promise
    const content: PdfContent = { pages: [], items: [] }
    const rects: PdfRect[] = []
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      const viewport = page.getViewport({ scale: 1 })
      content.pages.push({ width: viewport.width, height: viewport.height })
      const text = await page.getTextContent()
      for (const item of text.items) {
        if (!('str' in item) || item.str === '') continue
        // Device space: x to the right, y down, so the baseline's y is its distance from the top of the page.
        const t = mul(viewport.transform, item.transform)
        if (!t.every(Number.isFinite)) continue
        const size = Math.hypot(t[2], t[3])
        const descent = text.styles[item.fontName]?.descent
        const d = typeof descent === 'number' && descent < 0 && descent > -0.5 ? descent : -0.21
        const run: PdfTextItem = { str: item.str, x: t[4], top: t[5] - size * (1 + d), size, page: n, width: item.width }
        content.items.push(run)
      }
      if (!opts.noRects) {
        try {
          rects.push(...pageRects(await page.getOperatorList(), viewport.transform, n))
        } catch {
          // A page whose drawing can't be read has no rectangles; its text is still checked.
        }
      }
      page.cleanup()
    }
    if (!opts.noRects) content.rects = rects
    const info = await readInfo(doc)
    if (info) content.info = info
    return content
  } finally {
    await task.destroy()
  }
}
