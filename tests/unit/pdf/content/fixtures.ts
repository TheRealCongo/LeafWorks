// In-memory PDFs for the content-stream tests: one page whose drawing is given as text, with base-14 fonts or a
// Type0 Identity-H subset of Liberation Sans under chosen resource names. Saved and loaded again, so the tests read
// a file the way it comes from disk.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import fontkit from '@cantoo/fontkit'
import { PDFDict, PDFDocument, PDFName, StandardFonts } from 'pdf-lib'
import type { PDFFont, PDFObject, PDFPage, PDFRef } from 'pdf-lib'

export const LIBERATION_SANS = join(__dirname, '../../../../resources/fonts/LiberationSans-Regular.ttf')

/** A base-14 font, or Liberation Sans embedded as a Type0 Identity-H subset. */
export type FontSpec = StandardFonts | 'Type0'

export interface Built {
  bytes: Uint8Array
  doc: PDFDocument
  page: PDFPage
}

/** Writes `text` in a font as a hex string operand: WinAnsi codes for base-14 fonts, glyph ids for Type0. */
export type Enc = (font: string, text: string) => string

export interface PageOptions {
  size?: [number, number]
  /** Extra resource categories for the page's /Resources (XObject, ExtGState, Pattern...), built on the doc; Font entries join the fonts. */
  resources?: (doc: PDFDocument) => Promise<Record<string, Record<string, PDFObject>>> | Record<string, Record<string, PDFObject>>
  /** More pages after the first, each with the same resources and its own drawing. */
  more?: string[]
}

/** A one-page PDF (or more, with `more`) whose drawing is `draw(enc)`, saved and loaded back. */
export async function pdfWith(fonts: Record<string, FontSpec>, draw: (enc: Enc) => string, opts: PageOptions = {}): Promise<Built> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  doc.registerFontkit(fontkit)
  const made: Record<string, PDFFont> = {}
  for (const [name, spec] of Object.entries(fonts)) {
    made[name] = spec === 'Type0' ? await doc.embedFont(readFileSync(LIBERATION_SANS), { subset: true }) : await doc.embedFont(spec)
  }
  const enc: Enc = (font, text) => made[font].encodeText(text).toString()
  const ctx = doc.context
  const fontDict: Record<string, PDFRef> = {}
  for (const [name, f] of Object.entries(made)) fontDict[name] = f.ref
  const extra = (await opts.resources?.(doc)) ?? {}
  const contents = [draw(enc), ...(opts.more ?? [])]
  for (const c of contents) {
    const page = doc.addPage(opts.size ?? [612, 792])
    page.node.set(PDFName.of('Resources'), ctx.obj({ ...extra, Font: { ...fontDict, ...(extra.Font ?? {}) } }))
    page.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(c)))
  }
  const bytes = await doc.save({ useObjectStreams: false })
  const back = await PDFDocument.load(bytes, { updateMetadata: false })
  return { bytes, doc: back, page: back.getPage(0) }
}

/** A font dictionary of the given subtype, for cases pdf-lib won't write (Type3, other CMaps). */
export function rawFont(doc: PDFDocument, entries: Record<string, unknown>): PDFDict {
  return doc.context.obj(entries as never) as unknown as PDFDict
}
