import { describe, expect, it } from 'vitest'
import { PdfError } from '@shared/pdf/errors'
import { pdfInfo } from '@shared/pdf/info'
import { placeSignature } from '@shared/pdf/sign'
import { findImages } from '@shared/pdf/text'
import { JPEG_1X1, makePdf, pageTexts, pdfFixture, png } from './helpers'

const fails = async (p: Promise<unknown>): Promise<PdfError> => {
  try {
    await p
  } catch (e) {
    expect(e).toBeInstanceOf(PdfError)
    return e as PdfError
  }
  throw new Error('did not throw')
}

describe('placeSignature', () => {
  it('draws the picture into the page content, not as an annotation', async () => {
    const out = await placeSignature(pdfFixture('text.pdf'), 3, { x: 100, y: 200, w: 160, h: 80 }, png(160, 80))
    expect(await findImages(out)).toEqual([{ page: 3, x: 100, y: 200, w: 160, h: 80 }])
    const info = await pdfInfo(out)
    expect(info.annotationCount).toBe(0)
    expect(info.pageCount).toBe(3)
    expect(await pageTexts(out)).toEqual(await pageTexts(pdfFixture('text.pdf')))
  })

  it('keeps the proportions and centres the picture in a box of another shape', async () => {
    const wide = await placeSignature(pdfFixture('text.pdf'), 1, { x: 100, y: 100, w: 300, h: 100 }, png(40, 40))
    expect(await findImages(wide)).toEqual([{ page: 1, x: 200, y: 100, w: 100, h: 100 }])
    const tall = await placeSignature(pdfFixture('text.pdf'), 1, { x: 100, y: 100, w: 100, h: 300 }, png(80, 40))
    expect(await findImages(tall)).toEqual([{ page: 1, x: 100, y: 225, w: 100, h: 50 }])
  })

  it('takes a JPG too', async () => {
    const out = await placeSignature(pdfFixture('text.pdf'), 2, { x: 50, y: 50, w: 40, h: 40 }, JPEG_1X1)
    expect(await findImages(out)).toEqual([{ page: 2, x: 50, y: 50, w: 40, h: 40 }])
  })

  it('lands on a page that is turned, in the page\'s own coordinates', async () => {
    const base = await makePdf([{ lines: ['x'], size: [300, 500], rotate: 90 }])
    const out = await placeSignature(base, 1, { x: 10, y: 20, w: 30, h: 30 }, png(10, 10))
    expect(await findImages(out)).toEqual([{ page: 1, x: 10, y: 20, w: 30, h: 30 }])
  })

  it('does not change its input', async () => {
    const input = pdfFixture('text.pdf')
    const copy = input.slice()
    await placeSignature(input, 1, { x: 0, y: 0, w: 10, h: 10 }, png(2, 2))
    expect(input).toEqual(copy)
  })

  it('explains what is wrong', async () => {
    const box = { x: 0, y: 0, w: 10, h: 10 }
    expect((await fails(placeSignature(pdfFixture('text.pdf'), 4, box, png(2, 2)))).message).toBe("Page 4 doesn't exist; the PDF has 3 pages.")
    expect((await fails(placeSignature(pdfFixture('text.pdf'), 1, box, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])))).message).toBe('The signature must be a PNG or JPG picture.')
    expect((await fails(placeSignature(pdfFixture('text.pdf'), 1, { ...box, w: 0 }, png(2, 2)))).message).toContain('width and a height above zero')
    expect((await fails(placeSignature(pdfFixture('text.pdf'), 1, box, png(2, 2).slice(0, 30)))).code).toBe('input')
  })
})
