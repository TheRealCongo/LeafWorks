// Redaction that keeps the page's text: exactly the marked glyphs leave the drawing and the file while everything
// else stays where it was, and every case the rewrite can't make safe turns the page into a picture with a reason.

import { readFileSync } from 'node:fs'
import fontkit from '@cantoo/fontkit'
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFStream, StandardFonts } from 'pdf-lib'
import { describe, expect, it, vi } from 'vitest'
import { markRedactions, readRedactionMarks } from '@shared/pdf/annotate'

/** When on, the page rewrite is handed marks moved off the page, so it leaves the marked text where it is. */
const sloppy = vi.hoisted(() => ({ on: false }))
vi.mock('@shared/pdf/contentRedact', async (original) => {
  const real = await original<typeof import('@shared/pdf/contentRedact')>()
  return {
    ...real,
    redactPageText: (page: Parameters<typeof real.redactPageText>[0], marks: Rect[]) =>
      real.redactPageText(page, sloppy.on ? marks.map((m) => ({ ...m, x: m.x + 5000 })) : marks)
  }
})
import { interpret, parseOps, readPageContent, readStream } from '@shared/pdf/content'
import { parseToUnicode } from '@shared/pdf/content/fontInfo'
import type { Glyph, PageModel } from '@shared/pdf/content'
import { applyRedactions, keptFromUnder, readMarked, textUnderMarks, type RenderPage } from '@shared/pdf/redact'
import { addTextLayer } from '@shared/pdf/ocr'
import { extractItems, extractText, findQuote } from '@shared/pdf/text'
import type { Rect } from '@shared/pdf/types'
import { fileHolds, pdfFixture, png, renderWithMarks } from './helpers'
import { LIBERATION_SANS, pdfWith, type PageOptions } from './content/fixtures'

const render: RenderPage = async (_, marks) => renderWithMarks(612, 792, 1, marks)

function modelOf(doc: PDFDocument, n = 0): PageModel {
  const c = readPageContent(doc.getPage(n))
  if ('ok' in c) throw new Error(c.why)
  const m = interpret(c, doc.context)
  if ('ok' in m) throw new Error(m.why)
  return m
}

const textOf = (glyphs: Glyph[]): string => glyphs.map((g) => g.text).join('')

/** The box around the glyphs that spell `word` (its `nth` occurrence), descent to ascent, as a person would mark it. */
function around(glyphs: Glyph[], word: string, nth = 0): Rect {
  let at = -1
  for (let k = 0; k <= nth; k++) at = textOf(glyphs).indexOf(word, at + 1)
  if (at < 0) throw new Error(`"${word}" is not on the page`)
  const boxes = glyphs.slice(at, at + word.length).map((g) => g.box)
  const x = Math.min(...boxes.map((b) => b.x))
  const y = Math.min(...boxes.map((b) => b.y))
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y }
}

async function redact(bytes: Uint8Array, rects: Rect[], removeInfo = true): ReturnType<typeof applyRedactions> {
  return applyRedactions(bytes, rects.map((rect) => ({ page: 1, rect })), render, { removeInfo })
}

/** The redacted page's glyphs, read back from the saved file. */
async function glyphsAfter(bytes: Uint8Array): Promise<Glyph[]> {
  return modelOf(await PDFDocument.load(bytes, { updateMetadata: false })).glyphs
}

/** Every glyph not dropped keeps its box (to 1e-6) and its text, in order. */
function samePlaces(before: Glyph[], after: Glyph[]): void {
  expect(textOf(after)).toBe(textOf(before))
  before.forEach((g, i) => {
    for (const k of ['x', 'y', 'w', 'h'] as const) expect(Math.abs(after[i].box[k] - g.box[k])).toBeLessThan(1e-6)
  })
}

/** Every TJ array of the page's drawing, as operands. */
async function tjArrays(bytes: Uint8Array): Promise<unknown[][]> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false })
  const c = readPageContent(doc.getPage(0))
  if ('ok' in c) throw new Error(c.why)
  return parseOps(c.bytes).filter((o) => o.op === 'TJ').map((o) => o.args[0] as unknown[])
}

describe('redaction that keeps the text', () => {
  it('removes exactly the marked words; everything after them stays where it was', async () => {
    const { bytes, doc } = await pdfWith({ F1: StandardFonts.Helvetica }, () =>
      ['BT /F1 12 Tf 72 700 Td (Name: Jane Q. Public lives here.) Tj ET', 'BT /F1 12 Tf 72 670 Td (Second line keeps Jane too.) Tj ET'].join('\n')
    )
    const before = modelOf(doc).glyphs
    const mark = around(before, 'Jane Q. Public')
    const { bytes: out, pages } = await redact(bytes, [mark])
    expect(pages).toEqual([{ page: 1, way: 'text' }])
    const after = await glyphsAfter(out)
    const at = textOf(before).indexOf('Jane Q. Public')
    samePlaces([...before.slice(0, at), ...before.slice(at + 'Jane Q. Public'.length)], after)
    expect(textOf(after)).toBe('Name:  lives here.Second line keeps Jane too.')
    // The same name elsewhere on the page wasn't marked, so it stays.
    expect((await extractText(out))[0].text).toContain('Second line keeps Jane too.')
    expect(await fileHolds(out, 'Q. Public')).toBe(false)
  })

  it('handles Type0 Identity-H text: the words are gone from the drawing as its ToUnicode map reads it', async () => {
    const { bytes, doc } = await pdfWith({ F1: 'Type0' }, (enc) => `BT /F1 12 Tf 72 700 Td ${enc('F1', 'Agent Zulu Whiskey reporting')} Tj ET`)
    const before = modelOf(doc).glyphs
    const { bytes: out, pages } = await redact(bytes, [around(before, 'Zulu Whiskey')])
    expect(pages).toEqual([{ page: 1, way: 'text' }])
    const after = await glyphsAfter(out)
    expect(textOf(after)).toBe('Agent  reporting')
    const at = textOf(before).indexOf('Zulu Whiskey')
    samePlaces([...before.slice(0, at), ...before.slice(at + 12)], after)
    expect((await extractText(out))[0].text).not.toMatch(/Zulu|Whiskey/)
  })

  it('writes each removed run, kerning and word spaces included, as one TJ number', async () => {
    const { bytes, doc } = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 2 Tw 0.5 Tc 72 700 Td [(Agent ) -40 (Jo) 50 (hn) -20 ( Smith) 30 ( ok)] TJ ET')
    const before = modelOf(doc).glyphs
    const { bytes: out } = await redact(bytes, [around(before, 'John Smith')])
    const after = await glyphsAfter(out)
    const at = textOf(before).indexOf('John Smith')
    samePlaces([...before.slice(0, at), ...before.slice(at + 10)], after)
    const arrays = await tjArrays(out)
    for (const arr of arrays) {
      for (let i = 1; i < arr.length; i++) expect(typeof arr[i] === 'number' && typeof arr[i - 1] === 'number', JSON.stringify(arr)).toBe(false)
    }
    expect(await fileHolds(out, 'Jo')).toBe(false)
    expect(await fileHolds(out, 'Smith')).toBe(false)
  })

  it("rewrites ' and \" so the lines after them stay in place", async () => {
    const { bytes, doc } = await pdfWith({ F1: StandardFonts.Helvetica }, () => "BT /F1 12 Tf 14 TL 72 700 Td (First line) Tj (Codename Falcon) ' 3 1 (Falcon again here) \" (Last line) ' ET")
    const before = modelOf(doc).glyphs
    const marks = [around(before, 'Falcon'), around(before, 'Falcon', 1)]
    const { bytes: out, pages } = await redact(bytes, marks)
    expect(pages).toEqual([{ page: 1, way: 'text' }])
    const after = await glyphsAfter(out)
    const keep = before.filter((_, i) => {
      const t = textOf(before)
      const a = t.indexOf('Falcon')
      const b = t.indexOf('Falcon', a + 1)
      return !((i >= a && i < a + 6) || (i >= b && i < b + 6))
    })
    samePlaces(keep, after)
    expect(await fileHolds(out, 'Falcon')).toBe(false)
  })

  it('keeps the next line under tight leading, with marks made the way the Redact pane makes them', async () => {
    const { bytes } = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 12 TL 72 700 Td (Top secret line) Tj (Bottom kept line) \' (Third kept line) \' ET')
    const marked = await markRedactions(bytes, [{ quote: 'Top secret line', reason: 'test' }], { author: 'Test' })
    const marks = await readRedactionMarks(marked)
    const { bytes: out, pages } = await applyRedactions(marked, marks, render, { removeInfo: true })
    expect(pages).toEqual([{ page: 1, way: 'text' }])
    expect(textOf(await glyphsAfter(out))).toBe('Bottom kept lineThird kept line')
    expect(await fileHolds(out, 'secret')).toBe(false)
  })

  it('removes invisible (OCR-style) text under a mark, and makes the page a picture for clipping text', async () => {
    const draw = (tr: number) => (): string => `BT /F1 12 Tf 72 700 Td (Shown words ) Tj ${tr} Tr (hidden secret) Tj 0 Tr ( more) Tj ET`
    const invisible = await pdfWith({ F1: StandardFonts.Helvetica }, draw(3))
    const r = await redact(invisible.bytes, [around(modelOf(invisible.doc).glyphs, 'hidden secret')])
    expect(r.pages).toEqual([{ page: 1, way: 'text' }])
    expect(textOf(await glyphsAfter(r.bytes))).toBe('Shown words  more')
    expect(await fileHolds(r.bytes, 'hidden')).toBe(false)
    for (const tr of [4, 7]) {
      const clipping = await pdfWith({ F1: StandardFonts.Helvetica }, draw(tr))
      const c = await redact(clipping.bytes, [around(modelOf(clipping.doc).glyphs, 'hidden secret')])
      expect(c.pages).toEqual([{ page: 1, way: 'picture', why: 'text used as a clipping path lies under a mark' }])
      expect(await fileHolds(c.bytes, 'hidden')).toBe(false)
    }
  })

  it('strips ActualText, Alt and E around removed words, and makes a picture when they sit in the resources', async () => {
    const inline = await pdfWith({ F1: StandardFonts.Helvetica }, () =>
      'BT /F1 12 Tf 72 700 Td (Kept ) Tj /Span <</ActualText (Real Name Here) /Alt (Alt Name Here) /E (Exp Name Here) /Lang (en)>> BDC (Jane) Tj EMC ( after) Tj ET'
    )
    const r = await redact(inline.bytes, [around(modelOf(inline.doc).glyphs, 'Jane')])
    expect(r.pages).toEqual([{ page: 1, way: 'text' }])
    for (const gone of ['Jane', 'Real Name', 'Alt Name', 'Exp Name']) expect(await fileHolds(r.bytes, gone), gone).toBe(false)
    const back = modelOf(await PDFDocument.load(r.bytes))
    expect(back.marked.map((m) => [m.tag, m.actualText, m.alt, m.expansion, m.props?.Lang !== undefined])).toEqual([['Span', false, false, false, true]])

    const named = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 72 700 Td (Kept ) Tj /Span /P0 BDC (Jane) Tj EMC ET', {
      resources: (d) => ({ Properties: { P0: d.context.obj({ ActualText: 'Real Name Here' }) } })
    })
    const n = await redact(named.bytes, [around(modelOf(named.doc).glyphs, 'Jane')])
    expect(n.pages).toEqual([{ page: 1, way: 'picture', why: 'replacement text for what lies under a mark is stored where LeafWorks can’t remove it' }])
    for (const gone of ['Jane', 'Real Name']) expect(await fileHolds(n.bytes, gone), gone).toBe(false)
  })

  it('removes recognized (OCR) words under a mark with the scan they sit on: the page becomes a picture', async () => {
    const px = 300 / 72
    const words = ['Agent', 'Zulu', 'reporting']
    let x = 72
    const line = {
      words: words.map((text) => {
        const w = { text, x0: x * px, y0: 90 * px, x1: (x + text.length * 6) * px, y1: 100 * px, conf: 90 }
        x += text.length * 6 + 4
        return w
      }),
      baseline: { x0: 72 * px, y0: 100 * px, x1: x * px, y1: 100 * px }
    }
    const scanned = await addTextLayer(pdfFixture('scanned.pdf'), [{ page: 1, widthPx: Math.round(612 * px), heightPx: Math.round(792 * px), lines: [line], confidence: 90 }])
    expect((await extractText(scanned))[0].text).toBe('Agent Zulu reporting')
    const rect = findQuote(await extractItems(scanned), 'Zulu')[0].rects[0]
    const r = await redact(scanned, [rect])
    expect(r.pages).toEqual([{ page: 1, way: 'picture', why: 'a picture lies under a mark' }])
    expect(await fileHolds(r.bytes, 'Zulu')).toBe(false)
    expect((await extractText(r.bytes))[0].text).toBe('')
  })

  it('makes the page a picture when its text uses a Type3 font or another character map', async () => {
    const type3 = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 72 700 Td (Plain secret) Tj /T3 12 Tf (a) Tj ET', {
      resources: (d) => ({ Font: { T3: d.context.obj({ Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 1000, 1000], FontMatrix: [0.001, 0, 0, 0.001, 0, 0], CharProcs: {}, Encoding: {}, FirstChar: 97, LastChar: 97, Widths: [500] }) } })
    })
    const cmap = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 72 700 Td (Plain secret) Tj /C1 12 Tf <0041> Tj ET', {
      resources: (d) => ({ Font: { C1: d.context.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'X', Encoding: 'UniGB-UCS2-H', DescendantFonts: [d.context.obj({ Type: 'Font', Subtype: 'CIDFontType0', BaseFont: 'X' })] }) } })
    })
    for (const [built, why] of [[type3, /Type 3/], [cmap, /character map/]] as const) {
      const r = await redact(built.bytes, [{ x: 70, y: 695, w: 200, h: 15 }])
      expect(r.pages.map((p) => p.way)).toEqual(['picture'])
      expect(r.pages[0].why).toMatch(why)
      expect(await fileHolds(r.bytes, 'secret')).toBe(false)
    }
  })

  it('makes the page a picture, with the reason, when a picture or a form lies under a mark', async () => {
    const text = 'BT /F1 12 Tf 72 700 Td (Caption Secret) Tj ET'
    const image = await pdfWith({ F1: StandardFonts.Helvetica }, () => `${text}\nq 40 0 0 40 300 500 cm /Im0 Do Q`, {
      resources: async (d) => ({ XObject: { Im0: (await d.embedPng(png(2, 2))).ref } })
    })
    const form = await pdfWith({ F1: StandardFonts.Helvetica }, () => `${text}\nq 1 0 0 1 300 500 cm /Fm0 Do Q`, {
      resources: (d) => ({ XObject: { Fm0: d.context.register(d.context.flateStream('0 0 40 40 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 40, 40] })) } })
    })
    const over = { x: 310, y: 510, w: 10, h: 10 }
    const a = await redact(image.bytes, [over, around(modelOf(image.doc).glyphs, 'Secret')])
    expect(a.pages).toEqual([{ page: 1, way: 'picture', why: 'a picture lies under a mark' }])
    const b = await redact(form.bytes, [over])
    expect(b.pages).toEqual([{ page: 1, way: 'picture', why: 'a grouped drawing (form) lies under a mark' }])
    for (const out of [a.bytes, b.bytes]) {
      expect(await fileHolds(out, 'Caption')).toBe(false)
      expect((await extractText(out))[0].text).toBe('')
    }
    // Next to the picture, not on it, the page keeps its text.
    const c = await redact(image.bytes, [around(modelOf(image.doc).glyphs, 'Secret')])
    expect(c.pages).toEqual([{ page: 1, way: 'text' }])
    expect(textOf(await glyphsAfter(c.bytes))).toBe('Caption ')
  })

  it('makes the page a picture when outlined text, a tiling pattern or a soft mask lies under a mark', async () => {
    const font = { F1: StandardFonts.Helvetica }
    const mark = { x: 70, y: 690, w: 200, h: 20 }
    const outlined = await pdfWith(font, () => 'BT /F1 12 Tf 72 720 Td (Kept) Tj ET\n80 695 m 90 705 l 100 695 l f')
    const pattern = await pdfWith(font, () => 'BT /F1 12 Tf 72 720 Td (Kept) Tj ET\n/Pattern cs /P0 scn 60 680 300 40 re f', {
      resources: (d) => ({
        Pattern: {
          P0: d.context.register(
            d.context.flateStream('BT /F1 6 Tf 0 2 Td (CELLSECRET) Tj ET', { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 60, 10], XStep: 60, YStep: 10, Resources: { Font: { F1: d.getForm().getDefaultFont().ref } } })
          )
        }
      })
    })
    const masked = await pdfWith(font, () => 'BT /F1 12 Tf 72 720 Td (Kept) Tj ET\nq /GS0 gs 60 680 300 40 re f Q', {
      resources: (d) => {
        const group = d.context.register(
          d.context.flateStream('BT /F1 8 Tf 70 695 Td (MASKSECRET) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 612, 792], Group: { S: 'Transparency', CS: 'DeviceGray' }, Resources: { Font: { F1: d.getForm().getDefaultFont().ref } } })
        )
        return { ExtGState: { GS0: d.context.obj({ Type: 'ExtGState', SMask: { Type: 'Mask', S: 'Luminosity', G: group } }) } }
      }
    })
    expect((await redact(outlined.bytes, [mark])).pages).toEqual([{ page: 1, way: 'picture', why: 'shapes that may be outlined text lie under a mark' }])
    const p = await redact(pattern.bytes, [mark])
    const s = await redact(masked.bytes, [mark])
    for (const r of [p, s]) expect(r.pages).toEqual([{ page: 1, way: 'picture', why: 'a pattern or soft mask paints under a mark, which LeafWorks can’t check' }])
    expect(await fileHolds(p.bytes, 'CELLSECRET')).toBe(false)
    expect(await fileHolds(s.bytes, 'MASKSECRET')).toBe(false)
  })

  it("doesn't carry a picture listed in inherited or shared resources into the file", async () => {
    const doc = await PDFDocument.create({ updateMetadata: false })
    const font = await doc.embedFont(StandardFonts.Helvetica)
    const ctx = doc.context
    const secret = ctx.register(ctx.stream('IMAGE-SECRET-PIXELS', { Type: 'XObject', Subtype: 'Image', Width: 19, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }))
    const shared = ctx.register(ctx.obj({ Font: { F1: font.ref }, XObject: { Im9: secret } }))
    const inherited = doc.addPage([612, 792])
    const sharing = doc.addPage([612, 792])
    inherited.node.delete(PDFName.of('Resources'))
    doc.catalog.Pages().set(PDFName.of('Resources'), shared)
    sharing.node.set(PDFName.of('Resources'), shared)
    for (const page of [inherited, sharing]) page.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream('BT /F1 12 Tf 72 700 Td (Agent Kilo here) Tj ET')))
    const bytes = await doc.save()
    const rect = around(modelOf(await PDFDocument.load(bytes)).glyphs, 'Kilo')
    const both = [1, 2].map((page) => ({ page, rect }))
    const { bytes: out, pages } = await applyRedactions(bytes, both, render, { removeInfo: true })
    expect(pages.map((p) => p.way)).toEqual(['text', 'text'])
    expect(await fileHolds(out, 'IMAGE-SECRET')).toBe(false)
    expect(await fileHolds(out, 'Kilo')).toBe(false)
    for (const p of await extractText(out)) expect(p.text).toMatch(/^Agent\s+here$/)
  })

  it('drops page keys outside the list a page needs, and fonts only the removed text used', async () => {
    const { doc } = await pdfWith({ F1: StandardFonts.Helvetica, F2: StandardFonts.Courier, F3: 'Type0' }, (enc) =>
      `BT /F1 12 Tf 72 700 Td (Kept words ) Tj /F2 12 Tf (CourierSecret) Tj /F3 12 Tf ${enc('F3', 'Subset')} Tj /F1 12 Tf ( end) Tj ET`
    )
    const ctx = doc.context
    const page = doc.getPage(0)
    const file = ctx.register(ctx.obj({ Type: 'Filespec', F: 'a.txt', EF: { F: ctx.register(ctx.stream('ATTACHED-SECRET', { Type: 'EmbeddedFile' })) } }))
    page.node.set(PDFName.of('AF'), ctx.obj([file]))
    page.node.set(PDFName.of('XYZPrivate'), ctx.obj({ Note: 'PRIVATE-SECRET' }))
    page.node.set(PDFName.of('PieceInfo'), ctx.obj({ App: { Private: 'PIECE-SECRET' } }))
    page.node.set(PDFName.of('Thumb'), ctx.register(ctx.stream('THUMB-SECRET')))
    const bytes = await doc.save()
    const before = modelOf(doc).glyphs
    const mark = around(before, 'CourierSecretSubset')
    const { bytes: out, pages } = await redact(bytes, [mark])
    expect(pages).toEqual([{ page: 1, way: 'text' }])
    const back = (await PDFDocument.load(out)).getPage(0)
    expect(back.node.keys().map((k) => k.decodeText()).sort()).toEqual(['Contents', 'MediaBox', 'Parent', 'Resources', 'Type'])
    for (const gone of ['ATTACHED-SECRET', 'PRIVATE-SECRET', 'PIECE-SECRET', 'THUMB-SECRET', 'Courier', 'LiberationSans', 'CourierSecret']) {
      expect(await fileHolds(out, gone), gone).toBe(false)
    }
    const fonts = back.node.Resources()?.lookup(PDFName.of('Font'), PDFDict)
    expect(fonts?.keys().map((k) => k.decodeText())).toEqual(['F1'])
    expect(textOf(await glyphsAfter(out))).toBe('Kept words  end')
  })

  it('takes the PDF/A claim out of the copied XMP and keeps the rest', async () => {
    const { doc } = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 72 700 Td (Some Secret) Tj ET')
    const xmp =
      '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
      '<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdfaid:part="2" pdfaid:conformance="B"/>' +
      '<rdf:Description rdf:about="" xmlns:id="http://www.aiim.org/pdfa/ns/id/"><id:part>1</id:part><id:conformance>A</id:conformance></rdf:Description>' +
      '<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Kept title</dc:title></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>'
    doc.catalog.set(PDFName.of('Metadata'), doc.context.register(doc.context.flateStream(xmp, { Type: 'Metadata', Subtype: 'XML' })))
    const bytes = await doc.save()
    const { bytes: out } = await redact(bytes, [around(modelOf(doc).glyphs, 'Secret')], false)
    const meta = (await PDFDocument.load(out)).catalog.lookup(PDFName.of('Metadata'), PDFStream)
    const text = new TextDecoder().decode(readStream(meta) as Uint8Array)
    expect(text).not.toMatch(/(pdfaid|id):(part|conformance)/)
    expect(text).toContain('<dc:title>Kept title</dc:title>')
  })
})

describe('the check that pdf.js does', () => {
  it('finds a glyph left under a mark, and nothing where no text is', async () => {
    const { bytes, doc } = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 72 700 Td (Left behind) Tj ET')
    const mark = around(modelOf(doc).glyphs, 'behind')
    expect(await textUnderMarks(bytes, new Map([[0, [mark]]]))).toEqual([0])
    expect(await textUnderMarks(bytes, new Map([[0, [{ x: 300, y: 300, w: 50, h: 50 }]]]))).toEqual([])
    // One letter is enough.
    const one = around(modelOf(doc).glyphs, 'h')
    expect(await textUnderMarks(bytes, new Map([[0, [one]]]))).toEqual([0])
  })

  it('a page the check fails becomes a picture in a second pass', async () => {
    const { bytes, doc } = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 72 700 Td (Left behind) Tj ET')
    const calls: number[] = []
    const counted: RenderPage = async (i, marks) => {
      calls.push(i)
      return render(i, marks)
    }
    sloppy.on = true // the rewrite now removes nothing, as a bug in it would
    try {
      const { bytes: out, pages } = await applyRedactions(bytes, [{ page: 1, rect: around(modelOf(doc).glyphs, 'behind') }], counted, { removeInfo: true })
      expect(pages).toEqual([{ page: 1, way: 'picture', why: 'the check after removing the text still found text under a mark' }])
      expect(calls).toEqual([0])
      expect(await fileHolds(out, 'behind')).toBe(false)
    } finally {
      sloppy.on = false
    }
  })

  it('finds text that pdf.js saw under a mark in the original but that the copy moved out from under it', async () => {
    const original = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 72 700 Td (ZULU kept) Tj ET')
    const moved = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 300 700 Td (ZULU kept) Tj ET')
    const removed = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 72 700 Td [-2900 ( kept)] TJ ET')
    const pages = new Map([[0, [around(modelOf(original.doc).glyphs, 'ZULU')]]])
    const before = (await readMarked(original.bytes, pages)).get(0)!
    expect(before.under).toEqual(['ZULU'])
    expect(keptFromUnder(before, (await readMarked(moved.bytes, pages)).get(0)!)).toBe(true)
    expect(keptFromUnder(before, (await readMarked(removed.bytes, pages)).get(0)!)).toBe(false)
  })
})

/** A two-page file: a cover page and `second`, both drawn with the same resources. */
function twoPages(second: string, resources?: PageOptions['resources']): ReturnType<typeof pdfWith> {
  return pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 72 700 Td (Cover page) Tj ET', { more: [second], ...(resources ? { resources } : {}) })
}

const page2 = (bytes: Uint8Array, rect: Rect): ReturnType<typeof applyRedactions> => applyRedactions(bytes, [{ page: 2, rect }], render, { removeInfo: true })

/** Saves `doc` after `change` and loads it back. */
async function changed(doc: PDFDocument, change: (doc: PDFDocument) => void): Promise<Uint8Array> {
  change(doc)
  return doc.save({ useObjectStreams: false })
}

/** The Type0 font left in a saved file: what its ToUnicode maps, the CIDs its /W lists, and its font program. */
async function type0Of(bytes: Uint8Array): Promise<{ unicode: Map<number, string>; widths: number[]; program: Uint8Array }> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false })
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (!(o instanceof PDFDict) || o.lookup(PDFName.of('Subtype'))?.toString() !== '/Type0') continue
    const unicode = parseToUnicode(readStream(o.lookup(PDFName.of('ToUnicode'), PDFStream)) as Uint8Array)
    const kid = o.lookup(PDFName.of('DescendantFonts'), PDFArray).lookup(0, PDFDict)
    const w = kid.lookup(PDFName.of('W'), PDFArray).asArray()
    const widths: number[] = []
    for (let i = 0; i < w.length; i += 2) {
      const first = (w[i] as PDFNumber).asNumber()
      ;(doc.context.lookup(w[i + 1]) as PDFArray).asArray().forEach((_, k) => widths.push(first + k))
    }
    const program = readStream(kid.lookup(PDFName.of('FontDescriptor'), PDFDict).lookup(PDFName.of('FontFile2'), PDFStream)) as Uint8Array
    return { unicode, widths, program }
  }
  throw new Error('no Type0 font in the file')
}

/** How many drawing commands each code's glyph has in a font program (CIDToGIDMap Identity: the code is the glyph id). */
function outlines(program: Uint8Array, codes: number[]): number[] {
  const font = fontkit.create(Buffer.from(program)) as unknown as { getGlyph(id: number): { path: { commands: unknown[] } } }
  return codes.map((c) => font.getGlyph(c).path.commands.length)
}

describe('the fonts a redacted page keeps', () => {
  it('keep no trace of the removed letters: not in ToUnicode, /W or the outlines', async () => {
    const { bytes, doc } = await pdfWith({ F1: 'Type0' }, (enc) => `BT /F1 12 Tf 72 700 Td ${enc('F1', 'Zulu Whiskey reporting for duty')} Tj ET`)
    const before = await type0Of(bytes)
    const codeOf = (ch: string): number => [...before.unicode].find(([, t]) => t === ch)?.[0] as number
    const r = await redact(bytes, [around(modelOf(doc).glyphs, 'Zulu Whiskey')])
    expect(r.pages).toEqual([{ page: 1, way: 'text' }])
    const after = await type0Of(r.bytes)
    const kept = [...new Set(' reporting for duty')]
    expect([...after.unicode.values()].sort()).toEqual(kept.sort())
    expect(after.widths).toEqual(kept.map(codeOf).sort((a, b) => a - b))
    const gone = ['Z', 'l', 'W', 'h', 's', 'k'].map(codeOf)
    expect(outlines(before.program, gone).every((n) => n > 0)).toBe(true)
    expect(outlines(after.program, gone)).toEqual(gone.map(() => 0))
    expect(outlines(after.program, kept.filter((c) => c !== ' ').map(codeOf)).every((n) => n > 0)).toBe(true)
    expect((await extractText(r.bytes))[0].text.trim()).toBe('reporting for duty')
  })

  it('keep no trace of a page that became a picture, when another page shares the font', async () => {
    let second = ''
    const built = await pdfWith({ F1: 'Type0' }, (enc) => {
      second = enc('F1', 'Xylophone')
      return `BT /F1 12 Tf 72 700 Td ${enc('F1', 'Cover words')} Tj ET`
    })
    const doc = built.doc
    const page = doc.addPage([612, 792])
    const image = await doc.embedPng(png(2, 2))
    page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: doc.getPage(0).node.Resources()?.lookup(PDFName.of('Font')) as PDFDict, XObject: { Im0: image.ref } }))
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(`BT /F1 12 Tf 72 700 Td ${second} Tj ET q 100 0 0 40 72 690 cm /Im0 Do Q`)))
    const bytes = await doc.save()
    const r = await page2(bytes, { x: 70, y: 690, w: 120, h: 25 })
    expect(r.pages[0].way).toBe('picture')
    const left = new Set((await type0Of(r.bytes)).unicode.values())
    for (const only of ['X', 'y', 'l', 'p', 'h', 'n']) expect(left.has(only), only).toBe(false)
    expect((await extractText(r.bytes))[0].text).toBe('Cover words')
  })
})

describe('what the review tried, kept out of the file', () => {
  it('a Tc with an extra operand that readers take differently', async () => {
    const { bytes } = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 10 Tf 60 0 Tc 72 700 Td (iiiiiiiiiiZULU) Tj ET')
    const r = await redact(bytes, [{ x: 72, y: 697.93, w: 48.31, h: 9.25 }])
    expect(r.pages[0].way).toBe('picture')
    expect(await fileHolds(r.bytes, 'ZULU')).toBe(false)
  })

  it('a font without its widths, which readers size from different guesses', async () => {
    const { bytes } = await pdfWith({ F1: StandardFonts.Helvetica }, () => `BT /F9 12 Tf 72 700 Td (${'i'.repeat(60)}ZULU) Tj ET`, {
      resources: (d) => ({
        Font: {
          F9: d.context.obj({
            Type: 'Font',
            Subtype: 'Type1',
            BaseFont: 'MyFont',
            FontDescriptor: d.context.obj({ Type: 'FontDescriptor', FontName: 'MyFont', Flags: 34, Ascent: 718, Descent: -207, CapHeight: 700, ItalicAngle: 0, StemV: 80, FontBBox: [0, -200, 1000, 900] })
          })
        }
      })
    })
    const r = await redact(bytes, [{ x: 72, y: 697.516, w: 191.17, h: 11.1 }])
    expect(r.pages).toEqual([{ page: 1, way: 'picture', why: 'text on this page uses a font whose letter widths aren’t in the file' }])
    expect(await fileHolds(r.bytes, 'ZULU')).toBe(false)
  })

  it('a form under a mark that an unmarked page lists in shared or inherited resources', async () => {
    const form = (d: PDFDocument, secret: string): ReturnType<PDFDocument['context']['register']> =>
      d.context.register(d.context.flateStream(`BT /F1 8 Tf 2 10 Td (${secret}) Tj ET`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 60, 30], Resources: { Font: { F1: d.getForm().getDefaultFont().ref } } }))
    const shared = await twoPages('BT /F1 12 Tf 72 700 Td (Page two) Tj ET q 1 0 0 1 300 500 cm /Fm0 Do Q', (d) => ({ XObject: { Fm0: form(d, 'FORMSECRET') } }))
    const a = await page2(shared.bytes, { x: 295, y: 495, w: 70, h: 40 })
    expect(a.pages[0].way).toBe('picture')
    expect(await fileHolds(a.bytes, 'FORMSECRET')).toBe(false)
    expect((await extractText(a.bytes))[0].text).toBe('Cover page')

    const doc = await PDFDocument.create({ updateMetadata: false })
    const font = await doc.embedFont(StandardFonts.Helvetica)
    const ctx = doc.context
    const fm = ctx.register(ctx.flateStream('BT /F1 8 Tf 2 10 Td (INHERITSECRET) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 60, 30] }))
    doc.catalog.Pages().set(PDFName.of('Resources'), ctx.obj({ Font: { F1: font.ref }, XObject: { Fm0: fm } }))
    for (const draw of ['BT /F1 12 Tf 72 700 Td (Cover page) Tj ET', 'q 1 0 0 1 300 500 cm /Fm0 Do Q']) {
      const p = doc.addPage([612, 792])
      p.node.delete(PDFName.of('Resources'))
      p.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(draw)))
    }
    const b = await page2(await doc.save(), { x: 295, y: 495, w: 70, h: 40 })
    expect(await fileHolds(b.bytes, 'INHERITSECRET')).toBe(false)
    expect((await extractText(b.bytes))[0].text).toBe('Cover page')
  })

  it('a note on an unmarked page that replies to a note on the marked page', async () => {
    const { doc } = await twoPages('BT /F1 12 Tf 72 700 Td (Agent Kilo) Tj ET')
    const bytes = await changed(doc, (d) => {
      const ctx = d.context
      const note = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [300, 500, 320, 520], Contents: PDFHexString.fromText('NOTE-TANGO-4471') }))
      d.getPage(1).node.addAnnot(note)
      d.getPage(0).node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [300, 500, 320, 520], IRT: note, Contents: PDFHexString.fromText('A reply') })))
    })
    const r = await page2(bytes, { x: 295, y: 495, w: 30, h: 30 })
    expect(await fileHolds(r.bytes, 'NOTE-TANGO')).toBe(false)
    expect(await fileHolds(r.bytes, 'A reply')).toBe(true)
  })

  it('a link on an unmarked page whose Hide action names a field widget on the marked page', async () => {
    const { doc } = await twoPages('BT /F1 12 Tf 72 700 Td (Agent Kilo) Tj ET')
    const bytes = await changed(doc, (d) => {
      const ctx = d.context
      const look = ctx.register(ctx.flateStream('BT /F1 10 Tf 2 5 Td (WIDGET-JANE-PUBLIC) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 150, 20], Resources: { Font: { F1: d.getForm().getDefaultFont().ref } } }))
      const widget = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: PDFHexString.fromText('name'), V: PDFHexString.fromText('FIELD-JANE-PUBLIC'), Rect: [300, 500, 450, 520], AP: { N: look } }))
      d.getPage(1).node.addAnnot(widget)
      d.getPage(0).node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [72, 600, 200, 620], A: { S: 'Hide', T: widget } })))
    })
    const r = await page2(bytes, { x: 295, y: 495, w: 160, h: 30 })
    expect(await fileHolds(r.bytes, 'JANE-PUBLIC')).toBe(false)
  })

  it('a hidden widget on an unmarked page whose field holds the marked value', async () => {
    const { doc } = await twoPages('BT /F1 12 Tf 72 700 Td (Agent Kilo) Tj ET')
    const bytes = await changed(doc, (d) => {
      const ctx = d.context
      const field = ctx.register(ctx.obj({ FT: 'Tx', T: PDFHexString.fromText('name'), V: PDFHexString.fromText('HIDDENCOPY-JANE') }))
      const w1 = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', F: 2, Rect: [0, 0, 0, 0], Parent: field }))
      const w2 = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [300, 500, 450, 520], Parent: field }))
      ;(ctx.lookup(field) as PDFDict).set(PDFName.of('Kids'), ctx.obj([w1, w2]))
      d.getPage(0).node.addAnnot(w1)
      d.getPage(1).node.addAnnot(w2)
      d.catalog.set(PDFName.of('AcroForm'), ctx.obj({ Fields: [field] }))
    })
    const r = await page2(bytes, { x: 295, y: 495, w: 160, h: 30 })
    expect(await fileHolds(r.bytes, 'HIDDENCOPY-JANE')).toBe(false)
  })

  it('a font only the removed text used, on a page that also draws a form, or chosen through a graphics state', async () => {
    const withForm = await pdfWith({ F1: StandardFonts.Helvetica, F3: 'Type0' }, (enc) => `BT /F1 12 Tf 72 700 Td (Kept words ) Tj /F3 12 Tf ${enc('F3', 'Zulu Whiskey')} Tj /F1 12 Tf ( end) Tj ET\nq 1 0 0 1 300 300 cm /Fm0 Do Q`, {
      resources: (d) => ({ XObject: { Fm0: d.context.register(d.context.flateStream('0 0 10 10 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 10, 10] })) } })
    })
    const a = await redact(withForm.bytes, [around(modelOf(withForm.doc).glyphs, 'Zulu Whiskey')])
    expect(a.pages[0].way).toBe('text')
    expect(await fileHolds(a.bytes, 'LiberationSans')).toBe(false)

    let shown = ''
    const viaGs = await pdfWith({ F1: StandardFonts.Helvetica }, () => `BT /F1 12 Tf 72 700 Td (Kept words ) Tj /GS1 gs ${shown} Tj ET`, {
      resources: async (d) => {
        const f = await d.embedFont(readFileSync(LIBERATION_SANS), { subset: true })
        shown = f.encodeText('Zulu Whiskey').toString()
        return { ExtGState: { GS1: d.context.obj({ Type: 'ExtGState', Font: [f.ref, 12] }) } }
      }
    })
    const mark = { x: 100, y: 690, w: 200, h: 25 }
    const b = await redact(viaGs.bytes, [mark])
    expect(b.pages[0].way).toBe('picture')
    expect(await fileHolds(b.bytes, 'LiberationSans')).toBe(false)
  })

  it('text a form draws under a mark, clipped away by a box somewhere else', async () => {
    const { bytes, doc } = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 72 700 Td (Kept Jane) Tj ET q 1 0 0 1 400 100 cm /Fm0 Do Q', {
      resources: (d) => ({
        XObject: { Fm0: d.context.register(d.context.flateStream('BT /F1 12 Tf -296 600 Td (HIDDENFORMJANE) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 20, 20], Resources: { Font: { F1: d.getForm().getDefaultFont().ref } } })) }
      })
    })
    const jane = around(modelOf(doc).glyphs, 'Jane')
    const r = await redact(bytes, [{ ...jane, x: jane.x - 80, w: jane.w + 160 }])
    expect(r.pages).toEqual([{ page: 1, way: 'picture', why: 'a grouped drawing (form) draws under a mark' }])
    expect(await fileHolds(r.bytes, 'HIDDENFORMJANE')).toBe(false)
  })

  it('a marked-content operator with one operand too many', async () => {
    const { bytes, doc } = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 72 700 Td (Kept ) Tj /Span /X <</ActualText (AT-SECRET-NAME)>> BDC (Jane) Tj EMC ET')
    const r = await redact(bytes, [around(modelOf(doc).glyphs, 'Jane')])
    expect(r.pages).toEqual([{ page: 1, way: 'picture', why: 'its drawing has an operator with the wrong values (BDC)' }])
    expect(await fileHolds(r.bytes, 'AT-SECRET')).toBe(false)
  })

  it('private data inside the transparency group a page keeps', async () => {
    const { doc } = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 72 700 Td (Kept Jane) Tj ET')
    const bytes = await changed(doc, (d) => d.getPage(0).node.set(PDFName.of('Group'), d.context.obj({ S: 'Transparency', CS: 'DeviceRGB', Note: PDFHexString.fromText('GROUP-PRIVATE-NOTE') })))
    const r = await redact(bytes, [around(modelOf(doc).glyphs, 'Jane')])
    expect(r.pages[0].way).toBe('text')
    expect(await fileHolds(r.bytes, 'GROUP-PRIVATE')).toBe(false)
    const group = (await PDFDocument.load(r.bytes)).getPage(0).node.lookup(PDFName.of('Group'), PDFDict)
    expect(group.keys().map((k) => k.decodeText()).sort()).toEqual(['CS', 'S'])
  })
})
