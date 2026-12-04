// What fontInfo makes of the fonts in a page: codes, widths, text and the reverse map, for base-14 fonts, simple
// fonts with /Widths and /Differences, Type0 Identity-H subsets, and the fonts it must refuse.

import { readFileSync } from 'node:fs'
import { PDFDict, PDFDocument, PDFName, StandardFonts } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { fontInfo, parseOps, readPageContent } from '@shared/pdf/content'
import type { FontInfo, PdfStr } from '@shared/pdf/content'
import { parseToUnicode, standardFont } from '@shared/pdf/content/fontInfo'
import { GUIDE_PDF } from '../helpers'
import { pdfWith, rawFont } from './fixtures'

const bytes = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff)
const hexStr = (hex: string): PdfStr => ({ bytes: Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16)), hex: true })

function info(doc: PDFDocument, dict: PDFDict, name = 'F1'): FontInfo {
  const f = fontInfo(name, dict, doc.context)
  if ('ok' in f) throw new Error(f.why)
  return f
}

const pageFont = (doc: PDFDocument, name: string): PDFDict =>
  doc.getPage(0).node.Resources()!.lookup(PDFName.of('Font'), PDFDict).lookup(PDFName.of(name), PDFDict)

describe('base-14 fonts', () => {
  const WIN_ANSI = Array.from({ length: 224 }, (_, i) => String.fromCharCode(i + 32)).join('') + '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'

  for (const std of [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.TimesRoman, StandardFonts.TimesRomanItalic, StandardFonts.Courier]) {
    it(`gives the same widths as pdf-lib for ${std}`, async () => {
      const doc = await PDFDocument.create({ updateMetadata: false })
      const font = await doc.embedFont(std)
      await doc.flush() // pdf-lib writes the font dictionary only now
      const f = info(doc, doc.context.lookup(font.ref) as PDFDict)
      expect(f.kind).toBe('simple')
      expect(f.embedded).toBe(false)
      let checked = 0
      for (const ch of WIN_ANSI) {
        if (ch === '\x7f') continue
        const codes = f.split(hexStr(font.encodeText(ch).toString().slice(1, -1)))
        expect(codes).toHaveLength(1)
        expect((f.width(codes[0].code) * 12) / 1000).toBeCloseTo(font.widthOfTextAtSize(ch, 12), 9)
        checked++
      }
      expect(checked).toBeGreaterThan(200)
    })
  }

  it('reads ascent and descent from the AFM and text from WinAnsi', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false })
    const font = await doc.embedFont(StandardFonts.Helvetica)
    await doc.flush()
    const f = info(doc, doc.context.lookup(font.ref) as PDFDict)
    expect([f.ascent, f.descent]).toEqual([718, -207])
    expect(f.unicode(0x80)).toBe('€')
    expect(f.unicode(0x41)).toBe('A')
    expect(f.unicode(0x92)).toBe('’')
    expect(f.encode('Héllo €')).toEqual({ bytes: Uint8Array.from([0x48, 0xe9, 0x6c, 0x6c, 0x6f, 0x20, 0x80]), missing: [] })
    expect(f.encode('a漢b').missing).toEqual(['漢'])
  })

  it('maps Arial and Times New Roman names to the base-14 metrics', () => {
    expect(standardFont('Arial')).toBe('Helvetica')
    expect(standardFont('Arial,Bold')).toBe('Helvetica-Bold')
    expect(standardFont('Arial-BoldItalicMT')).toBe('Helvetica-BoldOblique')
    expect(standardFont('TimesNewRomanPSMT')).toBe('Times-Roman')
    expect(standardFont('TimesNewRoman,Italic')).toBe('Times-Italic')
    expect(standardFont('CourierNewPS-BoldMT')).toBe('Courier-Bold')
    expect(standardFont('ABCDEF+Calibri')).toBeUndefined()
  })

  it('uses the built-in encoding of Symbol', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false })
    const f = info(doc, rawFont(doc, { Type: 'Font', Subtype: 'Type1', BaseFont: 'Symbol' }))
    expect(f.unicode(0x61)).toBe('α')
    expect(f.width(0x61)).toBe(631)
  })
})

describe('simple fonts with their own tables', () => {
  it('reads /Widths from /FirstChar, /MissingWidth, and /Differences over a base encoding', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false })
    const fd = doc.context.obj({ Type: 'FontDescriptor', Flags: 32, MissingWidth: 111, Ascent: 900, Descent: -250 })
    const f = info(
      doc,
      rawFont(doc, {
        Type: 'Font',
        Subtype: 'TrueType',
        BaseFont: 'ABCDEF+Calibri',
        FirstChar: 65,
        LastChar: 67,
        Widths: [500, 600, 700],
        FontDescriptor: doc.context.register(fd),
        Encoding: { Type: 'Encoding', BaseEncoding: 'WinAnsiEncoding', Differences: [65, 'Euro', 'uni00E9', 200, 'f_i', 'g12'] }
      })
    )
    expect([f.width(65), f.width(66), f.width(67), f.width(68), f.width(10)]).toEqual([500, 600, 700, 111, 111])
    expect([f.unicode(65), f.unicode(66), f.unicode(67), f.unicode(200), f.unicode(201)]).toEqual(['€', 'é', 'C', 'fi', undefined])
    expect([f.ascent, f.descent]).toEqual([900, -250])
    expect(f.baseFont).toBe('ABCDEF+Calibri')
    expect(f.flags).toBe(32)
  })

  it('prefers the ToUnicode map over the encoding', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false })
    const cmap = '1 begincodespacerange <00> <ff> endcodespacerange 1 beginbfchar <41> <0058> endbfchar'
    const f = info(
      doc,
      rawFont(doc, { Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding', ToUnicode: doc.context.register(doc.context.flateStream(cmap)) })
    )
    expect(f.unicode(0x41)).toBe('X')
    expect(f.unicode(0x42)).toBe('B')
    expect(f.encode('XB').bytes).toEqual(Uint8Array.from([0x41, 0x42]))
  })

  it('reads every font on every page of the guide', async () => {
    const doc = await PDFDocument.load(readFileSync(GUIDE_PDF), { updateMetadata: false })
    const seen = new Map<string, FontInfo>()
    for (const page of doc.getPages()) {
      const fonts = page.node.Resources()?.lookup(PDFName.of('Font'))
      if (!(fonts instanceof PDFDict)) continue
      for (const [key, ref] of fonts.entries()) {
        const f = info(doc, doc.context.lookup(ref) as PDFDict, key.decodeText())
        seen.set(f.baseFont, f)
      }
    }
    const embedded = [...seen.values()].filter((f) => f.embedded)
    expect(embedded.map((f) => f.program?.kind)).toEqual(embedded.map(() => 'FontFile2'))
    expect(embedded.length).toBeGreaterThanOrEqual(5)
    expect(seen.get('Helvetica')?.embedded).toBe(false)
    // Every code drawn on page 1 has text and a width.
    const page = doc.getPage(0)
    const c = readPageContent(page)
    if ('ok' in c) throw new Error(c.why)
    const fonts = page.node.Resources()!.lookup(PDFName.of('Font'), PDFDict)
    let font: FontInfo | undefined
    let drawn = 0
    for (const op of parseOps(c.bytes)) {
      if (op.op === 'Tf') font = info(doc, fonts.lookup(PDFName.of((op.args[0] as { name: string }).name), PDFDict))
      if (op.op === 'Tj' && font) {
        for (const code of font.split(op.args[0] as PdfStr)) {
          expect(font.unicode(code.code)).toBeDefined()
          expect(font.width(code.code)).toBeGreaterThan(0)
          drawn++
        }
      }
    }
    expect(drawn).toBeGreaterThan(20)
  })
})

describe('Type0 fonts', () => {
  it('splits Identity-H into 2-byte codes even when every ToUnicode key is 0xFF or less', async () => {
    const { doc } = await pdfWith({ F1: 'Type0' }, (enc) => `BT /F1 12 Tf 10 700 Td ${enc('F1', 'Hello AV')} Tj ET`)
    const dict = pageFont(doc, 'F1')
    const f = info(doc, dict)
    expect(f.kind).toBe('type0')
    expect(f.embedded).toBe(true)
    expect(f.program?.kind).toBe('FontFile2')
    const codes = f.split(hexStr('0001000200030003000400050006'))
    expect(codes.map((c) => [c.code, c.at, c.len])).toEqual([1, 2, 3, 3, 4, 5, 6].map((c, i) => [c, i * 2, 2]))
    expect(codes.map((c) => f.unicode(c.code)).join('')).toBe('Hello A')
    expect(f.width(1)).toBeCloseTo(722.168, 2)
    expect(f.width(999)).toBe(1000)
    const e = f.encode('Hollow')
    expect(e.missing).toEqual(['w'])
    expect(Array.from(e.bytes)).toEqual([0, 1, 0, 4, 0, 3, 0, 3, 0, 4])
    expect(f.ascent).toBeGreaterThan(800)
    expect(f.descent).toBeLessThan(0)
  })

  it('refuses Type3 fonts, vertical writing and other character maps', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false })
    const why = (o: Record<string, unknown>): string => {
      const f = fontInfo('F9', rawFont(doc, o), doc.context)
      if (!('ok' in f)) throw new Error('expected a refusal')
      return f.why
    }
    expect(why({ Type: 'Font', Subtype: 'Type3', FontMatrix: [0.001, 0, 0, 0.001, 0, 0], CharProcs: {}, Encoding: {}, FirstChar: 0, LastChar: 0, Widths: [0] })).toMatch(/Type 3/)
    const kid = doc.context.obj({ Type: 'Font', Subtype: 'CIDFontType0', BaseFont: 'X' })
    expect(why({ Type: 'Font', Subtype: 'Type0', BaseFont: 'X', Encoding: 'Identity-V', DescendantFonts: [kid] })).toMatch(/vertically/)
    expect(why({ Type: 'Font', Subtype: 'Type0', BaseFont: 'X', Encoding: 'UniGB-UCS2-H', DescendantFonts: [kid] })).toMatch(/character map/)
    const stream = doc.context.register(doc.context.flateStream('begincmap endcmap'))
    expect(why({ Type: 'Font', Subtype: 'Type0', BaseFont: 'X', Encoding: stream, DescendantFonts: [kid] })).toMatch(/character map/)
  })

  it('reads W in both forms and DW', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false })
    const kid = doc.context.obj({ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'X', DW: 500, W: [1, [100, 200], 10, 12, 300] })
    const f = info(doc, rawFont(doc, { Type: 'Font', Subtype: 'Type0', BaseFont: 'X', Encoding: 'Identity-H', DescendantFonts: [kid] }))
    expect([0, 1, 2, 3, 10, 11, 12, 13].map((c) => f.width(c))).toEqual([500, 100, 200, 500, 300, 300, 300, 500])
    expect(f.embedded).toBe(false)
    expect(f.unicode(1)).toBeUndefined()
  })
})

describe('parseToUnicode', () => {
  it('reads bfchar and both bfrange forms, counting up the last unit of a multi-unit destination', () => {
    const map = parseToUnicode(
      bytes(
        '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo <</Registry (Adobe) /Ordering (UCS) /Supplement 0>> def\n' +
          '1 begincodespacerange <00> <FF> endcodespacerange\n' +
          '2 beginbfchar <20> <0020> <21> <D835DC00> endbfchar\n' +
          '3 beginbfrange <41> <43> <0061> <01> <03> <00660066> <50> <51> [<0078> <00790079>] endbfrange\n' +
          'endcmap CMapName currentdict /CMap defineresource pop end end'
      )
    )
    expect([0x20, 0x21, 0x41, 0x42, 0x43, 1, 2, 3, 0x50, 0x51].map((c) => map.get(c))).toEqual([' ', '𝐀', 'a', 'b', 'c', 'ff', 'fg', 'fh', 'x', 'yy'])
  })
})
