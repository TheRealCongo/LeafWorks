// Reading text out of a PDF with pdf.js: the text of each page, the pieces of text with their positions, where the
// pictures are, and where a quoted sentence sits on a page.

import type { PDFPageProxy } from 'pdfjs-dist'
import { PdfError } from './errors'
import { resolvePages } from './pageRanges'
import { withPdfJs, type OpenOptions, type PdfJs } from './pdfjs'
import type { PageSpec, Rect } from './types'

/** One run of text as pdf.js reports it. Positions are PDF points from the bottom-left of the page. */
export interface TextItem {
  str: string
  /** Left end of the baseline. */
  x: number
  /** Baseline height above the bottom of the page. */
  y: number
  /** Width of the run. Left out, it is taken as half the font size for each character. */
  w?: number
  /** Font size. */
  size: number
  /** True when the font's name says bold. Left out when fonts weren't read. */
  bold?: boolean
  /** True when the font's name says italic or oblique (read with `bold`); left out otherwise. */
  italic?: boolean
  /** From 1. */
  page: number
}

export interface PageText {
  page: number
  text: string
}

export interface ExtractOptions extends OpenOptions {
  /** Which pages to read. Default: all. */
  pages?: PageSpec
  /** Also read each font's name to tell which runs are bold. Slower; toDoc needs it. */
  bold?: boolean
}

/** How wide a run is: as reported, or a guess from its length and size. */
export const widthOf = (it: TextItem): number => it.w ?? it.str.length * it.size * 0.5

/** Where a picture sits on a page, in the same points as TextItem. */
export interface ImageBox extends Rect {
  page: number
}

type RawItem = { str: string; transform: number[]; width: number; height: number; fontName: string; hasEOL: boolean }

const BOLD_FONT = /bold|black|heavy|demi/i
const ITALIC_FONT = /italic|oblique/i

async function eachPage(
  bytes: Uint8Array,
  opts: ExtractOptions,
  fn: (page: PDFPageProxy, n: number, lib: PdfJs) => Promise<void>
): Promise<void> {
  await withPdfJs(bytes, { ...opts, fonts: opts.fonts ?? opts.bold }, async (doc, lib) => {
    const every = Array.from({ length: doc.numPages }, (_, i) => i + 1)
    const wanted = opts.pages === undefined ? every : resolvePages(opts.pages, doc.numPages)
    for (const n of wanted) {
      let page: PDFPageProxy
      try {
        page = await doc.getPage(n)
      } catch {
        continue // one damaged page shouldn't stop the others
      }
      try {
        await fn(page, n, lib)
      } catch (e) {
        if (e instanceof PdfError) throw e
      } finally {
        page.cleanup()
      }
    }
  })
}

const rawItems = (content: { items: unknown[] }): RawItem[] =>
  content.items.filter((i): i is RawItem => typeof (i as RawItem).str === 'string' && Array.isArray((i as RawItem).transform))

/** The text of each page, with a line break where the page breaks its lines. Pages with no text give ''. */
export async function extractText(bytes: Uint8Array, opts: ExtractOptions = {}): Promise<PageText[]> {
  const out: PageText[] = []
  await eachPage(bytes, opts, async (page, n) => {
    let text = ''
    for (const it of rawItems(await page.getTextContent())) text += it.str + (it.hasEOL ? '\n' : '')
    const lines = text.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim())
    out.push({ page: n, text: lines.join('\n').trim() })
  })
  return out
}

/** Every run of text on the pages, in reading order as the file gives it, with position, size and boldness. */
export async function extractItems(bytes: Uint8Array, opts: ExtractOptions = {}): Promise<TextItem[]> {
  const out: TextItem[] = []
  // Font ids stay the same through one open file, so what a page tells us about a font holds for the next page.
  const boldFont = new Map<string, boolean>()
  const italicFont = new Map<string, boolean>()
  await eachPage(bytes, opts, async (page, n) => {
    const items = rawItems(await page.getTextContent())
    if (opts.bold) {
      const unseen = items.filter((i) => i.str.trim() && !boldFont.has(i.fontName))
      if (unseen.length > 0) {
        await page.getOperatorList() // this is what makes pdf.js hand over the page's fonts
        for (const i of unseen) {
          type Font = { name?: string; bold?: boolean; italic?: boolean }
          const font = page.commonObjs.has(i.fontName) ? (page.commonObjs.get(i.fontName) as Font) : null
          boldFont.set(i.fontName, font ? font.bold === true || BOLD_FONT.test(font.name ?? '') : false)
          italicFont.set(i.fontName, font ? font.italic === true || ITALIC_FONT.test(font.name ?? '') : false)
        }
      }
    }
    for (const it of items) {
      if (it.str === '') continue
      const [a, b, , , x, y] = it.transform
      const item: TextItem = { str: it.str, x, y, w: it.width, size: Math.hypot(a, b) || it.height, page: n }
      if (opts.bold) item.bold = boldFont.get(it.fontName) ?? false
      if (opts.bold && italicFont.get(it.fontName)) item.italic = true
      out.push(item)
    }
  })
  return out
}

// ---------------------------------------------------------------- page boxes

/** A page's visible box in the same points as TextItem, and the file's title. */
export interface PageBox {
  page: number
  x0: number
  y0: number
  x1: number
  y1: number
}

/** The visible box of every page, in the points of `TextItem`, and the title from the file's information. */
export async function readLayout(bytes: Uint8Array, opts: OpenOptions = {}): Promise<{ boxes: PageBox[]; title?: string }> {
  return withPdfJs(bytes, opts, async (doc) => {
    const boxes: PageBox[] = []
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      const [x0, y0, x1, y1] = page.view
      boxes.push({ page: n, x0, y0, x1, y1 })
      page.cleanup()
    }
    const info = ((await doc.getMetadata().catch(() => null))?.info ?? {}) as { Title?: unknown }
    const title = typeof info.Title === 'string' ? info.Title.trim() : ''
    return title ? { boxes, title } : { boxes }
  })
}

type Matrix = [number, number, number, number, number, number]

/** First `m`, then `c`: the matrix that does both to a point. */
const compose = (m: Matrix, c: Matrix): Matrix => [
  m[0] * c[0] + m[1] * c[2],
  m[0] * c[1] + m[1] * c[3],
  m[2] * c[0] + m[3] * c[2],
  m[2] * c[1] + m[3] * c[3],
  m[4] * c[0] + m[5] * c[2] + c[4],
  m[4] * c[1] + m[5] * c[3] + c[5]
]

/**
 * Where pictures are drawn, found by following the page's drawing commands and the transforms in force at each
 * picture. Specks under 8 points on both sides (bullets, rules) are ignored.
 */
export async function findImages(bytes: Uint8Array, opts: ExtractOptions = {}): Promise<ImageBox[]> {
  const out: ImageBox[] = []
  await eachPage(bytes, opts, async (page, n, lib) => {
    const { OPS } = lib
    const list = await page.getOperatorList({ annotationMode: lib.AnnotationMode.DISABLE })
    let ctm: Matrix = [1, 0, 0, 1, 0, 0]
    const saved: Matrix[] = []
    const forms: Matrix[] = []
    for (let i = 0; i < list.fnArray.length; i++) {
      const fn = list.fnArray[i]
      const args = list.argsArray[i] as unknown
      if (fn === OPS.save) saved.push(ctm)
      else if (fn === OPS.restore) ctm = saved.pop() ?? ctm
      else if (fn === OPS.transform) ctm = compose(args as Matrix, ctm)
      else if (fn === OPS.paintFormXObjectBegin) {
        forms.push(ctm)
        const m = (args as (Matrix | null)[])[0]
        if (m) ctm = compose(m, ctm)
      } else if (fn === OPS.paintFormXObjectEnd) ctm = forms.pop() ?? ctm
      else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) {
        const xs = [ctm[4], ctm[4] + ctm[0], ctm[4] + ctm[2], ctm[4] + ctm[0] + ctm[2]]
        const ys = [ctm[5], ctm[5] + ctm[1], ctm[5] + ctm[3], ctm[5] + ctm[1] + ctm[3]]
        const [x0, y0] = [Math.min(...xs), Math.min(...ys)]
        const box = { x: x0, y: y0, w: Math.max(...xs) - x0, h: Math.max(...ys) - y0 }
        if (box.w >= 8 || box.h >= 8) out.push({ page: n, ...box })
      }
    }
  })
  return out
}

// ---------------------------------------------------------------- finding a quotation

export interface QuoteHit {
  page: number
  /** One rectangle per line the quotation covers. */
  rects: Rect[]
}

interface Piece {
  /** The item this character came from, or -1 for the space we put between lines. */
  item: number
  at: number
  ch: string
}

/** The page's text as one string, whitespace collapsed to single spaces, remembering where each character came from. */
function flatten(items: TextItem[]): Piece[] {
  const out: Piece[] = []
  const push = (item: number, at: number, ch: string): void => {
    if (/\s/.test(ch)) {
      if (out.length === 0 || out[out.length - 1].ch === ' ') return
      ch = ' '
    }
    out.push({ item, at, ch })
  }
  items.forEach((it, i) => {
    const prev = items[i - 1]
    if (prev && Math.abs(prev.y - it.y) > 0.4 * Math.min(prev.size, it.size)) push(-1, 0, ' ')
    for (let k = 0; k < it.str.length; k++) push(i, k, it.str[k])
  })
  return out
}

// Helvetica's character widths (1/1000 em) for the printable ASCII characters, from space (32) to tilde (126).
const HELVETICA = (
  '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 ' +
  '1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 ' +
  '333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584'
)
  .split(' ')
  .map(Number)

/** How wide a character is, relative to the others. pdf.js gives one width for a whole run, so it is shared out by these. */
const weight = (ch: string): number => {
  const code = ch.charCodeAt(0)
  if (code >= 32 && code <= 126) return HELVETICA[code - 32]
  return code >= 0x2e80 ? 1000 : 556
}

/** The x positions of the edges of the characters [a, b] of an item's text, sharing out its width by character weight. */
export function span(it: TextItem, a: number, b: number): { x0: number; x1: number } {
  const width = widthOf(it) || it.str.length * it.size * 0.5
  const weights = [...it.str].map(weight)
  const total = weights.reduce((sum, w) => sum + w, 0) || 1
  const before = weights.slice(0, a).reduce((sum, w) => sum + w, 0)
  const through = weights.slice(0, b + 1).reduce((sum, w) => sum + w, 0)
  return { x0: it.x + (width * before) / total, x1: it.x + (width * through) / total }
}

/** The rectangles covering the characters [from, to) of the flattened page. */
function rectsFor(items: TextItem[], pieces: Piece[], from: number, to: number, pad: number): Rect[] {
  const spans = new Map<number, { a: number; b: number }>()
  for (let p = from; p < to; p++) {
    const { item, at } = pieces[p]
    if (item < 0) continue
    const s = spans.get(item)
    if (s) s.b = at
    else spans.set(item, { a: at, b: at })
  }
  const lines: { x0: number; x1: number; y: number; size: number }[] = []
  for (const [i, s] of [...spans].sort((l, r) => l[0] - r[0])) {
    const it = items[i]
    const { x0, x1 } = span(it, s.a, s.b)
    const line = lines.find((l) => Math.abs(l.y - it.y) < 0.4 * it.size)
    if (line) {
      line.x0 = Math.min(line.x0, x0)
      line.x1 = Math.max(line.x1, x1)
      line.size = Math.max(line.size, it.size)
    } else lines.push({ x0, x1, y: it.y, size: it.size })
  }
  return lines.map((l) => ({ x: l.x0 - pad, y: l.y - 0.22 * l.size, w: l.x1 - l.x0 + 2 * pad, h: 1.1 * l.size }))
}

/**
 * Finds `quote` in the text (all pages, or only `page`). Whitespace differences and line breaks don't matter. A
 * match with the same letters in the same case is looked for first; if there is none, case is ignored.
 * Matches don't overlap and come in page order.
 *
 * The boxes are close, not exact: pdf.js reports the width of a whole run, and the position of a character inside
 * it is worked out from Helvetica's proportions. `pad` widens each box on both ends (in points) to allow for that.
 */
export function findQuote(items: TextItem[], quote: string, page?: number, pad = 0.5): QuoteHit[] {
  const q = quote.replace(/\s+/g, ' ').trim()
  if (!q) return []
  const pages = [...new Set(items.map((i) => i.page))].sort((a, b) => a - b).filter((p) => page === undefined || p === page)
  const hits: QuoteHit[] = []
  for (const mode of ['exact', 'loose'] as const) {
    for (const p of pages) {
      const on = items.filter((i) => i.page === p && i.str !== '')
      const pieces = flatten(on)
      const text = pieces.map((x) => x.ch).join('')
      const hay = mode === 'exact' ? text : text.toLowerCase()
      const needle = mode === 'exact' ? q : q.toLowerCase()
      for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
        hits.push({ page: p, rects: rectsFor(on, pieces, at, at + needle.length, pad) })
      }
    }
    if (hits.length > 0) break
  }
  return hits
}
