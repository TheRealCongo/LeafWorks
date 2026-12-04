import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { toPdfA } from '@shared/pdf/pdfa'
import { makePdf } from './helpers'

describe('toPdfA', () => {
  it('adds the PDF/A-2u XMP, the sRGB output intent and an ID, and keeps the title', async () => {
    const base = await PDFDocument.load(await makePdf([{ lines: ['Archive me'] }]))
    base.setTitle('Field orders')
    const out = await toPdfA(await base.save())
    const doc = await PDFDocument.load(out, { updateMetadata: false })
    const meta = doc.catalog.lookup(PDFName.of('Metadata')) as PDFRawStream
    const xmp = new TextDecoder().decode(decodePDFRawStream(meta).decode())
    expect(xmp).toMatch(/pdfaid:part(="|>)2/)
    expect(xmp).toMatch(/pdfaid:conformance(="|>)U/)
    expect(xmp).toContain('Field orders')
    const intents = doc.catalog.lookup(PDFName.of('OutputIntents'), PDFArray)
    expect(String(intents.lookup(0, PDFDict).get(PDFName.of('S')))).toBe('/GTS_PDFA1')
    expect(doc.context.trailerInfo.ID).toBeTruthy()
    expect(doc.getTitle()).toBe('Field orders')
  })
})
