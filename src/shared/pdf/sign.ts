// Visual signatures: a picture of a signature drawn into the page content. It is not an annotation, so it can't be
// moved or edited afterwards, and it is not a certificate signature.

import { StandardFonts, concatTransformationMatrix, popGraphicsState, pushGraphicsState, rgb } from 'pdf-lib'
import type { PDFFont, PDFPage } from 'pdf-lib'
import { loadPdf } from './load'
import { noSuchPage } from './pageRanges'
import { PdfError } from './errors'
import { shortDate } from './stamp'
import type { Rect } from './types'
import { pdfSafe } from './winAnsi'

const isPng = (b: Uint8Array): boolean => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
const isJpeg = (b: Uint8Array): boolean => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff

/**
 * Draws a PNG or JPG into `rect` on a page (from 1). The picture keeps its proportions and is centred in the
 * rectangle, so a box that is too wide or too tall leaves empty margins rather than stretching the signature.
 */
export async function placeSignature(bytes: Uint8Array, page: number, rect: Rect, image: Uint8Array): Promise<Uint8Array> {
  if (!(rect.w > 0 && rect.h > 0)) throw new PdfError('input', 'The signature box must have a width and a height above zero.')
  if (!isPng(image) && !isJpeg(image)) throw new PdfError('input', 'The signature must be a PNG or JPG picture.')
  const doc = await loadPdf(bytes)
  if (!Number.isInteger(page) || page < 1 || page > doc.getPageCount()) throw noSuchPage(page, doc.getPageCount())
  let picture
  try {
    picture = isPng(image) ? await doc.embedPng(image) : await doc.embedJpg(image)
  } catch {
    throw new PdfError('input', "LeafWorks can't read the signature picture; use a PNG or JPG that opens in another program.")
  }
  const scale = Math.min(rect.w / picture.width, rect.h / picture.height)
  const w = picture.width * scale
  const h = picture.height * scale
  doc.getPage(page - 1).drawImage(picture, { x: rect.x + (rect.w - w) / 2, y: rect.y + (rect.h - h) / 2, width: w, height: h })
  return doc.save()
}

// ---------------------------------------------------------------- marks burned in on a form that has no fields

/**
 * Things drawn into the page content on save: a signature picture, typed text, a check mark, a cross mark or the
 * date. Each is placed by `rect` in the page's own coordinates (as every Rect here), and is drawn upright as a
 * reader shows the page, so a page turned by 90 degrees gets upright marks.
 */
export type BurnItem =
  | { kind: 'image'; page: number; rect: Rect; image: Uint8Array }
  | { kind: 'text'; page: number; rect: Rect; text: string }
  | { kind: 'date'; page: number; rect: Rect; text?: string }
  | { kind: 'check' | 'cross'; page: number; rect: Rect }

/** Draws in a frame whose origin is the middle of `rect` and that is turned against the page's own turn. */
function inUprightFrame(page: PDFPage, rect: Rect, draw: (w: number, h: number) => void): void {
  const turned = ((Math.round(page.getRotation().angle / 90) * 90) % 360 + 360) % 360
  const rad = (turned * Math.PI) / 180
  const [cos, sin] = [Math.round(Math.cos(rad) * 1e9) / 1e9, Math.round(Math.sin(rad) * 1e9) / 1e9]
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(cos, sin, -sin, cos, rect.x + rect.w / 2, rect.y + rect.h / 2))
  draw(turned % 180 === 0 ? rect.w : rect.h, turned % 180 === 0 ? rect.h : rect.w)
  page.pushOperators(popGraphicsState())
}

function drawText(page: PDFPage, font: PDFFont, rect: Rect, text: string): void {
  const shown = pdfSafe(text.trim())
  if (!shown) return
  inUprightFrame(page, rect, (w, h) => {
    const size = Math.max(4, Math.min(h * 0.75, 14, (w - 2) / Math.max(1, font.widthOfTextAtSize(shown, 1))))
    page.drawText(shown, { x: -w / 2 + 1, y: -size * 0.35, size, font, color: rgb(0, 0, 0) })
  })
}

/** Draws every item in one pass and returns the new file. The input is not changed. */
export async function burnIn(bytes: Uint8Array, items: BurnItem[]): Promise<Uint8Array> {
  if (items.length === 0) throw new PdfError('input', 'Nothing to place; add at least one mark.')
  const doc = await loadPdf(bytes)
  const count = doc.getPageCount()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  for (const item of items) {
    const r = item.rect
    if (!Number.isInteger(item.page) || item.page < 1 || item.page > count) throw noSuchPage(item.page, count)
    if (![r.x, r.y, r.w, r.h].every(Number.isFinite) || !(r.w > 0 && r.h > 0)) throw new PdfError('input', 'A mark must have a width and a height above zero.')
    const page = doc.getPage(item.page - 1)
    if (item.kind === 'image') {
      if (!isPng(item.image) && !isJpeg(item.image)) throw new PdfError('input', 'The signature must be a PNG or JPG picture.')
      let picture
      try {
        picture = isPng(item.image) ? await doc.embedPng(item.image) : await doc.embedJpg(item.image)
      } catch {
        throw new PdfError('input', "LeafWorks can't read the signature picture; use a PNG or JPG that opens in another program.")
      }
      inUprightFrame(page, r, (w, h) => {
        const scale = Math.min(w / picture.width, h / picture.height)
        const pw = picture.width * scale
        const ph = picture.height * scale
        page.drawImage(picture, { x: -pw / 2, y: -ph / 2, width: pw, height: ph })
      })
    } else if (item.kind === 'text') {
      drawText(page, font, r, item.text)
    } else if (item.kind === 'date') {
      drawText(page, font, r, item.text?.trim() || shortDate(new Date()))
    } else {
      inUprightFrame(page, r, (w, h) => {
        const thickness = Math.max(1, Math.min(w, h) * 0.12)
        const color = rgb(0, 0, 0)
        const line = (x0: number, y0: number, x1: number, y1: number): void =>
          page.drawLine({ start: { x: x0 * w - w / 2, y: y0 * h - h / 2 }, end: { x: x1 * w - w / 2, y: y1 * h - h / 2 }, thickness, color })
        if (item.kind === 'check') {
          line(0.12, 0.5, 0.4, 0.15)
          line(0.4, 0.15, 0.88, 0.85)
        } else {
          line(0.15, 0.15, 0.85, 0.85)
          line(0.15, 0.85, 0.85, 0.15)
        }
      })
    }
  }
  return doc.save()
}
