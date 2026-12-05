// Redaction that keeps the page's text: exactly the marked glyphs leave the drawing and the file while everything
// else stays where it was, and every case the rewrite can't make safe turns the page into a picture with a reason.

import { PDFDict, PDFDocument, PDFName, PDFStream, StandardFonts } from 'pdf-lib'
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
import type { Glyph, PageModel } from '@shared/pdf/content'
import { applyRedactions, textUnderMarks, type RenderPage } from '@shared/pdf/redact'
import { extractText } from '@shared/pdf/text'
import type { Rect } from '@shared/pdf/types'
import { fileHolds, png, renderWithMarks } from './helpers'
import { pdfWith } from './content/fixtures'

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
})
