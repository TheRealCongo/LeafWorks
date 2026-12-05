import { PDFDocument, PDFName, PDFString } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { PdfError } from '@shared/pdf/errors'
import { readProperties, writeProperties } from '@shared/pdf/properties'
import { makePdf, pdfFixture } from './helpers'

const N = (s: string) => PDFName.of(s)

describe('readProperties', () => {
  it('reads the description of a PDF', async () => {
    const p = await readProperties(pdfFixture('text.pdf'))
    expect(p).toMatchObject({ title: 'Text fixture', author: 'Fixture Author', subject: 'Test file', pageCount: 3, layout: null, openPage: 1, showOutline: false, tagged: false, signed: false, standard: null, lang: null })
  })

  it('reads tagged, language, signed and a PDF/A claim', async () => {
    const doc = await PDFDocument.load(await makePdf([{ lines: ['x'] }]), { updateMetadata: false })
    doc.catalog.set(N('MarkInfo'), doc.context.obj({ Marked: true }))
    doc.catalog.set(N('Lang'), PDFString.of('en-US'))
    const sig = doc.context.obj({ FT: 'Sig', T: PDFString.of('Sign'), V: { Type: 'Sig', Filter: 'Adobe.PPKLite' } })
    doc.catalog.set(N('AcroForm'), doc.context.obj({ Fields: [doc.context.register(sig)] }))
    const xmp = doc.context.stream('<rdf:Description xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdfaid:part="1" pdfaid:conformance="B"/>', { Type: 'Metadata', Subtype: 'XML' })
    doc.catalog.set(N('Metadata'), doc.context.register(xmp))
    const p = await readProperties(await doc.save())
    expect(p).toMatchObject({ tagged: true, lang: 'en-US', signed: true, standard: 'PDF/A-1b' })
  })

  it('reads a PDF/A claim without a level as the part alone', async () => {
    const doc = await PDFDocument.load(await makePdf([{ lines: ['x'] }]), { updateMetadata: false })
    const xmp = doc.context.stream('<rdf:Description xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"><pdfaid:part>2</pdfaid:part></rdf:Description>', { Type: 'Metadata', Subtype: 'XML' })
    doc.catalog.set(N('Metadata'), doc.context.register(xmp))
    expect((await readProperties(await doc.save())).standard).toBe('PDF/A-2')
  })

  it('does not call an empty signature field signed', async () => {
    const doc = await PDFDocument.load(await makePdf([{ lines: ['x'] }]), { updateMetadata: false })
    const sig = doc.context.obj({ FT: 'Sig', T: 'x' })
    doc.catalog.set(N('AcroForm'), doc.context.obj({ Fields: [doc.context.register(sig)] }))
    expect((await readProperties(await doc.save())).signed).toBe(false)
  })
})

describe('writeProperties', () => {
  it('changes the description and leaves the pages alone', async () => {
    const out = await writeProperties(pdfFixture('text.pdf'), { title: 'New title', author: 'Casey', subject: 'S', keywords: 'a b' }, new Date('2026-10-18T00:00:00Z'))
    const p = await readProperties(out)
    expect(p).toMatchObject({ title: 'New title', author: 'Casey', subject: 'S', keywords: 'a b', pageCount: 3 })
  })

  it('sets the layout, the page it opens at and the outline panel, and takes them back', async () => {
    const set = await writeProperties(pdfFixture('text.pdf'), { layout: 'two-up-cover', openPage: 3, showOutline: true })
    expect(await readProperties(set)).toMatchObject({ layout: 'two-up-cover', openPage: 3, showOutline: true })
    const back = await writeProperties(set, { layout: null, openPage: 1, showOutline: false })
    expect(await readProperties(back)).toMatchObject({ layout: null, openPage: 1, showOutline: false })
    for (const layout of ['single', 'continuous', 'two-up'] as const) {
      expect((await readProperties(await writeProperties(pdfFixture('text.pdf'), { layout }))).layout).toBe(layout)
    }
  })

  it('refuses a page that is not there', async () => {
    await expect(writeProperties(pdfFixture('text.pdf'), { openPage: 9 })).rejects.toBeInstanceOf(PdfError)
  })

  it('drops the XMP packet when the description changes, so no reader shows the old title', async () => {
    const doc = await PDFDocument.load(await makePdf([{ lines: ['x'] }]), { updateMetadata: false })
    doc.setTitle('Old')
    doc.catalog.set(N('Metadata'), doc.context.register(doc.context.stream('<dc:title>OldXmp</dc:title>', { Type: 'Metadata', Subtype: 'XML' })))
    const out = await writeProperties(await doc.save(), { title: 'New' })
    expect(Buffer.from(out).toString('latin1')).not.toContain('OldXmp')
  })
})
