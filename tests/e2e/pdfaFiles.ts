// PDF/A helpers for the e2e specs: files that can't become PDF/A or can't be 2u, and a check that a written file is
// PDF/A-2 (kept in PRESS_PDFA_OUT for veraPDF when that is set).
import { copyFileSync, readFileSync } from 'fs'
import { join } from 'path'
import { expect } from '@playwright/test'
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFStream, decodePDFRawStream } from 'pdf-lib'
import { ROOT, writeBytes } from './pdfs'

const N = (k: string): PDFName => PDFName.of(k)

/** The file's XMP as text, or '' when it has none. */
export function xmpOf(doc: PDFDocument): string {
  const meta = doc.catalog.lookup(N('Metadata'))
  return meta instanceof PDFRawStream ? new TextDecoder().decode(decodePDFRawStream(meta).decode()) : ''
}

/**
 * Checks a written file is PDF/A-2 at `level`: the claim, one output intent, an ID, embedded fonts, no JavaScript and
 * no encryption. Keeps a copy in PRESS_PDFA_OUT (under `keepAs` when given) for veraPDF, first, so a failed check
 * can still be looked at. `invisibleTextOnly`: the file's only text is recognized text drawn invisible, whose font
 * PDF/A lets stay unembedded, so no embedded font is expected.
 */
export async function expectArchive(path: string, level: 'B' | 'U', keepAs?: string, invisibleTextOnly = false): Promise<void> {
  const keep = process.env.PRESS_PDFA_OUT
  if (keep) copyFileSync(path, join(keep, keepAs ?? path.split(/[\\/]/).pop()!))
  const doc = await PDFDocument.load(readFileSync(path), { updateMetadata: false })
  const xmp = xmpOf(doc)
  expect(xmp).toMatch(/pdfaid:part(="|>)2/)
  expect(xmp).toMatch(new RegExp(`pdfaid:conformance(="|>)${level}`))
  expect(doc.catalog.lookup(N('OutputIntents'), PDFArray).size()).toBe(1)
  expect(doc.context.trailerInfo.ID).toBeTruthy()
  expect(doc.context.trailerInfo.Encrypt).toBeFalsy()
  let fonts = 0
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    const dict = obj instanceof PDFStream ? obj.dict : obj instanceof PDFDict ? obj : null
    if (!dict) continue
    expect(dict.has(N('JS'))).toBe(false)
    expect(dict.get(N('S'))).not.toEqual(N('JavaScript'))
    const desc = dict.lookup(N('FontDescriptor'))
    if (dict.get(N('Type')) === N('Font') && desc instanceof PDFDict) {
      fonts++
      expect(['FontFile', 'FontFile2', 'FontFile3'].some((k) => desc.has(N(k)))).toBe(true)
    }
  }
  if (!invisibleTextOnly) expect(fonts).toBeGreaterThan(0)
}

/** Liberation Sans as a subset with its ToUnicode map taken out: nothing says which characters it draws. */
export async function withoutUnicode(): Promise<string> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  const { default: fontkit } = await import('@cantoo/fontkit')
  doc.registerFontkit(fontkit as never)
  const font = await doc.embedFont(readFileSync(join(ROOT, 'resources/fonts/LiberationSans-Regular.ttf')), { subset: true })
  doc.addPage([400, 400]).drawText('Unicode test', { x: 40, y: 300, size: 14, font })
  await font.embed()
  ;(doc.context.lookup(font.ref) as PDFDict).delete(N('ToUnicode'))
  return writeBytes('No unicode.pdf', await doc.save())
}

/** A page drawn with a font that isn't in the file and has no substitute ("Zz Rare Display"); `claim` adds a PDF/A-2b claim. */
export async function rareFont(claim = false): Promise<string> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  const page = doc.addPage([400, 400])
  const ctx = doc.context
  page.node.set(N('Contents'), ctx.register(ctx.flateStream('BT /F1 14 Tf 40 300 Td (Rare font) Tj ET')))
  page.node.set(N('Resources'), ctx.obj({ Font: { F1: { Type: 'Font', Subtype: 'Type1', BaseFont: 'ZzRareDisplay' } } }))
  if (claim) {
    const xmp = ctx.stream('<rdf:Description xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdfaid:part="2" pdfaid:conformance="B"/>', { Type: 'Metadata', Subtype: 'XML' })
    doc.catalog.set(N('Metadata'), ctx.register(xmp))
  }
  return writeBytes(claim ? 'Rare archive.pdf' : 'Rare font.pdf', await doc.save())
}
