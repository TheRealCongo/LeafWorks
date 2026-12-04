import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { addAnnotations, markRedactions, readRedactionMarks, redactionAnnots, removeRedactAnnots } from '@shared/pdf/annotate'
import { PdfError } from '@shared/pdf/errors'
import { pdfInfo } from '@shared/pdf/info'
import { withPdfJs } from '@shared/pdf/pdfjs'
import { fileHolds, makePdf, pdfFixture, png } from './helpers'

const author = { author: 'Casey' }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Annot = any
const seen = (bytes: Uint8Array, page: number): Promise<Annot[]> => withPdfJs(bytes, {}, async (doc) => (await doc.getPage(page)).getAnnotations() as Promise<Annot[]>)

describe('underline and strike-through', () => {
  it('write /Underline and /StrikeOut over the quote, with the author', async () => {
    const out = await addAnnotations(pdfFixture('text.pdf'), [
      { kind: 'underline', quote: 'quick brown fox' },
      { kind: 'strike', quote: 'lazy dog', text: 'cut' }
    ], author)
    const found = await seen(out, 1)
    expect(found.map((a) => a.subtype).sort()).toEqual(['StrikeOut', 'Underline'])
    for (const a of found) {
      expect(a.titleObj.str).toBe('Casey')
      expect(a.quadPoints).toHaveLength(8)
    }
    expect((await pdfInfo(out)).annotationTypes).toEqual({ Underline: 1, StrikeOut: 1 })
  })
})

describe('ink', () => {
  it('writes an /Ink with its strokes and a drawn look', async () => {
    const strokes = [
      [{ x: 100, y: 100 }, { x: 140, y: 130 }, { x: 180, y: 100 }],
      [{ x: 100, y: 200 }, { x: 180, y: 200 }]
    ]
    const out = await addAnnotations(pdfFixture('text.pdf'), [{ kind: 'ink', page: 2, strokes, width: 3, color: 'blue' }], author)
    const [a] = await seen(out, 2)
    expect(a.subtype).toBe('Ink')
    expect(a.titleObj.str).toBe('Casey')
    expect(a.inkLists).toHaveLength(2)
    expect(a.inkLists[0]).toHaveLength(6) // three points, as x and y
    expect(a.rect[0]).toBeLessThan(100)
    expect(a.rect[2]).toBeGreaterThan(180)
    const doc = await PDFDocument.load(out)
    const dict = doc.getPage(1).node.Annots()?.lookup(0, PDFDict) as PDFDict
    expect(dict.get(PDFName.of('AP'))).toBeDefined()
  })

  it('asks for strokes', async () => {
    await expect(addAnnotations(pdfFixture('text.pdf'), [{ kind: 'ink', page: 1, strokes: [] }], author)).rejects.toBeInstanceOf(PdfError)
    await expect(addAnnotations(pdfFixture('text.pdf'), [{ kind: 'ink', page: 1, strokes: [[{ x: 1, y: 1 }]], width: 99 }], author)).rejects.toThrow('Ink width')
  })
})

describe('stamps', () => {
  it('writes a text stamp with its words, the author and the date', async () => {
    const out = await addAnnotations(pdfFixture('text.pdf'), [{ kind: 'stamp', page: 1, rect: { x: 300, y: 600, w: 200, h: 60 }, label: 'Approved', date: '18 Oct 2026' }], author)
    const [a] = await seen(out, 1)
    expect(a.subtype).toBe('Stamp')
    expect(a.contentsObj.str).toBe('Approved')
    expect(a.titleObj.str).toBe('Casey')
    expect(a.rect).toEqual([300, 600, 500, 660])
    const doc = await PDFDocument.load(out)
    const dict = doc.getPage(0).node.Annots()?.lookup(0, PDFDict) as PDFDict
    expect(dict.get(PDFName.of('AP'))).toBeDefined()
  })

  it('writes a picture stamp', async () => {
    const out = await addAnnotations(pdfFixture('text.pdf'), [{ kind: 'stamp', page: 3, rect: { x: 50, y: 50, w: 120, h: 60 }, image: png(40, 20) }], author)
    expect((await pdfInfo(out)).annotationTypes).toEqual({ Stamp: 1 })
  })

  it('needs a place and something to show', async () => {
    await expect(addAnnotations(pdfFixture('text.pdf'), [{ kind: 'stamp', page: 1, label: 'DRAFT' }], author)).rejects.toThrow('page and a rect')
    await expect(addAnnotations(pdfFixture('text.pdf'), [{ kind: 'stamp', page: 1, rect: { x: 1, y: 1, w: 50, h: 20 } }], author)).rejects.toThrow('label or a picture')
    await expect(addAnnotations(pdfFixture('text.pdf'), [{ kind: 'stamp', page: 1, rect: { x: 1, y: 1, w: 50, h: 20 }, image: new Uint8Array([1, 2, 3]) }], author)).rejects.toThrow('PNG or JPG')
  })
})

describe('redaction marks in the file', () => {
  it('lists them with their place and reason, and removes the ones named', async () => {
    const base = await makePdf([{ lines: ['Name: Jane Doe', 'Code 4471'] }, { lines: ['Other page'] }])
    const marked = await markRedactions(base, [
      { quote: 'Jane Doe', reason: 'Privacy' },
      { quote: 'Code 4471', reason: 'ReasonCodeX' },
      { page: 2, rect: { x: 10, y: 10, w: 50, h: 20 }, reason: 'Box' }
    ], author)
    const list = await redactionAnnots(marked)
    expect(list.map((a) => [a.page, a.reason])).toEqual([[1, 'Privacy'], [1, 'ReasonCodeX'], [2, 'Box']])
    expect(list[0].rects).toHaveLength(1)
    const out = await removeRedactAnnots(marked, [{ page: 1, index: list[1].index }])
    expect((await readRedactionMarks(out)).map((m) => m.reason)).toEqual(['Privacy', 'Box'])
    expect(await fileHolds(marked, 'ReasonCodeX')).toBe(true)
    expect(await fileHolds(out, 'ReasonCodeX')).toBe(false)
    const none = await removeRedactAnnots(marked, list.map((a) => ({ page: a.page, index: a.index })))
    expect(await readRedactionMarks(none)).toEqual([])
  })

  it('refuses a page that is not there', async () => {
    await expect(removeRedactAnnots(pdfFixture('text.pdf'), [{ page: 9, index: 0 }])).rejects.toBeInstanceOf(PdfError)
  })
})

describe('shapes', () => {
  it('writes a rectangle, an oval, a cloud, a line and an arrow, each with its own appearance', async () => {
    const base = await makePdf([{ lines: ['Shapes page'] }])
    const at = (x: number, y: number) => ({ x, y })
    const out = await addAnnotations(base, [
      { kind: 'shape', shape: 'square', page: 1, rect: { x: 72, y: 600, w: 100, h: 50 } },
      { kind: 'shape', shape: 'circle', page: 1, rect: { x: 200, y: 600, w: 80, h: 80 }, color: 'blue' },
      { kind: 'shape', shape: 'cloud', page: 1, rect: { x: 300, y: 600, w: 120, h: 60 }, text: 'Check this area' },
      { kind: 'shape', shape: 'line', page: 1, from: at(72, 500), to: at(272, 500), width: 3 },
      { kind: 'shape', shape: 'arrow', page: 1, from: at(72, 450), to: at(272, 400) }
    ], { author: 'Tester' })
    const doc = await PDFDocument.load(out)
    const annots = doc.getPage(0).node.Annots()!
    const dicts = Array.from({ length: annots.size() }, (_, i) => annots.lookup(i, PDFDict))
    expect(dicts.map((d) => d.get(PDFName.of('Subtype'))!.toString())).toEqual(['/Square', '/Circle', '/Square', '/Line', '/Line'])
    expect(dicts[2].lookup(PDFName.of('BE'), PDFDict).get(PDFName.of('S'))!.toString()).toBe('/C')
    expect(dicts[4].lookup(PDFName.of('LE'), PDFArray).get(1).toString()).toBe('/OpenArrow')
    expect(dicts[3].lookup(PDFName.of('LE'), PDFArray).get(1).toString()).toBe('/None')
    for (const d of dicts) expect(d.lookup(PDFName.of('AP'), PDFDict).get(PDFName.of('N'))).toBeTruthy()
    await expect(addAnnotations(base, [{ kind: 'shape', shape: 'arrow', page: 1 }], { author: 'T' })).rejects.toThrow('"from" and "to"')
  })
})
