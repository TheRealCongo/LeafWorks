// The content-stream lexer and parser: byte offsets, string and name syntax, inline images kept whole, the
// operator writer and splice, and reading the /Contents of real pages.

import { readFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { PDFArray, PDFDocument, PDFName, StandardFonts } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { opBytes, parseOps, readPageContent, readStream, setPageContent, splice } from '@shared/pdf/content'
import type { InlineImage, Op, Operand, PdfStr } from '@shared/pdf/content'
import { num, operandText } from '@shared/pdf/content/syntax'
import { GUIDE_PDF } from '../helpers'
import { pdfWith } from './fixtures'

const bytes = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff)
const text = (b: Uint8Array): string => String.fromCharCode(...b)
const str = (o: Operand): string => text((o as PdfStr).bytes)
const slice = (src: string, op: Op): string => src.slice(op.s, op.e)

describe('parseOps', () => {
  it('gives every operator with the byte range of its operands and itself', () => {
    const src = 'q 1 0 0 1 10 20 cm\n/F1 12 Tf\r\n(a\\(b\\)) Tj % a note\nBT [(x) -250 (y)] TJ ET Q'
    const ops = parseOps(bytes(src))
    expect(ops.map((o) => o.op)).toEqual(['q', 'cm', 'Tf', 'Tj', 'BT', 'TJ', 'ET', 'Q'])
    expect(ops.map((o) => slice(src, o))).toEqual(['q', '1 0 0 1 10 20 cm', '/F1 12 Tf', '(a\\(b\\)) Tj', 'BT', '[(x) -250 (y)] TJ', 'ET', 'Q'])
    expect(ops[1].args).toEqual([1, 0, 0, 1, 10, 20])
    expect(ops[2].args).toEqual([{ name: 'F1' }, 12])
    expect(str(ops[3].args[0])).toBe('a(b)')
  })

  it('reads string escapes, octal, nested parentheses and line breaks', () => {
    const ops = parseOps(bytes('(a\\n\\t\\101\\0\\1234(in(ner))\\\\\\q\\\r\nb\r\nc) Tj'))
    expect(str(ops[0].args[0])).toBe('a\n\tA\x00S4(in(ner))\\qb\nc')
    expect((ops[0].args[0] as PdfStr).hex).toBe(false)
  })

  it('reads hex strings with white space and an odd last digit', () => {
    const ops = parseOps(bytes('<41 42\n4> Tj <> Tj'))
    expect(Array.from((ops[0].args[0] as PdfStr).bytes)).toEqual([0x41, 0x42, 0x40])
    expect((ops[0].args[0] as PdfStr).hex).toBe(true)
    expect((ops[1].args[0] as PdfStr).bytes.length).toBe(0)
  })

  it('reads names with #xx escapes, numbers in every form, and true, false and null', () => {
    const ops = parseOps(bytes('/A#20B#2f .5 -.5 4. +3 -0 --2 [true false null /x] xx'))
    expect(ops).toHaveLength(1)
    expect(ops[0].op).toBe('xx')
    expect(ops[0].args).toEqual([{ name: 'A B/' }, 0.5, -0.5, 4, 3, -0, -2, [true, false, null, { name: 'x' }]])
  })

  it('reads inline dictionaries in marked content', () => {
    const src = '/Span <</ActualText (Hi) /MCID 3 /Nest <</A [1 2]>>>> BDC EMC'
    const ops = parseOps(bytes(src))
    expect(ops.map((o) => o.op)).toEqual(['BDC', 'EMC'])
    const d = ops[0].args[1] as { dict: Record<string, Operand> }
    expect(str(d.dict.ActualText)).toBe('Hi')
    expect(d.dict.MCID).toBe(3)
    expect(d.dict.Nest).toEqual({ dict: { A: [1, 2] } })
    expect(slice(src, ops[0])).toBe(src.slice(0, src.indexOf(' EMC')))
  })

  it('keeps an inline image whole when its data holds "EI" (exact length from the dictionary)', () => {
    // 4 x 1 gray pixels whose bytes spell " EI ".
    const src = 'q 4 0 0 1 0 0 cm BI /W 4 /H 1 /BPC 8 /CS /G ID  EI  EI Q'
    const ops = parseOps(bytes(src))
    expect(ops.map((o) => o.op)).toEqual(['q', 'cm', 'BI', 'Q'])
    const img = ops[2] as InlineImage
    expect(slice(src, img)).toBe('BI /W 4 /H 1 /BPC 8 /CS /G ID  EI  EI')
    expect(src.slice(img.data[0], img.data[1])).toBe(' EI ')
    expect(img.dict.W).toBe(4)
  })

  it('keeps a compressed inline image whole when its data holds "EI" followed by binary bytes', () => {
    const data = '\x78\x9c EI \x00\xff\x80\x01 more\x90'
    const src = 'BI /W 2 /H 2 /BPC 8 /CS /RGB /F /Fl ID ' + data + '\nEI Q'
    const ops = parseOps(bytes(src))
    expect(ops.map((o) => o.op)).toEqual(['BI', 'Q'])
    const img = ops[0] as InlineImage
    expect(src.slice(img.data[0], img.data[1])).toBe(data)
  })

  it('finds the end of ASCII-filtered inline image data by its marker', () => {
    const src = 'BI /W 1 /H 1 /BPC 8 /CS /G /F /AHx ID 45 49>\nEI Q'
    const ops = parseOps(bytes(src))
    expect(ops.map((o) => o.op)).toEqual(['BI', 'Q'])
    expect(src.slice(...(ops[0] as InlineImage).data)).toBe('45 49>')
  })
})

describe('writing operators', () => {
  it('writes numbers without exponents', () => {
    expect(num(1e-7)).toBe('0')
    expect(num(-1e-7)).toBe('0')
    expect(num(0.1 + 0.2)).toBe('0.3')
    expect(num(1e21)).toBe('1000000000000000000000')
    expect(num(-12.5)).toBe('-12.5')
    expect(num(3)).toBe('3')
    for (const n of [1e-10, 123456789.123456789, -5e-5, 2 ** 60]) expect(num(n)).not.toMatch(/e/i)
  })

  it('writes strings as hex and names with escapes', () => {
    expect(text(opBytes('Tj', [{ bytes: bytes('a(b)'), hex: false }]))).toBe('<61286229> Tj\n')
    expect(operandText({ name: 'A B/#' })).toBe('/A#20B#2f#23')
    expect(operandText({ dict: { MCID: 2, S: { name: 'P' } } })).toBe('<</MCID 2 /S /P>>')
  })

  it('round-trips every op of a stream through bytes', () => {
    const src = 'q 0.5 0 0 .5 -3 4. cm /GS0 gs BT /F1 9 Tf 1 2 Td [(a\\)) -12.25 <00ff>] TJ (x) \' 1 2 (y) " ET /P <</MCID 0>> BDC EMC Q'
    const ops = parseOps(bytes(src))
    const rebuilt = ops.map((o) => text(opBytes(o.op, o.args))).join('')
    // Strings come back in hex, so compare their bytes only.
    const plain = (list: Op[]): unknown => JSON.parse(JSON.stringify(list.map(({ op, args }) => ({ op, args })), (_k, v) => (v instanceof Uint8Array ? Array.from(v) : _k === 'hex' ? undefined : v)))
    expect(plain(parseOps(bytes(rebuilt)))).toEqual(plain(ops))
    expect(ops).toHaveLength(13)
  })

  it('splices edits in and is byte-identical with none', () => {
    const src = bytes('q (secret) Tj Q')
    expect(splice(src, [])).toEqual(src)
    const ops = parseOps(src)
    const out = splice(src, [{ s: ops[1].s, e: ops[1].e, bytes: bytes('(x) Tj') }])
    expect(text(out)).toBe('q (x) Tj Q')
    expect(() => splice(src, [{ s: 0, e: 4, bytes: bytes('') }, { s: 2, e: 6, bytes: bytes('') }])).toThrow()
  })
})

describe('reading and writing page content', () => {
  it('decodes every page of the 46-page guide ([/ASCII85Decode /FlateDecode])', async () => {
    const doc = await PDFDocument.load(readFileSync(GUIDE_PDF), { updateMetadata: false })
    const pages = doc.getPages()
    expect(pages).toHaveLength(46)
    for (const p of pages) {
      const c = readPageContent(p)
      if ('ok' in c) throw new Error(c.why)
      expect(c.resources).toBeDefined()
      const ops = parseOps(c.bytes)
      expect(ops.length).toBeGreaterThan(0)
      expect(ops.filter((o) => o.op === 'q').length).toBe(ops.filter((o) => o.op === 'Q').length)
    }
  })

  it('joins a /Contents array with line breaks and writes one new stream, leaving shared streams alone', async () => {
    // Drawing on loaded pages wraps their old content in q/Q streams that pdf-lib shares between the pages.
    const { doc } = await pdfWith({ F1: StandardFonts.Helvetica }, (enc) => `BT /F1 12 Tf 10 700 Td ${enc('F1', 'one')} Tj ET`, {
      more: ['BT /F1 12 Tf 10 700 Td (two) Tj ET']
    })
    const font = await doc.embedFont(StandardFonts.Helvetica)
    for (const p of doc.getPages()) p.drawText('more', { x: 10, y: 10, font, size: 12 })
    const back = await PDFDocument.load(await doc.save(), { updateMetadata: false })
    const [pa, pb] = back.getPages()
    const arr = pa.node.Contents() as PDFArray
    expect(arr).toBeInstanceOf(PDFArray)
    const shared = arr.asArray().map((r) => r.toString())
    expect((pb.node.Contents() as PDFArray).asArray().map((r) => r.toString())[0]).toBe(shared[0])
    const before = readPageContent(pa)
    if ('ok' in before) throw new Error(before.why)
    const parts = arr.asArray().map((r) => readStream(back.context.lookup(r) as never) as Uint8Array)
    expect(text(before.bytes)).toBe(parts.map(text).join('\n'))
    expect(text(before.bytes)).toContain('Tj')

    const firstPart = text(parts[0])
    const ref = setPageContent(pa, before.bytes)
    expect(pa.node.get(PDFName.of('Contents'))).toBe(ref)
    const again = readPageContent(pa)
    if ('ok' in again) throw new Error(again.why)
    expect(again.bytes).toEqual(before.bytes)
    // The other page still lists the same stream objects, and the first of them is unchanged.
    expect((pb.node.Contents() as PDFArray).asArray().map((r) => r.toString())[0]).toBe(shared[0])
    expect(text(readStream(back.context.lookup(arr.get(0)) as never) as Uint8Array)).toBe(firstPart)
  })

  it('reads a page whose content is a pdf-lib stream made in this session', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false })
    const page = doc.addPage()
    page.drawRectangle({ x: 1, y: 2, width: 3, height: 4 })
    const c = readPageContent(page)
    if ('ok' in c) throw new Error(c.why)
    expect(parseOps(c.bytes).map((o) => o.op)).toContain('f')
  })

  it('says why when a stream can’t be decoded', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false })
    const page = doc.addPage()
    const s = doc.context.stream(deflateSync(Buffer.from('q Q')), { Filter: 'JBIG2Decode' })
    page.node.set(PDFName.of('Contents'), doc.context.register(s))
    const c = readPageContent(page)
    expect(c).toMatchObject({ ok: false })
    expect((c as { why: string }).why).toMatch(/decoded/)
  })
})
