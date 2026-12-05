// The PDF/A converter for PDFs from elsewhere (pdfaConvert.ts): what it fixes, what it refuses, and the files it
// writes. Fonts come from the shipped Liberation faces only, so results don't depend on this PC's fonts. With
// PRESS_PDFA_OUT set, every converted file is also written there for a veraPDF check (a development step only).

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFStream, PDFString, StandardFonts, decodePDFRawStream } from 'pdf-lib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { contentUse } from '@shared/pdf/content'
import { isUnsupported } from '@shared/pdf/content/stream'
import { claimsPdfA, openEmbeddedProgram, unicodeOf, widthsAgree } from '@shared/pdf/fontEmbed'
import { setFontSource } from '@shared/pdf/fonts'
import { addTextLayer } from '@shared/pdf/ocr'
import { checkPdfA, convertToPdfA, keepPdfA, pagesText } from '@shared/pdf/pdfaConvert'
import { readProperties } from '@shared/pdf/properties'
import { protectPdf, unlockPdf } from '@shared/pdf/security'
import { runSteps } from '@shared/pdf/batch'
import { BUNDLED, liberation, memorySource } from './fontHelpers'
import { GUIDE_PDF, everything, makePdf, pageTexts, pdfFixture, png } from './helpers'

const N = (k: string): PDFName => PDFName.of(k)
const OUT = process.env['PRESS_PDFA_OUT']

/** Keeps a converted file for veraPDF when PRESS_PDFA_OUT is set. */
function keep(name: string, bytes: Uint8Array): void {
  if (!OUT) return
  mkdirSync(OUT, { recursive: true })
  writeFileSync(join(OUT, name), bytes)
}

beforeAll(() => setFontSource(memorySource(BUNDLED)))
afterAll(() => setFontSource(null))

/** A minimal LZW encoder (9-bit codes only, so inputs stay under about 250 bytes). */
function lzw(data: Uint8Array): Uint8Array {
  const out: number[] = []
  let buf = 0
  let bits = 0
  const write = (code: number): void => {
    buf = (buf << 9) | code
    bits += 9
    while (bits >= 8) {
      out.push((buf >> (bits - 8)) & 0xff)
      bits -= 8
    }
    buf &= (1 << bits) - 1
  }
  const table = new Map<string, number>()
  let next = 258
  write(256)
  let w = ''
  for (const b of data) {
    const wc = w + String.fromCharCode(b)
    if (wc.length === 1 || table.has(wc)) {
      w = wc
      continue
    }
    write(w.length === 1 ? w.charCodeAt(0) : table.get(w)!)
    table.set(wc, next++)
    w = String.fromCharCode(b)
  }
  if (w) write(w.length === 1 ? w.charCodeAt(0) : table.get(w)!)
  write(257)
  if (bits) out.push((buf << (8 - bits)) & 0xff)
  return Uint8Array.from(out)
}

const FOREIGN_XMP =
  '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
  '<rdf:Description rdf:about="" xmlns:acme="http://example.com/acme/1.0/"><acme:tool>Old tool data</acme:tool></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>'

/**
 * One page holding everything PDF/A forbids that a conversion can fix: scripts (name tree, open action, page /AA),
 * Launch and Print actions, an attachment and its comment, a sound annotation, a check box with a /D look, a hidden
 * square with no look, an LZW content stream drawing in DeviceCMYK, a smoothed picture, a transfer function and XMP
 * in a schema PDF/A doesn't know.
 */
async function sink(): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  const ctx = doc.context
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const page = doc.addPage([612, 792])
  page.drawText('Everything PDF/A forbids', { x: 72, y: 700, size: 12, font })
  const img = await doc.embedPng(png(4, 4, [{ x: 1, y: 1, w: 2, h: 2 }]))
  page.drawImage(img, { x: 72, y: 500, width: 40, height: 40 })
  await img.embed()
  ;(ctx.lookup(img.ref) as PDFStream).dict.set(N('Interpolate'), ctx.obj(true))

  const js = ctx.register(ctx.obj({ S: 'JavaScript', JS: PDFString.of('app.alert(1)') }))
  doc.catalog.set(N('Names'), ctx.obj({ JavaScript: { Names: [PDFString.of('a'), js] } }))
  doc.catalog.set(N('OpenAction'), ctx.obj({ S: 'JavaScript', JS: PDFString.of('app.alert(2)') }))
  page.node.set(N('AA'), ctx.obj({ O: { S: 'JavaScript', JS: PDFString.of('app.alert(3)') } }))
  const annot = (o: Record<string, unknown>): void => page.node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', F: 4, ...o } as never)))
  annot({ Subtype: 'Link', Rect: [72, 640, 200, 660], Border: [0, 0, 0], A: { S: 'Launch', F: PDFString.of('calc.exe') } })
  annot({ Subtype: 'Link', Rect: [72, 620, 200, 640], Border: [0, 0, 0], A: { S: 'Named', N: 'Print' } })
  annot({ Subtype: 'Link', Rect: [72, 600, 200, 620], Border: [0, 0, 0], A: { S: 'Named', N: 'NextPage' } })
  annot({ Subtype: 'Link', Rect: [72, 580, 200, 600], Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of('https://example.com') } })
  annot({ Subtype: 'FileAttachment', Rect: [300, 700, 320, 720], Contents: PDFString.of('notes') })
  annot({ Subtype: 'Sound', Rect: [300, 650, 320, 670] })
  annot({ Subtype: 'Square', Rect: [300, 400, 400, 450], C: [1, 0, 0], F: 2 })
  await doc.attach(new TextEncoder().encode('attached notes'), 'notes.txt', { mimeType: 'text/plain' })

  const box = doc.getForm().createCheckBox('agree')
  box.addToPage(page, { x: 72, y: 300, width: 20, height: 20 })
  box.check()

  const lzwBytes = lzw(new TextEncoder().encode('q 0 0 1 0 k 300 300 50 50 re f Q'))
  page.node.addContentStream(ctx.register(PDFRawStream.of(ctx.obj({ Filter: 'LZWDecode', Length: lzwBytes.length }), lzwBytes)))
  const res = page.node.Resources()!
  res.set(N('ExtGState'), ctx.obj({ GS9: { Type: 'ExtGState', TR: 'Identity' } }))

  doc.catalog.set(N('Metadata'), ctx.register(ctx.stream(FOREIGN_XMP, { Type: 'Metadata', Subtype: 'XML' })))
  doc.setTitle('Everything forbidden')
  return doc.save()
}

function xmpOf(doc: PDFDocument): string {
  const meta = doc.catalog.lookup(N('Metadata'))
  return meta instanceof PDFRawStream ? new TextDecoder().decode(decodePDFRawStream(meta).decode()) : ''
}

function dictsOf(doc: PDFDocument): PDFDict[] {
  const out: PDFDict[] = []
  const seen = new Set<PDFDict>()
  const visit = (o: unknown): void => {
    if (o instanceof PDFArray) return o.asArray().forEach(visit)
    const d = o instanceof PDFStream ? o.dict : o instanceof PDFDict ? o : undefined
    if (!d || seen.has(d)) return
    seen.add(d)
    out.push(d)
    for (const [, v] of d.entries()) visit(v)
  }
  for (const [, obj] of doc.context.enumerateIndirectObjects()) visit(obj)
  return out
}

/** The PDF/A basics every converted file has, and its fonts: every font drawn visibly is embedded, with widths that agree. */
async function expectArchive(bytes: Uint8Array, level: 'B' | 'U'): Promise<PDFDocument> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false })
  const xmp = xmpOf(doc)
  expect(xmp).toMatch(/pdfaid:part(="|>)2/)
  expect(xmp).toMatch(new RegExp(`pdfaid:conformance(="|>)${level}`))
  const intents = doc.catalog.lookup(N('OutputIntents'))
  expect(intents instanceof PDFArray && intents.size()).toBe(1)
  expect(doc.context.trailerInfo.ID).toBeTruthy()
  expect(doc.context.trailerInfo.Encrypt).toBeUndefined()
  expect(claimsPdfA(doc)).toEqual({ part: 2, level })
  for (const u of contentUse(doc).fonts) {
    if (![...u.renderModes].some((m) => m !== 3)) continue
    expect(u.embedded).toBe(true)
    const info = u.info
    if (isUnsupported(info) || info.kind !== 'simple') continue
    const prog = await openEmbeddedProgram(u.dict)
    // Only whole fonts (the ones a conversion embeds) have a character map to find glyphs by; veraPDF checks the rest.
    if (!prog?.font || !prog.whole) continue
    const glyphs = [...u.codes].map((c) => ({ gid: prog.font!.glyphForCodePoint(info.unicode(c)!.codePointAt(0)!)?.id ?? 0, width: info.width(c) }))
    expect(glyphs.every((g) => g.gid > 0)).toBe(true)
    expect(widthsAgree(prog.font, glyphs)).toBe(true)
  }
  for (const d of dictsOf(doc)) {
    expect(d.has(N('AA'))).toBe(false)
    expect(['JavaScript', 'Launch'].includes(String(d.lookup(N('S'))).slice(1))).toBe(false)
    const ap = d.lookup(N('AP'))
    if (ap instanceof PDFDict) expect(ap.keys().map(String)).toEqual(['/N'])
  }
  return doc
}

describe('unicodeOf and widthsAgree', () => {
  it('reads a glyph back to its character, and compares widths within one unit', async () => {
    const { default: fontkit } = await import('@cantoo/fontkit')
    const font = fontkit.create(liberation('LiberationSans-Regular.ttf')) as import('@cantoo/fontkit').Font
    const a = font.glyphForCodePoint(0x41)!
    expect(unicodeOf(font, a.id)).toBe('A')
    expect(unicodeOf(font, 0)).toBeNull()
    const w = (a.advanceWidth * 1000) / font.unitsPerEm
    expect(widthsAgree(font, [{ gid: a.id, width: Math.round(w) }])).toBe(true)
    expect(widthsAgree(font, [{ gid: a.id, width: w + 5 }])).toBe(false)
  })
})

describe('pagesText', () => {
  it('names pages in plain words', () => {
    expect(pagesText([2])).toBe('page 2')
    expect(pagesText([3, 1, 2])).toBe('pages 1-3')
    expect(pagesText([1, 4, 6, 7])).toBe('pages 1, 4 and 6-7')
    expect(pagesText([])).toBeUndefined()
  })
})

describe('convertToPdfA on real files', () => {
  it('converts text.pdf to PDF/A-2b with Helvetica embedded as Liberation Sans and the text unchanged', async () => {
    const before = await pageTexts(pdfFixture('text.pdf'))
    const { bytes, level, report } = await convertToPdfA(pdfFixture('text.pdf'))
    expect(level).toBe('2b')
    expect(report.blockers).toEqual([])
    expect(report.unicodeOk).toBe(true)
    expect(report.fixes.map((f) => f.what)).toContain('Embedded Helvetica as Liberation Sans.')
    expect(report.fixes.find((f) => f.what === 'Embedded Helvetica as Liberation Sans.')?.where).toBe('pages 1-3')
    await expectArchive(bytes, 'B')
    expect(await pageTexts(bytes)).toEqual(before)
    expect((await readProperties(bytes)).title).toBe('Text fixture')
    keep('text-2b.pdf', bytes)
  })

  it('converts form.pdf: fields keep their values, NeedAppearances is gone and every field has one look', async () => {
    const { bytes, report } = await convertToPdfA(pdfFixture('form.pdf'))
    expect(report.blockers).toEqual([])
    const doc = await expectArchive(bytes, 'B')
    const acro = doc.catalog.lookup(N('AcroForm'))
    expect(acro instanceof PDFDict && acro.has(N('NeedAppearances'))).toBe(false)
    expect(doc.getForm().getFields().length).toBe((await PDFDocument.load(pdfFixture('form.pdf'))).getForm().getFields().length)
    // Buttons (the push button too) have their look as a dictionary of states; other fields as one drawing.
    for (const field of doc.getForm().getFields()) {
      const button = String(field.acroField.dict.lookup(N('FT'))) === '/Btn'
      for (const w of field.acroField.getWidgets()) {
        const n = (w.dict.lookup(N('AP')) as PDFDict).lookup(N('N'))
        expect(n).toBeInstanceOf(button ? PDFDict : PDFStream)
      }
    }
    keep('form-2b.pdf', bytes)
  })

  it('converts the ClipWorks guide', async () => {
    const { bytes, report } = await convertToPdfA(new Uint8Array(readFileSync(GUIDE_PDF)))
    expect(report.blockers).toEqual([])
    await expectArchive(bytes, 'B')
    keep('guide-2b.pdf', bytes)
  }, 60_000)

  it('leaves LeafWorks-written PDF/A untouched in toPdfA (own exports still go through pdfa.ts)', async () => {
    const { toPdfA } = await import('@shared/pdf/pdfa')
    const out = await toPdfA(await makePdf([{ lines: ['Own export'] }]))
    expect(xmpOf(await PDFDocument.load(out, { updateMetadata: false }))).toMatch(/pdfaid:conformance(="|>)U/)
  })
})

describe('convertToPdfA on a file with everything PDF/A forbids', () => {
  it('reports each fix in plain words, with no blockers', async () => {
    const report = await checkPdfA(await sink())
    expect(report.blockers).toEqual([])
    expect(report.claimed).toBeNull()
    const fixes = report.fixes.map((f) => f.what)
    expect(fixes).toEqual(
      expect.arrayContaining([
        'Drew the look of 1 comment or form field that had none.',
        'Removed 1 file attachment comment.',
        "Removed 1 sound, movie, 3D or other media item PDF/A doesn't allow.",
        'Made 1 hidden comment or field show on screen and in print.',
        'Kept only the normal look of 1 comment or field (no rollover or pressed looks).',
        "Removed 5 scripts and actions PDF/A doesn't allow (JavaScript, starting programs, playing media and the like).",
        'Removed 1 attached file.',
        'Turned off smoothing on 1 picture (PDF/A shows pictures exactly as stored).',
        'Recompressed 1 part of the file from LZW to Flate.',
        "Removed 1 colour transfer setting PDF/A doesn't allow.",
        'Embedded Helvetica as Liberation Sans.',
        "Gave the file's CMYK colours a colour profile, so they print the same everywhere."
      ])
    )
  })

  it('writes PDF/A-2b with those fixes made', async () => {
    const { bytes } = await convertToPdfA(await sink())
    keep('sink-2b.pdf', bytes)
    const doc = await expectArchive(bytes, 'B')
    const xmp = xmpOf(doc)
    expect(xmp).not.toContain('acme')
    expect(xmp).toContain('Everything forbidden')
    const names = doc.catalog.lookup(N('Names'))
    expect(names instanceof PDFDict && (names.has(N('JavaScript')) || names.has(N('EmbeddedFiles')))).toBe(false)
    expect(doc.catalog.has(N('OpenAction'))).toBe(false)
    const page = doc.getPage(0)
    const annots = page.node.Annots()!.asArray().map((r) => doc.context.lookup(r) as PDFDict)
    const types = annots.map((a) => String(a.lookup(N('Subtype'))))
    expect(types).toEqual(['/Link', '/Link', '/Link', '/Link', '/Square', '/Widget'])
    const actions = annots.slice(0, 4).map((a) => a.lookup(N('A')))
    expect(actions[0]).toBeUndefined()
    expect(actions[1]).toBeUndefined()
    expect(String((actions[2] as PDFDict).lookup(N('N')))).toBe('/NextPage')
    expect(String((actions[3] as PDFDict).lookup(N('S')))).toBe('/URI')
    for (const a of annots) {
      const f = (a.lookup(N('F')) as PDFNumber).asNumber()
      expect(f & 4).toBe(4)
      expect(f & (1 | 2 | 32 | 256)).toBe(0)
    }
    expect((annots[4].lookup(N('AP')) as PDFDict).lookup(N('N'))).toBeInstanceOf(PDFStream)
    const widgetLook = annots[5].lookup(N('AP')) as PDFDict
    expect(widgetLook.keys().map(String)).toEqual(['/N'])
    expect(widgetLook.lookup(N('N'))).toBeInstanceOf(PDFDict)
    const all = await everything(bytes)
    expect(all).not.toContain('attached notes')
    expect(all).not.toContain('app.alert')
    expect(all).not.toContain('/LZWDecode')
    expect(all).not.toContain('/Interpolate')
    expect(all).not.toMatch(/\/TR\s*\/Identity/)
    expect(all).toContain('300 300 50 50 re f')
    const cs = page.node.Resources()!.lookup(N('ColorSpace')) as PDFDict
    const def = cs.lookup(N('DefaultCMYK')) as PDFArray
    expect(String(def.lookup(0))).toBe('/ICCBased')
    expect((def.lookup(1) as PDFStream).dict.lookup(N('N'))).toEqual(PDFNumber.of(4))
  })
})

/** A one-page file whose page draws `content` with the fonts given (each a font dictionary literal, or a ref). */
async function rawPage(content: Uint8Array | string, fonts: (doc: PDFDocument) => Promise<Record<string, unknown>> | Record<string, unknown> = () => ({})): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  const page = doc.addPage([400, 400])
  const ctx = doc.context
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content
  page.node.set(N('Contents'), ctx.register(ctx.flateStream(bytes)))
  page.node.set(N('Resources'), ctx.obj({ Font: (await fonts(doc)) as never }))
  return doc.save()
}

/** Liberation Sans embedded by pdf-lib (a Type0 font), with its ToUnicode map removed; `whole` keeps the full program and its character map. */
async function withoutToUnicode(whole: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  const { default: fontkit } = await import('@cantoo/fontkit')
  doc.registerFontkit(fontkit as never)
  const font = await doc.embedFont(liberation('LiberationSans-Regular.ttf'), { subset: !whole })
  doc.addPage([400, 400]).drawText('Unicode test', { x: 40, y: 300, size: 14, font })
  await font.embed()
  ;(doc.context.lookup(font.ref) as PDFDict).delete(N('ToUnicode'))
  return doc.save()
}

/** text.pdf with a recognized-text layer (invisible Helvetica, Tr 3) over page 1, as Recognize text writes it. */
async function ocrText(): Promise<Uint8Array> {
  const words = [
    { text: 'Recognized', x0: 100, y0: 100, x1: 400, y1: 140, conf: 95 },
    { text: 'words', x0: 420, y0: 100, x1: 600, y1: 140, conf: 95 }
  ]
  return addTextLayer(pdfFixture('text.pdf'), [{ page: 1, widthPx: 1224, heightPx: 1584, lines: [{ words }], confidence: 95 }])
}

describe('fonts drive the checks (contentUse)', () => {
  it('offers 2u for text.pdf and writes it', async () => {
    const { bytes, level } = await convertToPdfA(pdfFixture('text.pdf'), { level: '2u' })
    expect(level).toBe('2u')
    await expectArchive(bytes, 'U')
    keep('text-2u.pdf', bytes)
  })

  it('refuses 2u when a font has no ToUnicode and its program maps nothing back (a subset), and still writes 2b', async () => {
    const file = await withoutToUnicode(false)
    const report = await checkPdfA(file)
    expect(report.unicodeOk).toBe(false)
    expect(report.blockers).toEqual([])
    await expect(convertToPdfA(file, { level: '2u' })).rejects.toMatchObject({ code: 'pdfa', message: expect.stringContaining('PDF/A-2u') })
    const { bytes } = await convertToPdfA(file)
    await expectArchive(bytes, 'B')
    keep('subset-no-unicode-2b.pdf', bytes)
  })

  it('offers 2u when a whole embedded font lacks ToUnicode but its own character map has every glyph, and writes the map', async () => {
    const file = await withoutToUnicode(true)
    expect((await checkPdfA(file)).unicodeOk).toBe(true)
    const { bytes } = await convertToPdfA(file, { level: '2u' })
    const doc = await expectArchive(bytes, 'U')
    const font = contentUse(doc).fonts.find((f) => f.dict.has(N('DescendantFonts')))!
    expect(font.unicodeComplete).toBe(true)
    expect(await pageTexts(bytes)).toEqual(['Unicode test'])
    keep('whole-cmap-2u.pdf', bytes)
  })

  it('leaves a font used only for invisible recognized text (Tr 3) unembedded, and embeds the visible one', async () => {
    const { bytes, report } = await convertToPdfA(await ocrText(), { level: '2u' })
    expect(report.fixes.map((f) => f.what)).toContain("Left 1 font used only for invisible text (recognized text over a scan) as they are; PDF/A doesn't require them.")
    const doc = await expectArchive(bytes, 'U')
    const fonts = contentUse(doc).fonts
    const invisible = fonts.filter((f) => [...f.renderModes].every((m) => m === 3))
    expect(invisible.length).toBe(1)
    expect(invisible[0].embedded).toBe(false)
    expect(fonts.filter((f) => !invisible.includes(f)).every((f) => f.embedded)).toBe(true)
    expect((await pageTexts(bytes))[0]).toContain('Recognized words')
    keep('text-ocr-2u.pdf', bytes)
  })
})

describe('blockers', () => {
  const cases: [string, () => Promise<Uint8Array>, RegExp][] = [
    ['PostScript', () => rawPage('q Q (showpage) PS'), /PostScript code/],
    ['an undefined operator', () => rawPage('q 1 0 0 1 0 0 cm zz Q'), /instruction PDF doesn't define/],
    [
      'an LZW inline picture',
      () => {
        const data = lzw(Uint8Array.of(0, 128, 255, 64))
        const head = new TextEncoder().encode('q 10 0 0 10 50 50 cm BI /W 2 /H 2 /CS /G /BPC 8 /F /LZW ID ')
        const tail = new TextEncoder().encode(' EI Q')
        return rawPage(Uint8Array.from([...head, ...data, ...tail]))
      },
      /inside the page drawing is compressed with LZW/
    ],
    [
      'a CID font that is not embedded',
      () =>
        rawPage('BT /F1 12 Tf 50 300 Td <00010002> Tj ET', () => ({
          F1: {
            Type: 'Font',
            Subtype: 'Type0',
            BaseFont: 'MSMincho',
            Encoding: 'Identity-H',
            DescendantFonts: [{ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'MSMincho', CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Japan1'), Supplement: 4 }, FontDescriptor: { Type: 'FontDescriptor', FontName: 'MSMincho', Flags: 4, FontBBox: [0, -140, 1000, 860], ItalicAngle: 0, Ascent: 860, Descent: -140, CapHeight: 700, StemV: 80 } }]
          }
        })),
      /MSMincho isn't in the file, and LeafWorks can't add a font of its kind/
    ],
    ['Symbol not embedded', () => rawPage('BT /F1 12 Tf 50 300 Td (abc) Tj ET', () => ({ F1: { Type: 'Font', Subtype: 'Type1', BaseFont: 'Symbol' } })), /symbol font Symbol/],
    ['ZapfDingbats not embedded', () => rawPage('BT /F1 12 Tf 50 300 Td (abc) Tj ET', () => ({ F1: { Type: 'Font', Subtype: 'Type1', BaseFont: 'ZapfDingbats' } })), /symbol font Zapf Dingbats/],
    ['a font with no metric-compatible substitute', () => rawPage('BT /F1 12 Tf 50 300 Td (Hi) Tj ET', () => ({ F1: { Type: 'Font', Subtype: 'TrueType', BaseFont: 'Garamond', Encoding: 'WinAnsiEncoding' } })), /Garamond isn't in the file, and no font with the same letter widths/],
    [
      'widths a substitute would change',
      () => rawPage('BT /F1 12 Tf 50 300 Td (Hi) Tj ET', () => ({ F1: { Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 126, Widths: Array(95).fill(900) } })),
      /Liberation Sans \(standing in for Helvetica\) has different letter widths/
    ],
    [
      '.notdef codes',
      async () => {
        const doc = await PDFDocument.load(await withoutToUnicode(true), { updateMetadata: false })
        const page = doc.getPage(0)
        page.node.set(N('Contents'), doc.context.register(doc.context.flateStream(`BT /${page.node.Resources()!.lookup(N('Font'), PDFDict).keys()[0].decodeText()} 12 Tf 50 300 Td <0000> Tj ET`)))
        return doc.save()
      },
      /draws 1 character it has no glyph for \(\.notdef\)/
    ]
  ]
  for (const [name, make, why] of cases) {
    it(`reports ${name} as a blocker and won't convert`, async () => {
      const file = await make()
      const report = await checkPdfA(file)
      expect(report.blockers.map((b) => b.what).join('\n')).toMatch(why)
      expect(report.blockers[0].where).toBe('page 1')
      await expect(convertToPdfA(file)).rejects.toMatchObject({ code: 'pdfa', message: expect.stringMatching(/^This PDF can't be made PDF\/A: /) })
    })
  }
})

describe('keepPdfA', () => {
  async function claimed(bytes: Uint8Array, part: number, level: string): Promise<Uint8Array> {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false })
    const xmp = `<rdf:Description xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdfaid:part="${part}" pdfaid:conformance="${level}"/>`
    doc.catalog.set(N('Metadata'), doc.context.register(doc.context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' })))
    return doc.save()
  }

  it('keeps a file that claimed 2b as 2b', async () => {
    const r = await keepPdfA(await claimed(pdfFixture('text.pdf'), 2, 'B'), 'PDF/A-2b')
    expect(r).toMatchObject({ kept: true, level: '2b' })
    if (r.kept) {
      await expectArchive(r.bytes, 'B')
      keep('keep-2b.pdf', r.bytes)
    }
  })

  it('saves a file that claimed 1a as 2u when every font maps to Unicode', async () => {
    const r = await keepPdfA(await claimed(pdfFixture('text.pdf'), 1, 'A'), 'PDF/A-1a')
    expect(r).toMatchObject({ kept: true, level: '2u' })
    if (r.kept) {
      await expectArchive(r.bytes, 'U')
      keep('keep-1a-to-2u.pdf', r.bytes)
    }
  })

  it('saves a u-level claim as 2b when a font no longer maps to Unicode', async () => {
    const r = await keepPdfA(await claimed(await withoutToUnicode(false), 2, 'U'), 'PDF/A-2u')
    expect(r).toMatchObject({ kept: true, level: '2b' })
  })

  it("takes the claim out and says why when the edited file can't stay PDF/A", async () => {
    const file = await claimed(await rawPage('BT /F1 12 Tf 50 300 Td (abc) Tj ET', () => ({ F1: { Type: 'Font', Subtype: 'Type1', BaseFont: 'Symbol' } })), 2, 'B')
    const r = await keepPdfA(file, 'PDF/A-2b')
    expect(r.kept).toBe(false)
    if (!r.kept) {
      expect(r.why).toBe("The symbol font Symbol isn't in the file, and LeafWorks can't add it yet (page 1).")
      expect(claimsPdfA(await PDFDocument.load(r.bytes, { updateMetadata: false }))).toBeNull()
    }
  })

  it('throws only for an encrypted file', async () => {
    await expect(keepPdfA(pdfFixture('encrypted.pdf'), 'PDF/A-2b')).rejects.toMatchObject({ code: 'pdfa' })
  })
})

/** Liberation Sans embedded whole as a simple TrueType font by hand, drawing "Hi" on a page, with the flags, encoding and width error asked for. */
async function simpleTrueType(o: { flags: number; encoding?: string; widthError?: number }): Promise<Uint8Array> {
  const { default: fontkit } = await import('@cantoo/fontkit')
  const program = liberation('LiberationSans-Regular.ttf')
  const font = fontkit.create(program) as import('@cantoo/fontkit').Font
  const win = (await import('@shared/pdf/content/encodings')).encodingTable('WinAnsiEncoding')!
  const { glyphUnicode } = await import('@shared/pdf/content/encodings')
  const widths = Array.from({ length: 95 }, (_, i) => {
    const text = glyphUnicode(win[32 + i] ?? '')
    const g = text ? font.glyphForCodePoint(text.codePointAt(0)!) : null
    return Math.round(((g?.advanceWidth ?? 0) * 1000) / font.unitsPerEm) + (o.widthError ?? 0)
  })
  return rawPage('BT /F1 12 Tf 50 300 Td (Hi) Tj ET', (doc) => {
    const ctx = doc.context
    const file = ctx.register(ctx.flateStream(program, { Length1: program.length }))
    const desc = ctx.register(ctx.obj({ Type: 'FontDescriptor', FontName: 'LiberationSans', Flags: o.flags, FontBBox: [-200, -300, 1200, 1000], ItalicAngle: 0, Ascent: 905, Descent: -212, CapHeight: 729, StemV: 80, FontFile2: file }))
    return { F1: { Type: 'Font', Subtype: 'TrueType', BaseFont: 'LiberationSans', FirstChar: 32, LastChar: 126, Widths: widths, FontDescriptor: desc, ...(o.encoding ? { Encoding: o.encoding } : {}) } }
  })
}

/** A one-page file with `extra` applied to it before saving. */
async function edited(extra: (doc: PDFDocument) => void | Promise<void>, base?: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(base ?? (await makePdf([{ lines: ['Edited'] }])), { updateMetadata: false })
  await extra(doc)
  return doc.save({ updateFieldAppearances: false })
}

/** Converts, keeps the result for veraPDF, and gives the loaded copy. */
async function converted(name: string, file: Uint8Array, level: '2b' | '2u' = '2b'): Promise<{ doc: PDFDocument; fixes: string[] }> {
  const { bytes, report } = await convertToPdfA(file, { level })
  keep(`${name}-${level}.pdf`, bytes)
  return { doc: await expectArchive(bytes, level === '2u' ? 'U' : 'B'), fixes: report.fixes.map((f) => f.what) }
}

describe('found in review', () => {
  it('removes actions from form fields, SubmitForm too (PDF/A forbids /A on widgets and fields)', async () => {
    const file = await edited(async (doc) => {
      const button = doc.getForm().createButton('send')
      button.addToPage('Send', doc.getPage(0), { x: 72, y: 300, width: 80, height: 24 })
      button.acroField.getWidgets()[0].dict.set(N('A'), doc.context.obj({ S: 'SubmitForm', F: PDFString.of('https://example.com') }))
    })
    const { doc, fixes } = await converted('widget-action', file)
    expect(fixes).toContain("Removed 1 action from form fields (PDF/A doesn't allow form fields to run actions).")
    const widget = doc.getForm().getFields()[0].acroField.getWidgets()[0]
    expect(widget.dict.has(N('A'))).toBe(false)
  })

  it('makes an embedded symbolic TrueType font with an encoding non-symbolic, so its encoding is allowed', async () => {
    const { doc } = await converted('symbolic-tt', await simpleTrueType({ flags: 4, encoding: 'WinAnsiEncoding' }))
    const f = contentUse(doc).fonts[0].dict
    const flags = ((f.lookup(N('FontDescriptor')) as PDFDict).lookup(N('Flags')) as PDFNumber).asNumber()
    expect(flags & 4).toBe(0)
    expect(flags & 32).toBe(32)
    expect(await pageTexts(await doc.save())).toEqual(['Hi'])
  })

  it('gives an embedded non-symbolic TrueType font with no encoding a WinAnsi one that draws the same glyphs', async () => {
    const { doc } = await converted('nonsymbolic-tt', await simpleTrueType({ flags: 32 }))
    const enc = contentUse(doc).fonts[0].dict.lookup(N('Encoding'))
    expect(enc instanceof PDFName ? enc.decodeText() : String((enc as PDFDict).lookup(N('BaseEncoding')))).toMatch(/WinAnsiEncoding/)
    expect(await pageTexts(await doc.save())).toEqual(['Hi'])
  })

  it("corrects an embedded font's stated widths to the font's own and says so", async () => {
    const { doc, fixes } = await converted('wrong-widths', await simpleTrueType({ flags: 32, encoding: 'WinAnsiEncoding', widthError: 40 }))
    expect(fixes).toContain("Corrected the letter widths the file states for the font Liberation Sans to the font's own (text may shift slightly).")
    expect(doc).toBeTruthy()
  })

  it('blocks an undefined operator even inside BX/EX', async () => {
    const report = await checkPdfA(await rawPage('BX /Foo bogusop EX'))
    expect(report.blockers.map((b) => b.what)).toContain("The drawing uses an instruction PDF doesn't define, which PDF/A forbids.")
  })

  it('refuses 2u when a ToUnicode maps a used code to U+0000', async () => {
    const file = await edited(async (doc) => {
      const font = contentUse(doc).fonts[0]
      const codes = [...font.codes].map((c) => `<${c.toString(16).padStart(4, '0')}> <0000>`)
      const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Bad def 1 begincodespacerange <0000> <FFFF> endcodespacerange ${codes.length} beginbfchar ${codes.join(' ')} endbfchar endcmap CMapName currentdict /CMap defineresource pop end end`
      font.dict.set(N('ToUnicode'), doc.context.register(doc.context.flateStream(cmap)))
    }, await withoutToUnicode(false))
    expect((await checkPdfA(file)).unicodeOk).toBe(false)
  })

  it('lists every layer in a layer order that leaves one out', async () => {
    const file = await edited((doc) => {
      const ctx = doc.context
      const one = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of('One') }))
      const two = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of('Two') }))
      doc.catalog.set(N('OCProperties'), ctx.obj({ OCGs: [one, two], D: { Name: PDFString.of('Default'), Order: [one] } }))
    })
    const { doc } = await converted('layer-order', file)
    const order = ((doc.catalog.lookup(N('OCProperties')) as PDFDict).lookup(N('D')) as PDFDict).lookup(N('Order')) as PDFArray
    expect(order.size()).toBe(2)
  })

  it('keeps one look (the shown state) for a comment whose normal look is a dictionary of states', async () => {
    const file = await edited((doc) => {
      const ctx = doc.context
      const look = ctx.register(ctx.stream('1 0 0 RG 0 0 50 50 re S', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 50, 50] }))
      doc.getPage(0).node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Square', Rect: [100, 100, 150, 150], F: 4, AS: 'On', AP: { N: { On: look } } })))
    })
    const { doc } = await converted('comment-states', file)
    const annot = doc.context.lookup(doc.getPage(0).node.Annots()!.get(0)) as PDFDict
    expect((annot.lookup(N('AP')) as PDFDict).lookup(N('N'))).toBeInstanceOf(PDFStream)
  })

  it('removes alternate presentations (slide shows) and page steps', async () => {
    const file = await edited((doc) => {
      doc.catalog.set(N('Names'), doc.context.obj({ AlternatePresentations: { Names: [] } }))
      doc.getPage(0).node.set(N('PresSteps'), doc.context.obj({ Type: 'NavNode' }))
    })
    const { doc } = await converted('presentations', file)
    expect((doc.catalog.lookup(N('Names')) as PDFDict | undefined)?.has(N('AlternatePresentations')) ?? false).toBe(false)
    expect(doc.getPage(0).node.has(N('PresSteps'))).toBe(false)
  })

  it('draws a look for a comment with zero width but some height', async () => {
    const file = await edited((doc) => {
      doc.getPage(0).node.addAnnot(doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Square', Rect: [100, 100, 100, 200], C: [0, 0, 1], F: 4 })))
    })
    const { doc } = await converted('zero-width', file)
    expect((doc.context.lookup(doc.getPage(0).node.Annots()!.get(0)) as PDFDict).has(N('AP'))).toBe(true)
  })

  it('names font dictionaries that lack /Type /Font', async () => {
    const file = await rawPage('BT /F1 12 Tf 50 300 Td (Hi) Tj ET', () => ({ F1: { Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' } }))
    const { doc } = await converted('font-no-type', file)
    expect(String(contentUse(doc).fonts[0].dict.lookup(N('Type')))).toBe('/Font')
  })

  it('removes an action with no type whose next action is JavaScript', async () => {
    const file = await edited((doc) => {
      const ctx = doc.context
      doc.getPage(0).node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [72, 600, 200, 620], F: 4, Border: [0, 0, 0], A: { Next: { S: 'JavaScript', JS: PDFString.of('app.alert(9)') } } })))
    })
    const { doc } = await converted('untyped-action', file)
    expect((doc.context.lookup(doc.getPage(0).node.Annots()!.get(0)) as PDFDict).has(N('A'))).toBe(false)
  })

  it('reports the XFA form removed even when a field needed a look drawn', async () => {
    const file = await edited((doc) => {
      const field = doc.getForm().createTextField('name')
      field.addToPage(doc.getPage(0), { x: 72, y: 300, width: 200, height: 20 })
      field.acroField.getWidgets()[0].dict.delete(N('AP'))
      ;(doc.catalog.lookup(N('AcroForm')) as PDFDict).set(N('XFA'), PDFString.of('<xdp/>'))
    })
    const report = await checkPdfA(file)
    expect(report.fixes.map((f) => f.what)).toContain('Removed the dynamic (XFA) form; the ordinary form fields stay.')
  })

  it("protects a file whose XMP can't be read without deleting that XMP", async () => {
    const file = await edited((doc) => {
      const bad = PDFRawStream.of(doc.context.obj({ Type: 'Metadata', Subtype: 'XML', Filter: 'FlateDecode' }), Uint8Array.of(1, 2, 3, 4, 5))
      doc.catalog.set(N('Metadata'), doc.context.register(bad))
    })
    const out = await PDFDocument.load(await unlockPdf(await protectPdf(file, 'pw'), 'pw'), { updateMetadata: false })
    expect(out.catalog.has(N('Metadata'))).toBe(true)
  })
})

describe('refusals and claims', () => {
  it('refuses an encrypted file whose password LeafWorks was not given, and the check says why', async () => {
    await expect(convertToPdfA(pdfFixture('encrypted.pdf'))).rejects.toMatchObject({ code: 'pdfa' })
    const report = await checkPdfA(pdfFixture('encrypted.pdf'))
    expect(report.blockers[0].what).toMatch(/password/)
  })

  it('reports an existing claim with its level', async () => {
    const { bytes } = await convertToPdfA(pdfFixture('text.pdf'))
    expect((await checkPdfA(bytes)).claimed).toBe('PDF/A-2b')
    expect((await readProperties(bytes)).standard).toBe('PDF/A-2b')
  })

  it('protects a PDF/A file by taking its claim out, and the batch protect step does the same', async () => {
    const { bytes } = await convertToPdfA(pdfFixture('text.pdf'))
    const out = await protectPdf(bytes, 'pw')
    const plain = await PDFDocument.load(await unlockPdf(out, 'pw'), { updateMetadata: false })
    expect(claimsPdfA(plain)).toBeNull()
    expect(xmpOf(plain)).toContain('Text fixture')
    const batch = await runSteps(bytes, [{ op: 'protect' }], { fileName: 'a.pdf', password: 'pw' })
    expect(claimsPdfA(await PDFDocument.load(await unlockPdf(batch, 'pw'), { updateMetadata: false }))).toBeNull()
  })
})
