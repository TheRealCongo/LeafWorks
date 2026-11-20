import { describe, expect, it } from 'vitest'
import { PdfError } from '@shared/pdf/errors'
import { pdfInfo } from '@shared/pdf/info'
import { burnIn } from '@shared/pdf/sign'
import { findImages } from '@shared/pdf/text'
import { JPEG_1X1, makePdf, pageTexts, pdfFixture, png } from './helpers'

describe('burnIn', () => {
  it('draws a picture, typed text and the date into the page content, with no annotation', async () => {
    const out = await burnIn(pdfFixture('text.pdf'), [
      { kind: 'image', page: 1, rect: { x: 100, y: 100, w: 160, h: 80 }, image: png(160, 80) },
      { kind: 'text', page: 2, rect: { x: 100, y: 300, w: 200, h: 20 }, text: 'Jane Q. Public' },
      { kind: 'date', page: 3, rect: { x: 100, y: 300, w: 120, h: 20 }, text: '18 Oct 2026' }
    ])
    expect(await findImages(out)).toEqual([{ page: 1, x: 100, y: 100, w: 160, h: 80 }])
    const texts = await pageTexts(out)
    expect(texts[1]).toContain('Jane Q. Public')
    expect(texts[2]).toContain('18 Oct 2026')
    expect((await pdfInfo(out)).annotationCount).toBe(0)
  })

  it('draws a check mark and a cross mark as page content', async () => {
    const out = await burnIn(pdfFixture('text.pdf'), [
      { kind: 'check', page: 1, rect: { x: 100, y: 500, w: 14, h: 14 } },
      { kind: 'cross', page: 1, rect: { x: 130, y: 500, w: 14, h: 14 } }
    ])
    expect((await pdfInfo(out)).pageCount).toBe(3)
    expect((await pageTexts(out))[0]).toContain('Field Notes')
  })

  it('draws a picture upright on a page that is turned', async () => {
    const base = await makePdf([{ lines: ['x'], size: [300, 500], rotate: 90 }])
    const out = await burnIn(base, [{ kind: 'image', page: 1, rect: { x: 100, y: 100, w: 100, h: 40 }, image: png(100, 40) }])
    const [box] = await findImages(out)
    // The box is 100 wide and 40 high in the page's own coordinates, so a reader sees it 40 wide and 100 high. The
    // 100 by 40 picture is drawn upright inside that: 40 by 16 as seen, which is 16 by 40 in the page's own terms.
    expect(box.w).toBeCloseTo(16, 3)
    expect(box.h).toBeCloseTo(40, 3)
    expect(box.x + box.w / 2).toBeCloseTo(150, 3)
    expect(box.y + box.h / 2).toBeCloseTo(120, 3)
  })

  it('takes a JPG, and keeps the input as it was', async () => {
    const input = pdfFixture('text.pdf')
    const copy = input.slice()
    const out = await burnIn(input, [{ kind: 'image', page: 2, rect: { x: 50, y: 50, w: 40, h: 40 }, image: JPEG_1X1 }])
    expect(await findImages(out)).toEqual([{ page: 2, x: 50, y: 50, w: 40, h: 40 }])
    expect(input).toEqual(copy)
  })

  it('explains what is wrong', async () => {
    const box = { x: 0, y: 0, w: 10, h: 10 }
    await expect(burnIn(pdfFixture('text.pdf'), [])).rejects.toBeInstanceOf(PdfError)
    await expect(burnIn(pdfFixture('text.pdf'), [{ kind: 'check', page: 4, rect: box }])).rejects.toThrow("Page 4 doesn't exist")
    await expect(burnIn(pdfFixture('text.pdf'), [{ kind: 'check', page: 1, rect: { ...box, h: 0 } }])).rejects.toThrow('height above zero')
    await expect(burnIn(pdfFixture('text.pdf'), [{ kind: 'image', page: 1, rect: box, image: new Uint8Array([1, 2, 3]) }])).rejects.toThrow('PNG or JPG')
  })
})
