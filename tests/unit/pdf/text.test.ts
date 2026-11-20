import { PDFDocument, StandardFonts } from 'pdf-lib'
import { afterEach, describe, expect, it } from 'vitest'
import { PdfError } from '@shared/pdf/errors'
import { setPdfJs, type PdfJs } from '@shared/pdf/pdfjs'
import { extractItems, extractText, findImages, findQuote, readLayout } from '@shared/pdf/text'
import { TEXT_PAGES } from '../../../scripts/make-pdf-fixtures.mjs'
import { makePdf, pdfFixture } from './helpers'

const fails = async (p: Promise<unknown>): Promise<PdfError> => {
  try {
    await p
  } catch (e) {
    expect(e).toBeInstanceOf(PdfError)
    return e as PdfError
  }
  throw new Error('did not throw')
}

afterEach(() => setPdfJs())

describe('extractText', () => {
  it('gives the text of each page', async () => {
    const pages = await extractText(pdfFixture('text.pdf'))
    expect(pages.map((p) => p.page)).toEqual([1, 2, 3])
    expect(pages.map((p) => p.text)).toEqual(TEXT_PAGES.map((lines) => lines.join('\n')))
  })

  it('reads only the pages asked for, in the order given', async () => {
    const pages = await extractText(pdfFixture('text.pdf'), { pages: '3,1' })
    expect(pages.map((p) => p.page)).toEqual([3, 1])
    expect((await extractText(pdfFixture('text.pdf'), { pages: [2] }))[0].text).toContain('Jane Q. Public')
    expect((await fails(extractText(pdfFixture('text.pdf'), { pages: '9' }))).message).toBe("Page 9 doesn't exist; the PDF has 3 pages.")
  })

  it('gives an empty string for a page that is only pictures', async () => {
    expect((await extractText(pdfFixture('scanned.pdf'))).map((p) => p.text)).toEqual(['', ''])
  })

  it('opens an encrypted PDF with its password, and says what is wrong without it', async () => {
    expect((await extractText(pdfFixture('encrypted.pdf'), { password: 'press', pages: '1' }))[0].text).toContain('Field Notes')
    const none = await fails(extractText(pdfFixture('encrypted.pdf')))
    expect([none.code, none.message]).toEqual(['encrypted', 'This PDF is password protected; open it with its password first.'])
    const wrong = await fails(extractText(pdfFixture('encrypted.pdf'), { password: 'nope' }))
    expect([wrong.code, wrong.message]).toEqual(['encrypted', "That password doesn't open this PDF; try it again."])
  })

  it('says a damaged file is damaged', async () => {
    const e = await fails(extractText(pdfFixture('broken.pdf')))
    expect(e.code).toBe('broken')
  })

  it('does not hand the caller\'s bytes to pdf.js', async () => {
    const bytes = pdfFixture('text.pdf')
    const copy = bytes.slice()
    await extractText(bytes)
    expect(bytes).toEqual(copy)
  })
})

describe('extractItems', () => {
  it('reports position, size and boldness', async () => {
    const items = await extractItems(pdfFixture('text.pdf'), { pages: '1', bold: true })
    const [head, line] = items
    expect(head).toMatchObject({ str: 'Field Notes', page: 1, bold: true })
    expect(head.x).toBeCloseTo(72, 1)
    expect(head.y).toBeCloseTo(700, 1)
    expect(head.size).toBeCloseTo(22, 1)
    expect(head.w).toBeGreaterThan(80)
    expect(line).toMatchObject({ str: 'The quick brown fox jumps over the lazy dog.', bold: false })
    expect(line.size).toBeCloseTo(12, 1)
  })

  it('leaves boldness out unless it is asked for', async () => {
    const [head] = await extractItems(pdfFixture('text.pdf'), { pages: '1' })
    expect(head.bold).toBeUndefined()
  })
})

describe('findQuote', () => {
  it('finds a quotation and puts a box around it', async () => {
    const bytes = await makePdf([{ lines: ['The quick brown fox', 'jumps over the lazy dog'] }])
    const items = await extractItems(bytes)
    const hits = findQuote(items, 'quick brown')
    expect(hits).toHaveLength(1)
    expect(hits[0].page).toBe(1)
    expect(hits[0].rects).toHaveLength(1)
    const doc = await PDFDocument.create()
    const font = await doc.embedFont(StandardFonts.Helvetica)
    const r = hits[0].rects[0]
    expect(r.x).toBeCloseTo(72 + font.widthOfTextAtSize('The ', 12) - 0.5, 0)
    expect(r.w).toBeCloseTo(font.widthOfTextAtSize('quick brown', 12) + 1, 0)
    expect(r.y).toBeLessThan(792 - 100)
    expect(r.y + r.h).toBeGreaterThan(792 - 100 + 8)
  })

  it('follows a quotation over a line break with one box per line', async () => {
    const items = await extractItems(await makePdf([{ lines: ['The quick brown fox', 'jumps over the lazy dog'] }]))
    const [hit] = findQuote(items, 'fox  jumps\n over')
    expect(hit.rects).toHaveLength(2)
    expect(hit.rects[0].y).toBeGreaterThan(hit.rects[1].y)
  })

  it('counts matches, limits them to a page, and ignores case only when it must', async () => {
    const items = await extractItems(await makePdf([{ lines: ['red fox'] }, { lines: ['Red fox and red fox'] }]))
    expect(findQuote(items, 'red fox').map((h) => h.page)).toEqual([1, 2])
    expect(findQuote(items, 'red fox', 2)).toHaveLength(1)
    expect(findQuote(items, 'RED FOX').map((h) => h.page)).toEqual([1, 2, 2])
    expect(findQuote(items, 'blue fox')).toEqual([])
    expect(findQuote(items, '   ')).toEqual([])
  })
})

describe('findImages', () => {
  it('finds the pictures and where they are drawn', async () => {
    const boxes = await findImages(pdfFixture('scanned.pdf'))
    expect(boxes).toEqual([
      { page: 1, x: 0, y: 0, w: 612, h: 792 },
      { page: 2, x: 0, y: 0, w: 612, h: 792 }
    ])
    expect(await findImages(pdfFixture('text.pdf'))).toEqual([])
  })
})

describe('readLayout', () => {
  it('gives each page box and the title', async () => {
    expect(await readLayout(pdfFixture('text.pdf'))).toEqual({
      boxes: [1, 2, 3].map((page) => ({ page, x0: 0, y0: 0, x1: 612, y1: 792 })),
      title: 'Text fixture'
    })
  })
})

describe('the pdf.js loader', () => {
  it('uses the module it is given', async () => {
    const real = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfJs
    let opened = 0
    const wrapped = { ...real, getDocument: (src: Parameters<PdfJs['getDocument']>[0]) => (opened++, real.getDocument(src)) } as PdfJs
    setPdfJs(wrapped, { standardFontDataUrl: undefined })
    await extractText(pdfFixture('text.pdf'), { pages: '1' })
    expect(opened).toBe(1)
  })
})
