// Text recognition (OCR) results as an invisible text layer. The page pictures and the recognizing itself come from
// outside (the PDF page draws pages with pdf.js and runs tesseract.js in a worker; tests do it in Node), so this file
// stays pure: it turns recognized words into PDF text that no one sees but Find, copy, search and the conversions read.
//
// The layer's format is fixed, because other code reads it: per page one appended content stream holding
// `q <display-space cm> BT 3 Tr`, then per word `/<font> <size> Tf <n> Tz 1 0 0 1 x y Tm (<text>) Tj`, then `ET Q`.
// The font is the standard Helvetica (Type1, WinAnsi, not embedded, no Widths), so readers measure it with the base-14
// widths, and the text goes through pdfSafe. No Type3 fonts, inline images, marked content or ActualText.

import {
  StandardFonts,
  TextRenderingMode,
  beginText,
  endText,
  setCharacterSqueeze,
  setFontAndSize,
  setTextMatrix,
  setTextRenderingMode,
  showText
} from 'pdf-lib'
import type { PDFOperator } from 'pdf-lib'
import { loadPdf } from './load'
import { inDisplaySpace } from './stamp'
import { pdfSafe } from './winAnsi'

/** A box in the page picture, in pixels from its top-left corner. */
export interface PixelBox {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** One recognized word: its text, its box in the page picture, and how sure the recognizer is (0 to 100). */
export interface OcrWord extends PixelBox {
  text: string
  conf: number
}

/** A line of words, left to right. The baseline runs from (x0, y0) to (x1, y1) in picture pixels, when known. */
export interface OcrLine {
  words: OcrWord[]
  baseline?: PixelBox
}

/** What was recognized on one page: the page (from 1), the size of the picture it was read from, and its lines. */
export interface OcrPage {
  page: number
  widthPx: number
  heightPx: number
  lines: OcrLine[]
  /** The recognizer's mean confidence for the page, 0 to 100. */
  confidence: number
}

/** A page as a picture, drawn the way a reader sees it (turned by its /Rotate, cut to its CropBox). */
export type OcrRender = (pageIndex: number) => Promise<{ png: Uint8Array; widthPx: number; heightPx: number }>

/** Reads the words in a page picture. */
export type OcrRecognize = (png: Uint8Array) => Promise<{ lines: OcrLine[]; confidence: number }>

export interface OcrOptions {
  /** The pages to read, from 1, in order. */
  pages: number[]
  render: OcrRender
  recognize: OcrRecognize
  /** Stops the run between pages; the run then rejects and the bytes are not changed. */
  signal?: AbortSignal
  /** Called as each page starts: `n` of `of` (from 1). */
  onPage?: (n: number, of: number) => void
}

export interface OcrReport {
  page: number
  words: number
  confidence: number
}

// ---------------------------------------------------------------- tesseract.js output

type Bbox = { x0: number; y0: number; x1: number; y1: number }
type RawWord = { text?: string; confidence?: number; bbox?: Bbox }
type RawLine = { words?: RawWord[]; baseline?: Bbox; bbox?: Bbox }
type RawBlock = { paragraphs?: { lines?: RawLine[] }[] }

const isBox = (b: unknown): b is Bbox => !!b && typeof b === 'object' && ['x0', 'y0', 'x1', 'y1'].every((k) => Number.isFinite((b as Record<string, unknown>)[k]))

/**
 * The lines in tesseract.js's `blocks` output (recognize with `{ blocks: true }`), in reading order: blocks, then
 * paragraphs, then lines, as the recognizer gives them. Words with no text and lines with no words are left out.
 */
export function linesFromBlocks(blocks: unknown[] | null | undefined): OcrLine[] {
  const out: OcrLine[] = []
  for (const block of (blocks ?? []) as RawBlock[]) {
    for (const para of block?.paragraphs ?? []) {
      for (const line of para?.lines ?? []) {
        const words: OcrWord[] = []
        for (const w of line?.words ?? []) {
          const text = (w?.text ?? '').trim()
          if (!text || !isBox(w.bbox)) continue
          words.push({ text, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1, conf: w.confidence ?? 0 })
        }
        if (words.length === 0) continue
        out.push(isBox(line.baseline) ? { words, baseline: { ...line.baseline } } : { words })
      }
    }
  }
  return out
}

// ---------------------------------------------------------------- the layer

/** Helvetica's cap height as a share of the font size: a word's top above its baseline. */
const CAP_HEIGHT = 0.718

const round = (n: number): number => Math.round(n * 100) / 100

/** Where a line's baseline is under the middle of a word, in picture pixels from the top. */
function baselineAt(line: OcrLine, w: OcrWord): number {
  const b = line.baseline
  if (!b || b.x1 === b.x0) return b ? Math.max(b.y0, b.y1) : Math.max(...line.words.map((x) => x.y1))
  const mid = (w.x0 + w.x1) / 2
  return b.y0 + ((mid - b.x0) * (b.y1 - b.y0)) / (b.x1 - b.x0)
}

/**
 * Adds the recognized words of `pages` as invisible text, each word placed over its box and stretched (Tz) to its
 * width, in the format the top of this file describes. Pages not listed, and pages with no words, are not touched.
 */
export async function addTextLayer(bytes: Uint8Array, pages: OcrPage[]): Promise<Uint8Array> {
  const doc = await loadPdf(bytes)
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const count = doc.getPageCount()
  for (const p of pages) {
    if (p.page < 1 || p.page > count || p.widthPx <= 0 || p.heightPx <= 0) continue
    const words = p.lines.flatMap((line) => line.words.map((w) => ({ line, w })))
    if (words.length === 0) continue
    const page = doc.getPage(p.page - 1)
    const key = page.node.newFontDictionary(font.name, font.ref)
    inDisplaySpace(page, (width, height) => {
      const sx = width / p.widthPx
      const sy = height / p.heightPx
      // One size per line, from its tallest word, so a line of small letters isn't drawn smaller than its neighbours.
      const sizes = new Map<OcrLine, number>()
      for (const line of p.lines) {
        let tallest = 0
        for (const w of line.words) tallest = Math.max(tallest, baselineAt(line, w) - w.y0)
        sizes.set(line, Math.max(1, (tallest * sy) / CAP_HEIGHT))
      }
      const ops: PDFOperator[] = [beginText(), setTextRenderingMode(TextRenderingMode.Invisible)]
      for (const { line, w } of words) {
        const text = pdfSafe(w.text)
        const size = round(sizes.get(line) ?? 1)
        const natural = font.widthOfTextAtSize(text, size)
        const boxWidth = Math.max(0, w.x1 - w.x0) * sx
        const squeeze = natural > 0 && boxWidth > 0 ? round((100 * boxWidth) / natural) : 100
        // A word followed by another on its line carries the space between them, so readers don't have to guess the
        // space from the gap (pdf.js joined "over the" into "overthe" when the gap was narrow). The stretch fits the
        // word alone, so the word still covers its box.
        const spaced = w === line.words[line.words.length - 1] ? text : `${text} `
        ops.push(
          setFontAndSize(key, size),
          setCharacterSqueeze(squeeze),
          setTextMatrix(1, 0, 0, 1, round(w.x0 * sx), round(height - baselineAt(line, w) * sy)),
          showText(font.encodeText(spaced))
        )
      }
      ops.push(endText())
      page.pushOperators(...ops)
    })
  }
  return doc.save()
}

// ---------------------------------------------------------------- a run

/** The error a stopped run rejects with. The PDF page turns it into its own Cancelled. */
export class OcrStopped extends Error {
  constructor() {
    super('Text recognition was stopped.')
    this.name = 'OcrStopped'
  }
}

/**
 * Recognizes the words on `pages` one at a time (each page is drawn, read and let go before the next) and adds them
 * as an invisible text layer. The signal is checked between pages and after each step, so a stop leaves no change.
 */
export async function ocrPdf(bytes: Uint8Array, o: OcrOptions): Promise<{ bytes: Uint8Array; report: OcrReport[] }> {
  const stopIfAsked = (): void => {
    if (o.signal?.aborted) throw new OcrStopped()
  }
  const read: OcrPage[] = []
  const report: OcrReport[] = []
  for (let i = 0; i < o.pages.length; i++) {
    stopIfAsked()
    const page = o.pages[i]
    o.onPage?.(i + 1, o.pages.length)
    const pic = await o.render(page - 1)
    stopIfAsked()
    const { lines, confidence } = await o.recognize(pic.png)
    stopIfAsked()
    read.push({ page, widthPx: pic.widthPx, heightPx: pic.heightPx, lines, confidence })
    report.push({ page, words: lines.reduce((n, l) => n + l.words.length, 0), confidence })
  }
  const out = read.some((p) => p.lines.length > 0) ? await addTextLayer(bytes, read) : bytes
  stopIfAsked()
  return { bytes: out, report }
}
