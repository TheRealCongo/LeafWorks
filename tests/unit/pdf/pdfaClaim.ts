// PDF/A helpers for the tests of the writers that keep a claim: a file given a PDF/A claim, and checks that a written
// file passes the PDF/A-2 check or makes no claim. With PRESS_PDFA_OUT set, the files that should pass are also written
// there for a veraPDF check (a development step only).
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib'
import { expect } from 'vitest'
import { checkPdfA } from '@shared/pdf/pdfaConvert'

/** The file with an XMP packet that claims PDF/A (part 2, level B unless asked), as a scanner or another program writes it. */
export async function withClaim(bytes: Uint8Array, conformance: 'A' | 'B' | 'U' | null = 'B', part = 2): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false })
  const level = conformance ? ` pdfaid:conformance="${conformance}"` : ''
  const xmp = doc.context.stream(`<rdf:Description xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdfaid:part="${part}"${level}/>`, { Type: 'Metadata', Subtype: 'XML' })
  doc.catalog.set(PDFName.of('Metadata'), doc.context.register(xmp))
  return doc.save()
}

/** The file's XMP as text ('' when it has none). */
export async function xmpText(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false })
  const meta = doc.catalog.lookup(PDFName.of('Metadata'))
  return meta instanceof PDFRawStream ? new TextDecoder().decode(decodePDFRawStream(meta).decode()) : ''
}

/** The file claims PDF/A-2 at `level`, and the check finds nothing to fix and nothing that stops it. */
export async function expectPdfA(bytes: Uint8Array, name: string, level: '2b' | '2u' = '2b'): Promise<void> {
  const r = await checkPdfA(bytes)
  expect(r.blockers).toEqual([])
  expect(r.claimed).toBe(`PDF/A-${level}`)
  const out = process.env['PRESS_PDFA_OUT']
  if (out) {
    mkdirSync(out, { recursive: true })
    writeFileSync(join(out, name), bytes)
  }
}

export async function expectNoClaim(bytes: Uint8Array): Promise<void> {
  expect(await xmpText(bytes)).not.toMatch(/pdfaid:/)
}
