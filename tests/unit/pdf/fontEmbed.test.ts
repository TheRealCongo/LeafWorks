import { existsSync, readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib'
import { afterEach, describe, expect, it } from 'vitest'
import { PdfError } from '@shared/pdf/errors'
import { canDraw, claimsPdfA, drawingFont, embedResolved, extractFace, openEmbeddedProgram } from '@shared/pdf/fontEmbed'
import { embedRights, loadFontkit, setFontSource, type FaceInfo, type ResolvedFont } from '@shared/pdf/fonts'
import { readFaces } from '../../../src/main/systemFonts'
import { BUNDLED, liberation, memorySource, WINDOWS_FONTS, withFsType } from './fontHelpers'
import { pageTexts } from './helpers'

afterEach(() => setFontSource(null))

const WIN_FONTS = join(process.env['WINDIR'] ?? 'C:\\Windows', 'Fonts')

function resolved(file: string, opts: { fsType?: number; subset?: boolean } = {}): ResolvedFont {
  const bytes = opts.fsType === undefined ? liberation(file) : withFsType(liberation(file), opts.fsType)
  const r = embedRights(opts.fsType ?? 0)
  const face: FaceInfo = {
    id: `bundled:${file}#0`,
    source: 'bundled',
    file,
    index: 0,
    postscriptName: file.replace(/\.ttf$/, ''),
    family: 'Liberation Sans',
    style: 'Regular',
    weight: 400,
    italic: false,
    fsType: opts.fsType ?? 0,
    outlines: 'truetype',
    collection: false
  }
  return { face, bytes, rights: r.rights, subset: opts.subset ?? r.subset, how: 'exact' }
}

/** The Type0 font dictionaries of a saved file. */
async function type0Fonts(bytes: Uint8Array): Promise<{ doc: PDFDocument; fonts: PDFDict[] }> {
  const doc = await PDFDocument.load(bytes)
  const fonts: PDFDict[] = []
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict && obj.lookup(PDFName.of('Subtype')) === PDFName.of('Type0')) fonts.push(obj)
  }
  return { doc, fonts }
}

function descriptorOf(font: PDFDict): PDFDict {
  const kid = (font.lookup(PDFName.of('DescendantFonts')) as PDFArray).lookup(0) as PDFDict
  return kid.lookup(PDFName.of('FontDescriptor')) as PDFDict
}

const program = (desc: PDFDict, key: 'FontFile2' | 'FontFile3'): PDFRawStream => desc.lookup(PDFName.of(key)) as PDFRawStream

async function drawOne(r: ResolvedFont, text: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await embedResolved(doc, r)
  doc.addPage([400, 200]).drawText(text, { x: 20, y: 100, size: 14, font })
  return doc.save()
}

describe('embedResolved', () => {
  it('embeds a Liberation subset as Type0 with FontFile2 and ToUnicode, and pdf.js reads the text back', async () => {
    const out = await drawOne(resolved('LiberationSans-Regular.ttf'), 'Ωmega Жанна')
    const { fonts } = await type0Fonts(out)
    expect(fonts).toHaveLength(1)
    expect(fonts[0].lookup(PDFName.of('ToUnicode'))).toBeInstanceOf(PDFRawStream)
    const ff2 = program(descriptorOf(fonts[0]), 'FontFile2')
    expect(ff2).toBeInstanceOf(PDFRawStream)
    expect(decodePDFRawStream(ff2).decode().length).toBeLessThan(liberation('LiberationSans-Regular.ttf').length / 4)
    expect((await pageTexts(out))[0]).toBe('Ωmega Жанна')
  })

  it('embeds a no-subsetting font whole', async () => {
    const font = withFsType(liberation('LiberationMono-Regular.ttf'), 0x100)
    const out = await drawOne(resolved('LiberationMono-Regular.ttf', { fsType: 0x100 }), 'x = 1')
    const ff2 = program(descriptorOf((await type0Fonts(out)).fonts[0]), 'FontFile2')
    expect(Buffer.from(decodePDFRawStream(ff2).decode()).equals(Buffer.from(font))).toBe(true)
    expect((await pageTexts(out))[0]).toBe('x = 1')
  })

  it('embeds one font per document and face', async () => {
    const doc = await PDFDocument.create()
    const r = resolved('LiberationSans-Regular.ttf')
    const [a, b] = await Promise.all([embedResolved(doc, r), embedResolved(doc, r)])
    expect(a).toBe(b)
  })

  it.skipIf(!existsSync(join(WIN_FONTS, 'cambria.ttc')))('cuts one face out of a .ttc file instead of embedding the collection', async () => {
    const file = join(WIN_FONTS, 'cambria.ttc')
    const ttc = new Uint8Array(readFileSync(file))
    const faces = (await readFaces(file)).faces
    expect(faces.length).toBeGreaterThan(1)
    const face = faces[1]
    const r: ResolvedFont = { face: { ...face, id: 'system:cambria.ttc#1', source: 'system', file }, bytes: ttc, rights: 'edit', subset: false, how: 'exact' }
    const out = await drawOne(r, 'Cambria')
    const data = decodePDFRawStream(program(descriptorOf((await type0Fonts(out)).fonts[0]), 'FontFile2')).decode()
    expect(String.fromCharCode(...data.subarray(0, 4))).not.toBe('ttcf')
    expect(data.length).toBeLessThan(ttc.length)
    const fk = await loadFontkit()
    expect((fk.create(data) as { postscriptName: string }).postscriptName).toBe(face.postscriptName)
    expect(extractFace(ttc, 1)).toEqual(data)
  }, 60_000)

  const cff = WINDOWS_FONTS ? readdirSync(WIN_FONTS).find((f) => /\.otf$/i.test(f)) : undefined
  it.skipIf(!cff)('writes a whole CFF font as FontFile3 /OpenType', async () => {
    const file = join(WIN_FONTS, cff!)
    const bytes = new Uint8Array(readFileSync(file))
    const face = (await readFaces(file)).faces[0]
    expect(face.outlines).toBe('cff')
    const r: ResolvedFont = { face: { ...face, id: `system:${cff}#0`, source: 'system', file }, bytes, rights: 'edit', subset: false, how: 'exact' }
    const out = await drawOne(r, 'Abc')
    const desc = descriptorOf((await type0Fonts(out)).fonts[0])
    const ff3 = program(desc, 'FontFile3')
    expect(ff3.dict.lookup(PDFName.of('Subtype'))).toBe(PDFName.of('OpenType'))
    expect(Buffer.from(decodePDFRawStream(ff3).decode()).equals(Buffer.from(bytes))).toBe(true)
    expect(desc.lookup(PDFName.of('FontFile2'))).toBeUndefined()
    const kid = ((await type0Fonts(out)).fonts[0].lookup(PDFName.of('DescendantFonts')) as PDFArray).lookup(0) as PDFDict
    expect(kid.lookup(PDFName.of('Subtype'))).toBe(PDFName.of('CIDFontType0'))
    expect((await pageTexts(out))[0]).toBe('Abc')
  })
})

describe('drawingFont', () => {
  it('keeps the standard Helvetica for WinAnsi text in a file that claims no PDF/A', async () => {
    setFontSource(memorySource(BUNDLED))
    const doc = await PDFDocument.create()
    const font = await drawingFont(doc, 'Café – 10 €', { use: 'output' })
    expect(font.name).toBe('Helvetica')
    expect((await drawingFont(doc, 'Bold', { use: 'output', bold: true })).name).toBe('Helvetica-Bold')
    expect(await drawingFont(doc, 'Again', { use: 'edit' })).toBe(font)
  })

  it('embeds a font when the file claims PDF/A, even for WinAnsi text', async () => {
    setFontSource(memorySource(BUNDLED))
    const doc = await PDFDocument.create()
    doc.addPage()
    const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdfaid:part="2" pdfaid:conformance="B"/></rdf:RDF></x:xmpmeta>'
    doc.catalog.set(PDFName.of('Metadata'), doc.context.register(doc.context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' })))
    const again = await PDFDocument.load(await doc.save())
    expect(claimsPdfA(again)).toEqual({ part: 2, level: 'B' })
    const font = await drawingFont(again, 'Plain text', { use: 'output' })
    expect(font.name).toBe('LiberationSans')
  })

  it('embeds a font that has the characters, and names one no font has', async () => {
    setFontSource(memorySource(BUNDLED))
    const doc = await PDFDocument.create()
    const font = await drawingFont(doc, 'Ωmega', { use: 'edit' })
    expect(font.name).toBe('LiberationSans')
    expect(canDraw(font, 'Жанна\n')).toBe(true)
    expect(canDraw(font, '東京')).toBe(false)
    const e = await drawingFont(doc, 'a\u0378', { use: 'edit' }).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(PdfError)
    expect([(e as PdfError).code, (e as PdfError).message]).toEqual(['font', 'No font on this PC can show "\u0378" (U+0378).'])
  })

  it('refuses non-WinAnsi text without a font source, as before', async () => {
    const e = await drawingFont(await PDFDocument.create(), 'Ω', { use: 'output' }).catch((x: unknown) => x)
    expect((e as PdfError).message).toBe('No font on this PC can show "Ω" (U+03A9).')
  })
})

describe('openEmbeddedProgram', () => {
  it('reads the fsType of a whole embedded font, and tells a subset apart', async () => {
    const whole = await drawOne(resolved('LiberationSerif-Regular.ttf', { fsType: 0x4, subset: false }), 'View only')
    const got = await openEmbeddedProgram((await type0Fonts(whole)).fonts[0])
    expect(got && [got.rights, got.kind, got.whole, got.font?.postscriptName]).toEqual(['print', 'TrueType', true, 'LiberationSerif'])
    const subset = await drawOne(resolved('LiberationSerif-Regular.ttf'), 'Subset')
    const sub = await openEmbeddedProgram((await type0Fonts(subset)).fonts[0])
    expect(sub && [sub.kind, sub.whole]).toEqual(['TrueType', false])
  })

  it('gives null for a standard font with nothing embedded', async () => {
    const doc = await PDFDocument.create()
    const font = await doc.embedFont('Helvetica')
    doc.addPage().drawText('x', { font })
    const again = await PDFDocument.load(await doc.save())
    let dict: PDFDict | undefined
    for (const [, obj] of again.context.enumerateIndirectObjects()) if (obj instanceof PDFDict && obj.lookup(PDFName.of('Type')) === PDFName.of('Font')) dict = obj
    expect(await openEmbeddedProgram(dict!)).toBeNull()
  })
})
