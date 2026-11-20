import { describe, expect, it } from 'vitest'
import { PdfError } from '@shared/pdf/errors'
import { addAnnotations } from '@shared/pdf/annotate'
import { pdfInfo } from '@shared/pdf/info'
import { rotate } from '@shared/pdf/pageOps'
import { buildBigPdf } from '../../../scripts/make-pdf-fixtures.mjs'
import { makePdf, pdfFixture } from './helpers'

describe('pdfInfo', () => {
  it('reads pages, sizes, metadata and the text layer of a text PDF', async () => {
    const info = await pdfInfo(pdfFixture('text.pdf'))
    expect(info).toMatchObject({
      encrypted: false,
      locked: false,
      pageCount: 3,
      title: 'Text fixture',
      author: 'Fixture Author',
      subject: 'Test file',
      keywords: 'press fixture',
      creator: 'Press fixtures',
      producer: 'pdf-lib',
      created: '2026-01-02T03:04:05.000Z',
      modified: '2026-01-02T03:04:05.000Z',
      fields: [],
      annotationCount: 0,
      annotationTypes: {},
      hasTextLayer: [true, true, true]
    })
    expect(info.pages).toEqual([1, 2, 3].map((page) => ({ page, width: 612, height: 792, rotation: 0 })))
  })

  it('says which pages are scans', async () => {
    const info = await pdfInfo(pdfFixture('scanned.pdf'))
    expect(info.hasTextLayer).toEqual([false, false])
    const mixed = await makePdf([{ lines: ['words'] }, {}, { lines: ['more words'] }])
    expect((await pdfInfo(mixed)).hasTextLayer).toEqual([true, false, true])
  })

  it('lists the form fields with their values and options', async () => {
    const info = await pdfInfo(pdfFixture('form.pdf'))
    expect(info.fields.map((f) => f.name)).toEqual(['Full Name', 'Notes', 'Agree', 'Colour', 'Country', 'Skills', 'Submit', 'Signature'])
    expect(info.fields[3]).toMatchObject({ name: 'Colour', type: 'radio', value: null, options: ['Red', 'Green', 'Blue'] })
    expect(info.annotationTypes).toEqual({ Widget: 10 })
  })

  it('reports the size a reader shows for a turned page', async () => {
    const info = await pdfInfo(await rotate(await makePdf([{ lines: ['x'], size: [300, 500] }]), '1', 90))
    expect(info.pages[0]).toEqual({ page: 1, width: 500, height: 300, rotation: 90 })
  })

  it('counts annotations by type, not counting pop-ups', async () => {
    const out = await addAnnotations(
      pdfFixture('text.pdf'),
      [
        { kind: 'highlight', quote: 'quick brown' },
        { kind: 'note', page: 2, text: 'Check this' },
        { kind: 'free_text', page: 3, rect: { x: 72, y: 500, w: 200, h: 40 }, text: 'Hello' }
      ],
      { author: 'Tester' }
    )
    const info = await pdfInfo(out)
    expect(info.annotationCount).toBe(3)
    expect(info.annotationTypes).toEqual({ Highlight: 1, Text: 1, FreeText: 1 })
  })

  it('answers for an encrypted PDF, and reads it with the password', async () => {
    const locked = await pdfInfo(pdfFixture('encrypted.pdf'))
    expect(locked).toMatchObject({ encrypted: true, locked: true, pageCount: 0, pages: [] })
    const open = await pdfInfo(pdfFixture('encrypted.pdf'), { password: 'press' })
    expect(open).toMatchObject({ encrypted: true, locked: false, pageCount: 3, title: 'Text fixture', hasTextLayer: [true, true, true] })
    expect(open.pages).toHaveLength(3)
    await expect(pdfInfo(pdfFixture('encrypted.pdf'), { password: 'wrong' })).rejects.toMatchObject({ code: 'encrypted' })
  })

  it('throws a plain error for a damaged file', async () => {
    const e = await pdfInfo(pdfFixture('broken.pdf')).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(PdfError)
    expect((e as PdfError).code).toBe('broken')
  })

  it('skips the text when asked, which is the quick path for a long file', async () => {
    const big = await buildBigPdf(300)
    const quick = await pdfInfo(big, { skipText: true })
    expect(quick.pageCount).toBe(300)
    expect(quick.hasTextLayer.every((t) => t === false)).toBe(true)
  }, 30000)

  it('reads the text layer of every page of a 300 page file', async () => {
    const info = await pdfInfo(await buildBigPdf(300))
    expect(info.hasTextLayer).toHaveLength(300)
    expect(info.hasTextLayer.every(Boolean)).toBe(true)
  }, 60000)
})
