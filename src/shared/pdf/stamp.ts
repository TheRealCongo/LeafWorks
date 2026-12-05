// Page marks (#67): header and footer text, a diagonal watermark and a running number, drawn into the page content
// with pdf-lib. They are page content, not annotations, so they can't be moved or removed afterwards. Text is drawn
// the way a reader shows the page, so a page turned by 90 degrees still gets a header at its top.

import {
  PDFDocument,
  PDFPage,
  StandardFonts,
  concatTransformationMatrix,
  degrees,
  popGraphicsState,
  pushGraphicsState,
  rgb
} from 'pdf-lib'
import type { PDFFont } from 'pdf-lib'
import { PdfError } from './errors'
import { loadPdf } from './load'
import { resolvePages, unique } from './pageRanges'
import type { PageSpec } from './types'
import { pdfSafe } from './winAnsi'

export interface Slots {
  left?: string
  center?: string
  right?: string
}

export interface Watermark {
  text: string
  /** 0 to 1. Default 0.15. */
  opacity?: number
}

export interface RunningNumber {
  prefix?: string
  /** The number is padded with zeros to this many digits. Default 4. */
  digits?: number
  /** The number on the first stamped page. Default 1. */
  start?: number
}

export interface PageMarks {
  /** Text with the placeholders {page}, {pages}, {date}, {file} and {number}. */
  header?: Slots
  footer?: Slots
  watermark?: Watermark
  numbering?: RunningNumber
  /** Which pages to mark. Default all. */
  pages?: PageSpec
  /** Size of header and footer text in points. Default 9. */
  fontSize?: number
  /** Distance from the page edge in points. Default 28. */
  margin?: number
  /** What {date} shows. Default today as "18 Oct 2026". */
  date?: string
}

export interface PlaceholderValues {
  page: number
  pages: number
  date: string
  file: string
  number: string
}

const PLACEHOLDER = /\{(page|pages|date|file|number)\}/g

/** Fills the placeholders in `text`. An unknown word in braces is left as it is. */
export function expandPlaceholders(text: string, v: PlaceholderValues): string {
  return text.replace(PLACEHOLDER, (_, key: keyof PlaceholderValues) => String(v[key]))
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** The date for the `{date}` placeholder, as "18 Oct 2026". */
export const shortDate = (d: Date): string => `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`

/** "TG-0007": the prefix, then the number padded with zeros. */
export function formatNumber(n: number, r: RunningNumber = {}): string {
  return `${r.prefix ?? ''}${String(n).padStart(Math.max(1, Math.min(12, r.digits ?? 4)), '0')}`
}

/** True when some header, footer or watermark text would be drawn. */
export function hasMarks(m: PageMarks): boolean {
  const slots = (s?: Slots): boolean => !!s && !!(s.left?.trim() || s.center?.trim() || s.right?.trim())
  return slots(m.header) || slots(m.footer) || !!m.watermark?.text.trim()
}

type Matrix = [number, number, number, number, number, number]

/** The turn the page is shown with, as 0, 90, 180 or 270. */
const turn = (page: PDFPage): number => ((Math.round(page.getRotation().angle / 90) * 90) % 360 + 360) % 360

/** Runs `draw` with the page's reader-facing coordinates: origin at the bottom-left of what a reader sees. */
export function inDisplaySpace(page: PDFPage, draw: (width: number, height: number) => void): void {
  const box = page.getCropBox()
  const { width: w, height: h } = box
  const rot = turn(page)
  const m: Matrix =
    rot === 90 ? [0, 1, -1, 0, box.x + w, box.y] : rot === 180 ? [-1, 0, 0, -1, box.x + w, box.y + h] : rot === 270 ? [0, -1, 1, 0, box.x, box.y + h] : [1, 0, 0, 1, box.x, box.y]
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...m))
  draw(rot % 180 === 0 ? w : h, rot % 180 === 0 ? h : w)
  page.pushOperators(popGraphicsState())
}

function drawSlots(page: PDFPage, font: PDFFont, slots: Slots | undefined, y: (h: number) => number, v: PlaceholderValues, size: number, margin: number): void {
  if (!slots) return
  inDisplaySpace(page, (width, height) => {
    const place = (text: string | undefined, at: 'left' | 'center' | 'right'): void => {
      if (!text?.trim()) return
      const shown = pdfSafe(expandPlaceholders(text, v))
      const w = font.widthOfTextAtSize(shown, size)
      const x = at === 'left' ? margin : at === 'right' ? width - margin - w : (width - w) / 2
      page.drawText(shown, { x, y: y(height), size, font, color: rgb(0.2, 0.2, 0.2) })
    }
    place(slots.left, 'left')
    place(slots.center, 'center')
    place(slots.right, 'right')
  })
}

function drawWatermark(page: PDFPage, font: PDFFont, mark: Watermark): void {
  const text = pdfSafe(mark.text.trim())
  if (!text) return
  inDisplaySpace(page, (width, height) => {
    const angle = Math.atan2(height, width) // along the diagonal that runs up to the right
    const diagonal = Math.hypot(width, height)
    const size = Math.max(12, Math.min(200, (diagonal * 0.6) / Math.max(1, font.widthOfTextAtSize(text, 1))))
    const w = font.widthOfTextAtSize(text, size)
    const h = font.heightAtSize(size, { descender: false })
    // The text's own origin is its baseline start; move it so the text's middle sits on the page's middle.
    const x = width / 2 - (w / 2) * Math.cos(angle) + (h / 2) * Math.sin(angle)
    const y = height / 2 - (w / 2) * Math.sin(angle) - (h / 2) * Math.cos(angle)
    page.drawText(text, {
      x,
      y,
      size,
      font,
      color: rgb(0.5, 0.5, 0.5),
      opacity: Math.min(1, Math.max(0.02, mark.opacity ?? 0.15)),
      rotate: degrees((angle * 180) / Math.PI)
    })
  })
}

export interface StampContext {
  /** The running number the first stamped page gets. Default `marks.numbering.start`, or 1. */
  firstNumber?: number
  /** What {file} shows. */
  file?: string
}

async function stampDoc(doc: PDFDocument, marks: PageMarks, ctx: StampContext): Promise<number> {
  const count = doc.getPageCount()
  const targets = unique(marks.pages === undefined ? Array.from({ length: count }, (_, i) => i + 1) : resolvePages(marks.pages, count))
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const size = marks.fontSize ?? 9
  const margin = marks.margin ?? 28
  const date = marks.date ?? shortDate(new Date())
  let number = ctx.firstNumber ?? marks.numbering?.start ?? 1
  for (const n of targets) {
    const page = doc.getPage(n - 1)
    const v: PlaceholderValues = { page: n, pages: count, date, file: ctx.file ?? '', number: formatNumber(number, marks.numbering) }
    drawSlots(page, font, marks.header, (h) => h - margin, v, size, margin)
    drawSlots(page, font, marks.footer, () => margin - size * 0.3, v, size, margin)
    if (marks.watermark) drawWatermark(page, font, marks.watermark)
    number++
  }
  return number
}

/**
 * Draws the marks onto a PDF. Returns the new file and the number the next file's first page would get, so a
 * running number can carry on. The input is not changed.
 */
export async function stampPdf(bytes: Uint8Array, marks: PageMarks, ctx: StampContext = {}): Promise<{ bytes: Uint8Array; next: number }> {
  if (!hasMarks(marks)) throw new PdfError('input', 'Give a header, a footer or a watermark; there is nothing to draw.')
  const doc = await loadPdf(bytes)
  const next = await stampDoc(doc, marks, ctx)
  return { bytes: await doc.save(), next }
}

/**
 * Marks several files in order. The running number carries on from the last page of one file to the first page of
 * the next, so a set of files numbered together never repeats a number.
 */
export async function stampFiles(files: { name: string; bytes: Uint8Array }[], marks: PageMarks): Promise<Uint8Array[]> {
  const out: Uint8Array[] = []
  let number = marks.numbering?.start ?? 1
  for (const f of files) {
    const r = await stampPdf(f.bytes, marks, { firstNumber: number, file: f.name })
    out.push(r.bytes)
    number = r.next
  }
  return out
}
