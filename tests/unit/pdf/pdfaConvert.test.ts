// The PDF/A converter for PDFs from elsewhere (pdfaConvert.ts): what it fixes, what it refuses, and the files it
// writes. Fonts come from the shipped Liberation faces only, so results don't depend on this PC's fonts. With
// PRESS_PDFA_OUT set, every converted file is also written there for a veraPDF check (a development step only).

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFStream, PDFString, StandardFonts, decodePDFRawStream } from 'pdf-lib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { contentUse } from '@shared/pdf/content'
import { isUnsupported } from '@shared/pdf/content/stream'
import { claimsPdfA, openEmbeddedProgram, widthsAgree } from '@shared/pdf/fontEmbed'
import { setFontSource } from '@shared/pdf/fonts'
import { checkPdfA, convertToPdfA, pagesText } from '@shared/pdf/pdfaConvert'
import { readProperties } from '@shared/pdf/properties'
import { protectPdf, unlockPdf } from '@shared/pdf/security'
import { runSteps } from '@shared/pdf/batch'
import { BUNDLED, memorySource } from './fontHelpers'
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
