import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFStream, PDFString } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { addAnnotations, markRedactions, readRedactionMarks } from '@shared/pdf/annotate'
import { PdfError } from '@shared/pdf/errors'
import { withPdfJs } from '@shared/pdf/pdfjs'
import { extractItems, findQuote } from '@shared/pdf/text'
import { makePdf, pageTexts, pdfFixture } from './helpers'

const fails = async (p: Promise<unknown>): Promise<PdfError> => {
  try {
    await p
  } catch (e) {
    expect(e).toBeInstanceOf(PdfError)
    return e as PdfError
  }
  throw new Error('did not throw')
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Annot = any

/** The annotations pdf.js sees on a page: what a reader shows. */
async function seen(bytes: Uint8Array, page: number): Promise<Annot[]> {
  return withPdfJs(bytes, {}, async (doc) => (await doc.getPage(page)).getAnnotations() as Promise<Annot[]>)
}

/** The raw annotation dictionaries of a page. */
async function raw(bytes: Uint8Array, page: number): Promise<PDFDict[]> {
  const doc = await PDFDocument.load(bytes)
  const annots = doc.getPage(page - 1).node.Annots()
  return annots ? Array.from({ length: annots.size() }, (_, i) => annots.lookup(i, PDFDict)) : []
}

const author = { author: 'Casey' }

describe('highlight', () => {
  it('writes a /Highlight with QuadPoints over the quote, which a reader sees', async () => {
    const out = await addAnnotations(pdfFixture('text.pdf'), [{ kind: 'highlight', quote: 'quick brown fox', text: 'Good line' }], author)
    const [a] = await seen(out, 1)
    expect(a.subtype).toBe('Highlight')
    expect(a.titleObj.str).toBe('Casey')
    expect(a.contentsObj.str).toBe('Good line')
    expect([...a.color]).toEqual([255, 235, 59])
    expect(a.quadPoints).toHaveLength(8) // one box: eight numbers
    const [hit] = findQuote(await extractItems(pdfFixture('text.pdf')), 'quick brown fox', 1)
    const r = hit.rects[0]
    expect(a.rect[0]).toBeCloseTo(r.x, 1)
    expect(a.rect[1]).toBeCloseTo(r.y, 1)
    expect(a.rect[2]).toBeCloseTo(r.x + r.w, 1)
    expect(a.rect[3]).toBeCloseTo(r.y + r.h, 1)
  })

  it('writes the dictionary entries any reader needs, with an appearance', async () => {
    const out = await addAnnotations(pdfFixture('text.pdf'), [{ kind: 'highlight', page: 2, rect: { x: 100, y: 500, w: 120, h: 14 } }], author)
    const [d] = await raw(out, 2)
    expect((d.get(PDFName.of('Subtype')) as PDFName).decodeText()).toBe('Highlight')
    expect((d.lookup(PDFName.of('QuadPoints'), PDFArray).asArray() as PDFNumber[]).map((n) => n.asNumber())).toEqual([100, 514, 220, 514, 100, 500, 220, 500])
    expect((d.lookup(PDFName.of('T')) as PDFHexString).decodeText()).toBe('Casey')
    expect(d.lookup(PDFName.of('F'), PDFNumber).asNumber()).toBe(4)
    const n = d.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFStream)
    expect(n.getContentsSize()).toBeGreaterThan(10)
    expect((n.dict.lookup(PDFName.of('Subtype')) as PDFName).decodeText()).toBe('Form')
  })

  it('takes a color by name or code, and says when it is neither', async () => {
    const out = await addAnnotations(pdfFixture('text.pdf'), [
      { kind: 'highlight', quote: 'Field Notes', color: 'green' },
      { kind: 'highlight', quote: 'lazy dog', color: '#FF0000' },
      { kind: 'highlight', quote: 'foxes', color: '#0f0' }
    ], author)
    expect((await seen(out, 1)).map((a) => [...a.color])).toEqual([[140, 230, 115], [255, 0, 0], [0, 255, 0]])
    expect((await fails(addAnnotations(pdfFixture('text.pdf'), [{ kind: 'highlight', quote: 'foxes', color: 'mauve-ish' }], author))).message).toBe(
      '"mauve-ish" isn\'t a color; use a name like yellow or a code like #FFEB3B.'
    )
  })

  it('puts one box per line when a quote runs over a line break', async () => {
    const base = await makePdf([{ lines: ['The quick brown fox', 'jumps over the lazy dog'] }])
    const out = await addAnnotations(base, [{ kind: 'highlight', quote: 'fox jumps' }], author)
    expect((await seen(out, 1))[0].quadPoints).toHaveLength(16) // two boxes
  })
})

describe('note and free text', () => {
  it('adds a note at a corner when only a page is given, and beside a quote when there is one', async () => {
    const out = await addAnnotations(pdfFixture('text.pdf'), [
      { kind: 'note', page: 3, text: 'Check the numbers' },
      { kind: 'note', quote: 'Jane Q. Public', text: 'Who is this?' }
    ], author)
    const [corner] = await seen(out, 3)
    expect(corner.subtype).toBe('Text')
    expect(corner.contentsObj.str).toBe('Check the numbers')
    expect(corner.rect[0]).toBe(20)
    expect(corner.rect[3]).toBe(792 - 20)
    const [beside] = await seen(out, 2)
    expect(beside.contentsObj.str).toBe('Who is this?')
    const [hit] = findQuote(await extractItems(pdfFixture('text.pdf')), 'Jane Q. Public')
    expect(beside.rect[0]).toBeLessThan(hit.rects[0].x) // in the margin to the left of the quote
    expect(beside.rect[3]).toBeCloseTo(hit.rects[0].y + hit.rects[0].h, 1)
    expect(beside.titleObj.str).toBe('Casey')
  })

  it('adds free text in a rectangle with a /DA, and under a quote when given one', async () => {
    const out = await addAnnotations(pdfFixture('text.pdf'), [
      { kind: 'free_text', page: 1, rect: { x: 300, y: 500, w: 200, h: 60 }, text: 'Reviewed by Casey', color: 'blue' },
      { kind: 'free_text', quote: 'Closing Page', text: 'Rename this page to something that explains what is on it' }
    ], author)
    const [box] = await seen(out, 1)
    expect(box.subtype).toBe('FreeText')
    expect(box.contentsObj.str).toBe('Reviewed by Casey')
    const [d] = await raw(out, 1)
    expect((d.lookup(PDFName.of('DA'), PDFString) as PDFString).decodeText()).toBe('/Helv 12 Tf 0.5 0.75 1 rg')
    const [under] = await seen(out, 3)
    expect(under.rect[3]).toBeLessThan(700)
    expect(under.rect[2] - under.rect[0]).toBeGreaterThanOrEqual(160)
  })

  it('keeps accents and quotation marks in the text', async () => {
    const text = 'Café – “quoted” ✓'
    const out = await addAnnotations(pdfFixture('text.pdf'), [{ kind: 'note', page: 1, text }], author)
    expect((await seen(out, 1))[0].contentsObj.str).toBe(text)
  })
})

describe('finding the target', () => {
  it('makes you choose when a quote appears more than once', async () => {
    const base = await makePdf([{ lines: ['red fox'] }, { lines: ['a red fox, a red fox'] }])
    expect((await fails(addAnnotations(base, [{ kind: 'highlight', quote: 'red fox' }], author))).message).toBe('Quote "red fox" appears 3 times; add "occurrence" (1-3) or "all", or give a page.')
    expect((await seen(await addAnnotations(base, [{ kind: 'highlight', quote: 'red fox', occurrence: 3 }], author), 2)).length).toBe(1)
    const all = await addAnnotations(base, [{ kind: 'highlight', quote: 'red fox', occurrence: 'all' }], author)
    expect([(await seen(all, 1)).length, (await seen(all, 2)).length]).toEqual([1, 2])
    expect((await fails(addAnnotations(base, [{ kind: 'highlight', quote: 'red fox', occurrence: 4 }], author))).message).toBe('Quote "red fox" appears 3 times; use an occurrence from 1 to 3.')
    expect((await seen(await addAnnotations(base, [{ kind: 'highlight', quote: 'red fox', page: 1 }], author), 1)).length).toBe(1)
  })

  it('says when the quote is not there', async () => {
    expect((await fails(addAnnotations(pdfFixture('text.pdf'), [{ kind: 'highlight', quote: 'purple elephant' }], author))).message).toBe(
      '"purple elephant" isn\'t in the PDF; check the spelling, or give a page and rect.'
    )
    expect((await fails(addAnnotations(pdfFixture('text.pdf'), [{ kind: 'highlight', quote: 'Secret code', page: 1 }], author))).message).toContain("isn't on page 1")
  })

  it('checks pages, rectangles and what each kind needs', async () => {
    const t = pdfFixture('text.pdf')
    const rect = { x: 0, y: 0, w: 10, h: 10 }
    expect((await fails(addAnnotations(t, [{ kind: 'highlight', page: 9, rect }], author))).message).toBe("Page 9 doesn't exist; the PDF has 3 pages.")
    expect((await fails(addAnnotations(t, [{ kind: 'highlight', rect }], author))).message).toBe('Give the page for an annotation that uses a rect.')
    expect((await fails(addAnnotations(t, [{ kind: 'highlight', page: 1, rect: { ...rect, w: 0 } }], author))).message).toBe('A rect needs a width and a height above zero.')
    expect((await fails(addAnnotations(t, [{ kind: 'highlight', page: 1 }], author))).message).toBe('A highlight needs a quote, or a page and a rect.')
    expect((await fails(addAnnotations(t, [{ kind: 'note', page: 1 }], author))).message).toBe('A note needs text.')
    expect((await fails(addAnnotations(t, [{ kind: 'free_text', page: 1, text: 'x' }], author))).message).toBe('Free text needs a quote to sit under, or a page and a rect.')
    expect((await fails(addAnnotations(t, [{ kind: 'highlight' }], author))).message).toBe('Each item needs a quote, or a page and a rect.')
    expect((await fails(addAnnotations(t, [], author))).code).toBe('input')
    expect((await fails(addAnnotations(t, [{ kind: 'stamp' } as never], author))).code).toBe('input')
  })

  it('keeps the page text and existing annotations, and does not change its input', async () => {
    const input = pdfFixture('form.pdf')
    const copy = input.slice()
    const out = await addAnnotations(input, [{ kind: 'note', page: 1, text: 'hi' }], author)
    expect(input).toEqual(copy)
    expect((await seen(out, 1)).filter((a) => a.subtype === 'Widget')).toHaveLength(10)
    expect(await pageTexts(out)).toEqual(await pageTexts(input))
  })
})

describe('redaction marks', () => {
  it('writes /Redact annotations that carry the reason, and reads them back', async () => {
    const out = await markRedactions(pdfFixture('text.pdf'), [
      { quote: 'Jane Q. Public', reason: 'Personal name' },
      { page: 3, rect: { x: 72, y: 600, w: 100, h: 20 }, reason: 'Not for release' }
    ], author)
    const [d] = await raw(out, 2)
    expect((d.get(PDFName.of('Subtype')) as PDFName).decodeText()).toBe('Redact')
    expect((d.lookup(PDFName.of('Contents')) as PDFHexString).decodeText()).toBe('Personal name')
    const marks = await readRedactionMarks(out)
    expect(marks.map((m) => [m.page, m.reason])).toEqual([[2, 'Personal name'], [3, 'Not for release']])
    const [hit] = findQuote(await extractItems(pdfFixture('text.pdf')), 'Jane Q. Public')
    // The box is wider than the words, so that a box that stops short can't leave letters showing.
    expect(marks[0].rect.x).toBeLessThan(hit.rects[0].x)
    expect(marks[0].rect.x + marks[0].rect.w).toBeGreaterThan(hit.rects[0].x + hit.rects[0].w)
    expect(marks[1].rect).toEqual({ x: 72, y: 600, w: 100, h: 20 })
  })

  it('gives one mark per line for a quote that wraps', async () => {
    const base = await makePdf([{ lines: ['The quick brown fox', 'jumps over the lazy dog'] }])
    const marks = await readRedactionMarks(await markRedactions(base, [{ quote: 'fox jumps', reason: 'x' }], author))
    expect(marks).toHaveLength(2)
    expect(marks[0].rect.y).toBeGreaterThan(marks[1].rect.y)
  })

  it('needs a reason for every mark', async () => {
    expect((await fails(markRedactions(pdfFixture('text.pdf'), [{ quote: 'Jane', reason: '  ' }], author))).message).toBe('Give a reason for each redaction mark.')
    expect(await readRedactionMarks(pdfFixture('text.pdf'))).toEqual([])
  })

  it('only marks: the text is still in the file', async () => {
    const out = await markRedactions(pdfFixture('text.pdf'), [{ quote: 'TANGO-4471', reason: 'code' }], author)
    expect((await pageTexts(out))[1]).toContain('TANGO-4471')
  })
})
