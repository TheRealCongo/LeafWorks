// Annotations written as standard PDF dictionaries, so any reader shows them: highlights (/Highlight with
// QuadPoints), notes (/Text), free text (/FreeText with /DA) and redaction marks (/Redact). Each one carries an
// appearance stream, because not every reader draws these types without one.
//
// A target is a `quote` (found through the text positions from text.ts) or a `rect` on a `page`. Rectangles are in
// page points from the bottom-left of the page (see Rect).

import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFPage, PDFRef, PDFString, StandardFonts } from 'pdf-lib'
import type { PDFFont, PDFObject } from 'pdf-lib'
import { PdfError } from './errors'
import { annotationDicts, displaySize, loadPdf, subtypeOf } from './load'
import { noSuchPage } from './pageRanges'
import { pruneUnreachable } from './prune'
import { shortDate } from './stamp'
import { extractItems, findQuote, type QuoteHit, type TextItem } from './text'
import type { Rect, RedactionMark } from './types'
import { pdfSafe, wrapText } from './winAnsi'

export type AnnotationKind = 'highlight' | 'underline' | 'strike' | 'note' | 'free_text' | 'ink' | 'stamp' | 'shape'
/** The shapes a `shape` annotation can be. */
export type ShapeKind = 'square' | 'circle' | 'cloud' | 'line' | 'arrow'

export interface AnnotationItem {
  kind: AnnotationKind
  /** From 1. Needed with `rect`; with `quote` it limits the search to that page. */
  page?: number
  /** Text to find in the PDF. */
  quote?: string
  /** Which match when the quote appears more than once (from 1), or 'all'. */
  occurrence?: number | 'all'
  rect?: Rect
  /** Several boxes for one mark, such as the lines of a selection. With `page`; used instead of `rect`. */
  rects?: Rect[]
  /** The comment (note, free text) or an optional comment on a highlight. */
  text?: string
  /**
   * A name (yellow, green, blue, pink, orange, red, purple, black, white, gray) or #RRGGBB. Free text uses it
   * for the letters.
   */
  color?: string
  /** Ink: the strokes, each a list of points in page points. Needs `page`. */
  strokes?: { x: number; y: number }[][]
  /** Ink and shapes: the line width in points. Default 2. */
  width?: number
  /** Shape: which one. A box shape takes `rect`; a line or an arrow takes `from` and `to` (the arrow points at `to`). Needs `page`. */
  shape?: ShapeKind
  from?: { x: number; y: number }
  to?: { x: number; y: number }
  /** Stamp: its words (APPROVED, REVIEWED, DRAFT, NOT APPROVED). A stamp with no label needs `image`. Needs `page` and `rect`. */
  label?: string
  /** Stamp: a PNG or JPG to place in the rect instead of words. */
  image?: Uint8Array
  /** Stamp: the date line under the words. Default today. */
  date?: string
}

export interface RedactionItem {
  page?: number
  quote?: string
  occurrence?: number | 'all'
  rect?: Rect
  /** Several boxes for one mark. With `page`; used instead of `rect`. */
  rects?: Rect[]
  /** Why this is marked. */
  reason: string
}

export interface AnnotateOptions {
  /** Shown as the annotation's author (the person's name, or the agent's). */
  author: string
}

type Rgb = [number, number, number]
const isPng = (b: Uint8Array): boolean => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
type Literal = Parameters<PDFDocument['context']['stream']>[1] & object

const NAMED: Record<string, Rgb> = {
  yellow: [1, 0.92, 0.23],
  green: [0.55, 0.9, 0.45],
  blue: [0.5, 0.75, 1],
  pink: [1, 0.6, 0.8],
  orange: [1, 0.7, 0.3],
  red: [0.9, 0.2, 0.2],
  purple: [0.75, 0.6, 1],
  black: [0, 0, 0],
  white: [1, 1, 1],
  gray: [0.5, 0.5, 0.5],
  grey: [0.5, 0.5, 0.5]
}

function parseColor(color: string | undefined, fallback: Rgb): Rgb {
  if (color === undefined || color === '') return fallback
  const named = NAMED[color.trim().toLowerCase()]
  if (named) return named
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())
  if (m) {
    const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1]
    return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Rgb
  }
  throw new PdfError('input', `"${color}" isn't a color; use a name like yellow or a code like #FFEB3B.`)
}

/** The colour a stamp's words get when none is chosen. */
const STAMP_COLORS: Record<string, Rgb> = {
  APPROVED: [0.1, 0.5, 0.2],
  REVIEWED: [0.15, 0.4, 0.75],
  DRAFT: [0.4, 0.4, 0.4],
  'NOT APPROVED': [0.75, 0.15, 0.15]
}

const num = (n: number): string => String(Math.round(n * 1000) / 1000)
const rgbOps = (c: Rgb, op: 'rg' | 'RG'): string => `${c.map(num).join(' ')} ${op}`

// ---------------------------------------------------------------- finding the targets

interface Target {
  page: number
  /** A quote gives one rect per line; a rect gives one. */
  rects: Rect[]
}

const quoteLabel = (q: string): string => `"${q.length > 40 ? `${q.slice(0, 40)}...` : q}"`

function chooseHits(item: { quote?: string; page?: number; occurrence?: number | 'all' }, hits: QuoteHit[]): QuoteHit[] {
  const q = quoteLabel(item.quote as string)
  if (hits.length === 0) {
    const where = item.page ? `on page ${item.page}` : 'in the PDF'
    throw new PdfError('input', `${q} isn't ${where}; check the spelling, or give a page and rect.`)
  }
  if (item.occurrence === 'all') return hits
  if (item.occurrence === undefined) {
    if (hits.length > 1) {
      const range = `(1-${hits.length}) or "all", or give a page`
      throw new PdfError('input', `Quote ${q} appears ${hits.length} times; add "occurrence" ${range}.`)
    }
    return hits
  }
  if (!Number.isInteger(item.occurrence) || item.occurrence < 1 || item.occurrence > hits.length) {
    const times = `${hits.length} time${hits.length === 1 ? '' : 's'}`
    throw new PdfError('input', `Quote ${q} appears ${times}; use an occurrence from 1 to ${hits.length}.`)
  }
  return [hits[item.occurrence - 1]]
}

async function resolveTargets(
  bytes: Uint8Array,
  doc: PDFDocument,
  items: { quote?: string; page?: number; occurrence?: number | 'all'; rect?: Rect; rects?: Rect[] }[],
  pad: number
): Promise<Target[][]> {
  const count = doc.getPageCount()
  for (const it of items) {
    if (it.page !== undefined && (!Number.isInteger(it.page) || it.page < 1 || it.page > count)) throw noSuchPage(it.page, count)
  }
  // Read the text once, for just the pages the quotes need.
  const quoted = items.filter((i) => i.quote)
  let text: TextItem[] = []
  if (quoted.length > 0) {
    const pages = quoted.every((i) => i.page !== undefined) ? [...new Set(quoted.map((i) => i.page as number))] : undefined
    text = await extractItems(bytes, { pages })
  }
  return items.map((it) => {
    if (it.quote) return chooseHits(it, findQuote(text, it.quote, it.page, pad)).map((h) => ({ page: h.page, rects: h.rects }))
    if (it.rects && it.rects.length > 0) {
      if (it.page === undefined) throw new PdfError('input', 'Give the page for an annotation that uses rects.')
      for (const r of it.rects) {
        if (![r.x, r.y, r.w, r.h].every(Number.isFinite) || !(r.w > 0 && r.h > 0)) throw new PdfError('input', 'A rect needs a width and a height above zero.')
      }
      return [{ page: it.page, rects: it.rects }]
    }
    if (it.rect) {
      const r = it.rect
      if (it.page === undefined) throw new PdfError('input', 'Give the page for an annotation that uses a rect.')
      if (![r.x, r.y, r.w, r.h].every(Number.isFinite) || !(r.w > 0 && r.h > 0)) {
        throw new PdfError('input', 'A rect needs a width and a height above zero.')
      }
      return [{ page: it.page, rects: [r] }]
    }
    if (it.page !== undefined) return [{ page: it.page, rects: [] }]
    throw new PdfError('input', 'Each item needs a quote, or a page and a rect.')
  })
}

// ---------------------------------------------------------------- building annotations

const bounds = (rects: Rect[]): Rect => {
  const x0 = Math.min(...rects.map((r) => r.x))
  const y0 = Math.min(...rects.map((r) => r.y))
  return { x: x0, y: y0, w: Math.max(...rects.map((r) => r.x + r.w)) - x0, h: Math.max(...rects.map((r) => r.y + r.h)) - y0 }
}

const box = (r: Rect): number[] => [r.x, r.y, r.x + r.w, r.y + r.h]

/** QuadPoints for one rect: top-left, top-right, bottom-left, bottom-right, as Acrobat writes them. */
const quad = (r: Rect): number[] => [r.x, r.y + r.h, r.x + r.w, r.y + r.h, r.x, r.y, r.x + r.w, r.y]

/** The same rect as a path in the order that draws a rectangle (top-left, top-right, bottom-right, bottom-left). */
const quadPath = (r: Rect): string => {
  const [x0, y0, x1, y1] = [r.x, r.y, r.x + r.w, r.y + r.h].map(num)
  return `${x0} ${y1} m ${x1} ${y1} l ${x1} ${y0} l ${x0} ${y0} l h`
}

class Writer {
  constructor(
    readonly doc: PDFDocument,
    readonly author: string
  ) {}

  /** A form XObject used as an appearance. `bbox` is in the page's coordinates, so the matrix is the identity. */
  appearance(bbox: number[], content: string, resources: Literal = {}): PDFRef {
    const stream = this.doc.context.stream(content, {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: bbox,
      Resources: resources
    })
    return this.doc.context.register(stream)
  }

  add(page: PDFPage, entries: Record<string, unknown>, text: string | undefined, appearance: PDFRef): void {
    const dict = this.doc.context.obj({
      Type: 'Annot',
      F: 4,
      T: PDFHexString.fromText(this.author),
      M: PDFString.fromDate(new Date()),
      AP: { N: appearance },
      ...entries
    })
    if (text) dict.set(PDFName.of('Contents'), PDFHexString.fromText(text))
    page.node.addAnnot(this.doc.context.register(dict))
  }

  highlight(page: PDFPage, rects: Rect[], text: string | undefined, color: Rgb): void {
    const outer = bounds(rects)
    const content = `/GS0 gs ${rgbOps(color, 'rg')} ${rects.map(quadPath).join(' ')} f`
    const ap = this.appearance(box(outer), content, { ExtGState: { GS0: { Type: 'ExtGState', BM: 'Multiply' } } })
    this.add(page, { Subtype: 'Highlight', Rect: box(outer), QuadPoints: rects.flatMap(quad), C: color }, text, ap)
  }

  underline(page: PDFPage, rects: Rect[], text: string | undefined, color: Rgb): void {
    this.line('Underline', page, rects, text, color, (r) => r.y + 0.8)
  }

  strike(page: PDFPage, rects: Rect[], text: string | undefined, color: Rgb): void {
    this.line('StrikeOut', page, rects, text, color, (r) => r.y + r.h / 2)
  }

  /** Underline and strike-through: a rule under or through each box, with the quad points readers use. */
  private line(subtype: string, page: PDFPage, rects: Rect[], text: string | undefined, color: Rgb, at: (r: Rect) => number): void {
    const outer = bounds(rects)
    const rules = rects.map((r) => `${num(r.x)} ${num(at(r))} m ${num(r.x + r.w)} ${num(at(r))} l S`).join(' ')
    const ap = this.appearance(box(outer), `${rgbOps(color, 'RG')} 1 w ${rules}`)
    this.add(page, { Subtype: subtype, Rect: box(outer), QuadPoints: rects.flatMap(quad), C: color }, text, ap)
  }

  ink(page: PDFPage, strokes: { x: number; y: number }[][], width: number, text: string | undefined, color: Rgb): void {
    const points = strokes.flat()
    const pad = width / 2 + 1
    const outer = bounds(points.map((p) => ({ x: p.x - pad, y: p.y - pad, w: 2 * pad, h: 2 * pad })))
    const paths = strokes
      .map((s) => s.map((p, i) => `${num(p.x)} ${num(p.y)} ${i === 0 ? 'm' : 'l'}`).join(' ') + (s.length === 1 ? ` ${num(s[0].x + 0.01)} ${num(s[0].y)} l` : ''))
      .join(' ')
    const content = `${rgbOps(color, 'RG')} ${num(width)} w 1 J 1 j ${paths} S`
    const entries = {
      Subtype: 'Ink',
      Rect: box(outer),
      InkList: strokes.map((s) => s.flatMap((p) => [p.x, p.y])),
      C: color,
      BS: { W: width }
    }
    this.add(page, entries, text, this.appearance(box(outer), content))
  }

  /**
   * A shape: a rectangle (Square), an oval (Circle), a cloud (a Square with the cloudy border effect), a line, or an
   * arrow (a Line with an open arrow at its end). `a` and `b` are the corners of a box, or the ends of a line.
   */
  shape(page: PDFPage, kind: ShapeKind, a: { x: number; y: number }, b: { x: number; y: number }, width: number, text: string | undefined, color: Rgb): void {
    const pad = width / 2 + (kind === 'arrow' ? width * 4 + 6 : kind === 'cloud' ? 6 : 1)
    const x0 = Math.min(a.x, b.x)
    const y0 = Math.min(a.y, b.y)
    const x1 = Math.max(a.x, b.x)
    const y1 = Math.max(a.y, b.y)
    const outer = { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad }
    const stroke = `${rgbOps(color, 'RG')} ${num(width)} w 1 J 1 j`
    if (kind === 'line' || kind === 'arrow') {
      let path = `${num(a.x)} ${num(a.y)} m ${num(b.x)} ${num(b.y)} l`
      if (kind === 'arrow') {
        // Two short strokes back from the tip, 30 degrees either side of the line.
        const ang = Math.atan2(b.y - a.y, b.x - a.x)
        const len = width * 4 + 6
        for (const turn of [Math.PI - Math.PI / 6, Math.PI + Math.PI / 6]) path += ` ${num(b.x)} ${num(b.y)} m ${num(b.x + len * Math.cos(ang + turn))} ${num(b.y + len * Math.sin(ang + turn))} l`
      }
      const entries = { Subtype: 'Line', Rect: box(outer), L: [a.x, a.y, b.x, b.y], LE: [PDFName.of('None'), PDFName.of(kind === 'arrow' ? 'OpenArrow' : 'None')], C: color, BS: { W: width } }
      this.add(page, entries, text, this.appearance(box(outer), `${stroke} ${path} S`))
      return
    }
    const inner = [x0 + width / 2, y0 + width / 2, x1 - width / 2, y1 - width / 2]
    let path: string
    if (kind === 'circle') {
      // An ellipse from four Bezier curves (k = 0.5523 of each radius).
      const [cx, cy, rx, ry] = [(inner[0] + inner[2]) / 2, (inner[1] + inner[3]) / 2, (inner[2] - inner[0]) / 2, (inner[3] - inner[1]) / 2]
      const k = 0.5523
      path = `${num(cx + rx)} ${num(cy)} m ${num(cx + rx)} ${num(cy + k * ry)} ${num(cx + k * rx)} ${num(cy + ry)} ${num(cx)} ${num(cy + ry)} c ${num(cx - k * rx)} ${num(cy + ry)} ${num(cx - rx)} ${num(cy + k * ry)} ${num(cx - rx)} ${num(cy)} c ${num(cx - rx)} ${num(cy - k * ry)} ${num(cx - k * rx)} ${num(cy - ry)} ${num(cx)} ${num(cy - ry)} c ${num(cx + k * rx)} ${num(cy - ry)} ${num(cx + rx)} ${num(cy - k * ry)} ${num(cx + rx)} ${num(cy)} c h`
    } else if (kind === 'cloud') {
      // Scallops: half-circle bumps along each side, going round the box.
      const corners = [[inner[0], inner[1]], [inner[2], inner[1]], [inner[2], inner[3]], [inner[0], inner[3]]]
      path = `${num(corners[0][0])} ${num(corners[0][1])} m`
      for (let s = 0; s < 4; s++) {
        const [sx, sy] = corners[s]
        const [ex, ey] = corners[(s + 1) % 4]
        const lenS = Math.hypot(ex - sx, ey - sy)
        const n = Math.max(1, Math.round(lenS / 14))
        const [dx, dy] = [(ex - sx) / n, (ey - sy) / n]
        // Outward normal for a box drawn anticlockwise from its bottom-left corner.
        const [ox, oy] = [dy / Math.hypot(dx, dy || 1e-9), -dx / Math.hypot(dx || 1e-9, dy)]
        for (let i = 0; i < n; i++) {
          const [px, py] = [sx + dx * i, sy + dy * i]
          const bulge = Math.hypot(dx, dy) * 0.66
          path += ` ${num(px + ox * bulge)} ${num(py + oy * bulge)} ${num(px + dx + ox * bulge)} ${num(py + dy + oy * bulge)} ${num(px + dx)} ${num(py + dy)} c`
        }
      }
      path += ' h'
    } else path = `${num(inner[0])} ${num(inner[1])} ${num(inner[2] - inner[0])} ${num(inner[3] - inner[1])} re`
    const entries: Record<string, unknown> = { Subtype: kind === 'circle' ? 'Circle' : 'Square', Rect: box(outer), C: color, BS: { W: width } }
    if (kind === 'cloud') entries.BE = { S: PDFName.of('C'), I: 1 }
    this.add(page, entries, text, this.appearance(box(outer), `${stroke} ${path} S`))
  }

  /** A stamp of words (a box, the label, and the author and date under it) or of a picture. */
  async stamp(page: PDFPage, rect: Rect, item: { label?: string; image?: Uint8Array; date: string; color: Rgb }): Promise<void> {
    if (item.image) {
      const image = isPng(item.image) ? await this.doc.embedPng(item.image) : await this.doc.embedJpg(item.image)
      const scale = Math.min(rect.w / image.width, rect.h / image.height)
      const w = image.width * scale
      const h = image.height * scale
      const x = rect.x + (rect.w - w) / 2
      const y = rect.y + (rect.h - h) / 2
      const content = `q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(y)} cm /Im0 Do Q`
      const ap = this.appearance(box(rect), content, { XObject: { Im0: image.ref } })
      this.add(page, { Subtype: 'Stamp', Rect: box(rect), Name: 'LeafWorks' }, item.label, ap)
      return
    }
    const bold = await this.doc.embedFont(StandardFonts.HelveticaBold)
    const label = pdfSafe(item.label ?? '').toUpperCase()
    const dateLine = pdfSafe(`${this.author}, ${item.date}`)
    const inner = rect.w - 14
    const big = Math.max(6, Math.min(rect.h * 0.42, inner / Math.max(1, bold.widthOfTextAtSize(label, 1))))
    const small = Math.max(4, Math.min(8, big * 0.45, inner / Math.max(1, bold.widthOfTextAtSize(dateLine, 1))))
    const bigW = bold.widthOfTextAtSize(label, big)
    const smallW = bold.widthOfTextAtSize(dateLine, small)
    const block = big + 3 + small
    const top = rect.y + (rect.h + block) / 2
    const labelY = top - big * 0.8
    const dateY = labelY - 3 - small
    const text = (t: string, size: number, x: number, y: number): string => `BT /HelvB ${num(size)} Tf ${num(x)} ${num(y)} Td ${bold.encodeText(t).toString()} Tj ET`
    const content = [
      `${rgbOps(item.color, 'RG')} 2 w ${num(rect.x + 1)} ${num(rect.y + 1)} ${num(rect.w - 2)} ${num(rect.h - 2)} re S`,
      rgbOps(item.color, 'rg'),
      text(label, big, rect.x + (rect.w - bigW) / 2, labelY),
      text(dateLine, small, rect.x + (rect.w - smallW) / 2, dateY)
    ].join(' ')
    const ap = this.appearance(box(rect), content, { Font: { HelvB: bold.ref } })
    this.add(page, { Subtype: 'Stamp', Rect: box(rect), Name: 'LeafWorks' }, item.label, ap)
  }

  note(page: PDFPage, at: { x: number; y: number }, text: string, color: Rgb): void {
    const r: Rect = { x: at.x, y: at.y - 18, w: 18, h: 18 }
    // Three short lines, like a page of writing.
    const rule = (dy: number, to: number): string => `${num(r.x + 4)} ${num(r.y + dy)} m ${num(r.x + to)} ${num(r.y + dy)} l`
    const rules = [rule(13, 14), rule(9.5, 14), rule(6, 10)].join(' ')
    const content = [
      `${rgbOps(color, 'rg')} 0.25 0.25 0.25 RG 0.8 w ${num(r.x + 1)} ${num(r.y + 1)} 16 16 re B`,
      `0.25 g 0.8 w ${rules} S`
    ].join(' ')
    const entries = { Subtype: 'Text', Name: 'Comment', Rect: box(r), Open: false, C: color, F: 28 }
    this.add(page, entries, text, this.appearance(box(r), content))
  }

  async freeText(page: PDFPage, rect: Rect, text: string, color: Rgb, font: PDFFont): Promise<void> {
    const size = 12
    const safe = pdfSafe(text)
    const lines = wrapText(safe, rect.w - 4, (s) => font.widthOfTextAtSize(s, size))
    const shown = lines.map((l, i) => `${i === 0 ? '' : `0 ${-size - 2} Td `}${font.encodeText(l).toString()} Tj`).join(' ')
    const start = `${num(rect.x + 2)} ${num(rect.y + rect.h - 2 - size * 0.9)}`
    const content = `${rgbOps(color, 'rg')} BT /Helv ${size} Tf ${start} Td ${shown} ET`
    const ap = this.appearance(box(rect), content, { Font: { Helv: font.ref } })
    const da = `/Helv ${size} Tf ${rgbOps(color, 'rg')}`
    this.add(page, { Subtype: 'FreeText', Rect: box(rect), DA: PDFString.of(da), Q: 0, BS: { W: 0 } }, text, ap)
  }

  redactMark(page: PDFPage, rects: Rect[], reason: string): void {
    const outer = bounds(rects)
    const paths = rects.map(quadPath).join(' ')
    const content = `/GS0 gs 1 0 0 rg ${paths} f 1 0 0 RG 1 w ${paths} S`
    const ap = this.appearance(box(outer), content, { ExtGState: { GS0: { Type: 'ExtGState', ca: 0.15, CA: 1 } } })
    const entries = { Subtype: 'Redact', Rect: box(outer), QuadPoints: rects.flatMap(quad), C: [1, 0, 0], IC: [0, 0, 0] }
    this.add(page, entries, reason, ap)
  }
}

/** Adds highlights, notes and free text. Returns new bytes; the input is not changed. */
export async function addAnnotations(bytes: Uint8Array, items: AnnotationItem[], opts: AnnotateOptions): Promise<Uint8Array> {
  if (items.length === 0) throw new PdfError('input', 'No annotations given; add at least one item.')
  const doc = await loadPdf(bytes)
  const targets = await resolveTargets(bytes, doc, items, 0.5)
  const w = new Writer(doc, opts.author)
  const font = await doc.embedFont(StandardFonts.Helvetica)
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const text = item.text?.trim() || undefined
    const fallback: Rgb = item.kind === 'free_text' || item.kind === 'ink' ? [0, 0, 0] : item.kind === 'shape' ? NAMED.red : item.kind === 'underline' || item.kind === 'strike' ? NAMED.red : NAMED.yellow
    const color = parseColor(item.color, item.kind === 'stamp' ? (STAMP_COLORS[(item.label ?? '').toUpperCase()] ?? [0.4, 0.4, 0.4]) : fallback)
    for (const t of targets[i]) {
      const page = doc.getPage(t.page - 1)
      if (item.kind === 'highlight' || item.kind === 'underline' || item.kind === 'strike') {
        if (t.rects.length === 0) throw new PdfError('input', `A ${item.kind === 'strike' ? 'strike-through' : item.kind} needs a quote, or a page and a rect.`)
        if (item.kind === 'highlight') w.highlight(page, t.rects, text, color)
        else if (item.kind === 'underline') w.underline(page, t.rects, text, color)
        else w.strike(page, t.rects, text, color)
      } else if (item.kind === 'ink') {
        const strokes = (item.strokes ?? []).filter((s) => s.length > 0)
        if (strokes.length === 0 || !strokes.flat().every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) {
          throw new PdfError('input', 'An ink mark needs at least one stroke with points.')
        }
        const width = item.width ?? 2
        if (!(width > 0 && width <= 40)) throw new PdfError('input', 'Ink width must be above 0 and at most 40 points.')
        w.ink(page, strokes, width, text, color)
      } else if (item.kind === 'shape') {
        const width = item.width ?? 2
        if (!(width > 0 && width <= 40)) throw new PdfError('input', 'A shape line width must be above 0 and at most 40 points.')
        const kind = item.shape
        if (kind === 'line' || kind === 'arrow') {
          const { from, to } = item
          if (!from || !to || ![from.x, from.y, to.x, to.y].every(Number.isFinite)) throw new PdfError('input', `A ${kind} needs a page, and "from" and "to" points.`)
          w.shape(page, kind, from, to, width, text, color)
        } else if (kind === 'square' || kind === 'circle' || kind === 'cloud') {
          const r = t.rects[0]
          if (!r || !(r.w > 0 && r.h > 0)) throw new PdfError('input', `A ${kind === 'square' ? 'rectangle' : kind === 'circle' ? 'oval' : 'cloud'} needs a page and a rect.`)
          w.shape(page, kind, { x: r.x, y: r.y }, { x: r.x + r.w, y: r.y + r.h }, width, text, color)
        } else throw new PdfError('input', 'A shape needs "shape": square, circle, cloud, line or arrow.')
      } else if (item.kind === 'stamp') {
        if (t.rects.length === 0) throw new PdfError('input', 'A stamp needs a page and a rect.')
        if (!item.label?.trim() && !item.image) throw new PdfError('input', 'A stamp needs a label or a picture.')
        if (item.image && !isPng(item.image) && !(item.image[0] === 0xff && item.image[1] === 0xd8)) {
          throw new PdfError('input', 'A stamp picture must be a PNG or JPG.')
        }
        await w.stamp(page, t.rects[0], { label: item.label?.trim(), image: item.image, date: item.date ?? shortDate(new Date()), color })
      } else if (item.kind === 'note') {
        if (!text) throw new PdfError('input', 'A note needs text.')
        const first = t.rects[0]
        const { height } = displaySize(page)
        w.note(page, first ? { x: Math.max(4, first.x - 22), y: first.y + first.h } : { x: 20, y: height - 20 }, text, color)
      } else if (item.kind === 'free_text') {
        if (!text) throw new PdfError('input', 'Free text needs text.')
        if (t.rects.length === 0) throw new PdfError('input', 'Free text needs a quote to sit under, or a page and a rect.')
        let rect = t.rects[0]
        if (item.quote) {
          // Under the quoted line, wide enough to read, tall enough for the wrapped text.
          const width = Math.max(rect.w, 160)
          const rows = wrapText(pdfSafe(text), width - 4, (s) => font.widthOfTextAtSize(s, 12)).length
          const height = rows * 14 + 4
          rect = { x: rect.x, y: Math.max(0, rect.y - height - 2), w: width, h: height }
        }
        await w.freeText(page, rect, text, color, font)
      } else {
        const kind = String((item as { kind?: unknown }).kind)
        throw new PdfError('input', `Unknown annotation kind "${kind}"; use highlight, underline, strike, note, free_text, ink or stamp.`)
      }
    }
  }
  return doc.save()
}

/**
 * Adds redaction marks: /Redact annotations drawn as red boxes. They only mark; a person applies them with
 * applyRedactions. A quote that spans lines gets one box per line.
 */
export async function markRedactions(bytes: Uint8Array, items: RedactionItem[], opts: AnnotateOptions): Promise<Uint8Array> {
  if (items.length === 0) throw new PdfError('input', 'No redaction marks given; add at least one item.')
  for (const it of items) if (!it.reason?.trim()) throw new PdfError('input', 'Give a reason for each redaction mark.')
  const doc = await loadPdf(bytes)
  // Redaction boxes are drawn wider than the words, because a box that stops short would leave letters showing.
  const targets = await resolveTargets(bytes, doc, items, 2)
  const w = new Writer(doc, opts.author)
  items.forEach((item, i) => {
    for (const t of targets[i]) {
      if (t.rects.length === 0) throw new PdfError('input', 'A redaction mark needs a quote, or a page and a rect.')
      w.redactMark(doc.getPage(t.page - 1), t.rects, item.reason.trim())
    }
  })
  return doc.save()
}

const numbers = (arr: PDFArray | undefined): number[] => {
  const out: number[] = []
  for (let i = 0; arr && i < arr.size(); i++) {
    const n = arr.lookupMaybe(i, PDFNumber)
    if (n) out.push(n.asNumber())
  }
  return out
}

/**
 * The redaction marks a PDF already carries (/Redact annotations), one per box, ready for applyRedactions. A mark
 * with several QuadPoints boxes gives several marks.
 */
export async function readRedactionMarks(bytes: Uint8Array): Promise<RedactionMark[]> {
  const doc = await loadPdf(bytes)
  const marks: RedactionMark[] = []
  doc.getPages().forEach((page, index) => {
    for (const annot of annotationDicts(page)) {
      if (subtypeOf(annot) !== 'Redact') continue
      const reason = annot.lookupMaybe(PDFName.of('Contents'), PDFString, PDFHexString)?.decodeText()
      const quads = numbers(annot.lookupMaybe(PDFName.of('QuadPoints'), PDFArray))
      const rects: Rect[] = []
      for (let q = 0; q + 7 < quads.length; q += 8) {
        const xs = [quads[q], quads[q + 2], quads[q + 4], quads[q + 6]]
        const ys = [quads[q + 1], quads[q + 3], quads[q + 5], quads[q + 7]]
        rects.push(bounds(xs.map((x, k) => ({ x, y: ys[k], w: 0, h: 0 }))))
      }
      if (rects.length === 0) {
        const [x0, y0, x1, y1] = numbers(annot.lookupMaybe(PDFName.of('Rect'), PDFArray))
        if (x1 !== undefined) rects.push({ x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) })
      }
      for (const rect of rects) marks.push({ page: index + 1, rect, ...(reason ? { reason } : {}) })
    }
  })
  return marks
}



/** One /Redact annotation as it sits in the file: where it is, so it can be removed. */
export interface RedactAnnot {
  page: number
  /** Its place in the page's /Annots list. */
  index: number
  rects: Rect[]
  reason?: string
}

/** The /Redact annotations in a PDF, with the places they hold in their pages. */
export async function redactionAnnots(bytes: Uint8Array): Promise<RedactAnnot[]> {
  const doc = await loadPdf(bytes)
  const out: RedactAnnot[] = []
  doc.getPages().forEach((page, p) => {
    const annots = page.node.Annots()
    for (let i = 0; annots && i < annots.size(); i++) {
      const dict = annots.lookupMaybe(i, PDFDict)
      if (!dict || subtypeOf(dict) !== 'Redact') continue
      const reason = dict.lookupMaybe(PDFName.of('Contents'), PDFString, PDFHexString)?.decodeText()
      const quads = numbers(dict.lookupMaybe(PDFName.of('QuadPoints'), PDFArray))
      const rects: Rect[] = []
      for (let q = 0; q + 7 < quads.length; q += 8) {
        const xs = [quads[q], quads[q + 2], quads[q + 4], quads[q + 6]]
        const ys = [quads[q + 1], quads[q + 3], quads[q + 5], quads[q + 7]]
        rects.push(bounds(xs.map((x, k) => ({ x, y: ys[k], w: 0, h: 0 }))))
      }
      out.push({ page: p + 1, index: i, rects, ...(reason ? { reason } : {}) })
    }
  })
  return out
}

/** Removes redaction marks by their place (see redactionAnnots). Marks not named stay. */
export async function removeRedactAnnots(bytes: Uint8Array, which: { page: number; index: number }[]): Promise<Uint8Array> {
  const doc = await loadPdf(bytes)
  const count = doc.getPageCount()
  for (const w of which) if (!Number.isInteger(w.page) || w.page < 1 || w.page > count) throw noSuchPage(w.page, count)
  const byPage = new Map<number, Set<number>>()
  for (const w of which) byPage.set(w.page, (byPage.get(w.page) ?? new Set()).add(w.index))
  for (const [n, drop] of byPage) {
    const node = doc.getPage(n - 1).node
    const annots = node.Annots()
    if (!annots) continue
    const keep: PDFObject[] = []
    for (let i = 0; i < annots.size(); i++) if (!drop.has(i)) keep.push(annots.get(i))
    node.set(PDFName.of('Annots'), doc.context.obj(keep))
  }
  pruneUnreachable(doc)
  return doc.save()
}
