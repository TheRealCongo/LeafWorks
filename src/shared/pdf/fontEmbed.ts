// Embedding the fonts the font layer picks (fonts.ts) into a pdf-lib document, and reading the fonts a PDF already
// embeds. pdf-lib embeds through fontkit, which is imported on first use. Two of pdf-lib's whole-font embeds are
// wrong and are fixed here: a face of a .ttc file would carry the entire collection, so the face is cut out first;
// and a whole CFF OpenType font would be labelled a bare CFF program, so its stream is written as /OpenType.

import { PDFArray, PDFDict, PDFDocument, PDFFont, PDFName, PDFRawStream, PDFRef, PDFSignature, PDFStream, StandardFontEmbedder, StandardFonts, decodePDFRawStream, parsePDFAConformanceFromXmp } from 'pdf-lib'
import type { PDFContext } from 'pdf-lib'
import type { Font } from '@cantoo/fontkit'
import { PdfError } from './errors'
import { codePoints, embedRights, loadFontkit, nameCharacter, resolveFont, type EmbedRights, type FontUse, type FsTypeBits, type ResolvedFont } from './fonts'

const embedded = new WeakMap<PDFDocument, Map<string, Promise<PDFFont>>>()

function cacheOf(doc: PDFDocument): Map<string, Promise<PDFFont>> {
  let m = embedded.get(doc)
  if (!m) embedded.set(doc, (m = new Map()))
  return m
}

const u32 = (b: Uint8Array, at: number): number => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0
const u16 = (b: Uint8Array, at: number): number => (b[at] << 8) | b[at + 1]

/** One face of a .ttc or .otc collection as a font file of its own: its table directory and the tables it points at. */
export function extractFace(bytes: Uint8Array, index: number): Uint8Array {
  if (String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== 'ttcf') return bytes
  const count = u32(bytes, 8)
  if (index < 0 || index >= count) throw new PdfError('font', `That font collection has no face ${index}.`)
  const at = u32(bytes, 12 + index * 4)
  const tables = u16(bytes, at + 4)
  const head = 12 + tables * 16
  const pad = (n: number): number => (n + 3) & ~3
  let size = head
  for (let i = 0; i < tables; i++) size += pad(u32(bytes, at + 12 + i * 16 + 12))
  const out = new Uint8Array(size)
  const view = new DataView(out.buffer)
  out.set(bytes.subarray(at, at + 12), 0)
  let place = head
  for (let i = 0; i < tables; i++) {
    const rec = at + 12 + i * 16
    const from = u32(bytes, rec + 8)
    const length = u32(bytes, rec + 12)
    out.set(bytes.subarray(rec, rec + 8), 12 + i * 16)
    view.setUint32(12 + i * 16 + 8, place)
    view.setUint32(12 + i * 16 + 12, length)
    out.set(bytes.subarray(from, from + length), place)
    place += pad(length)
  }
  return out
}

/**
 * Embeds a font the font layer resolved, subset unless its maker allows only the whole font. Each face is embedded
 * once per document; later calls give the same PDFFont.
 */
export function embedResolved(doc: PDFDocument, f: ResolvedFont): Promise<PDFFont> {
  const key = `${f.face.id}|${f.subset ? 'subset' : 'whole'}`
  const cache = cacheOf(doc)
  let got = cache.get(key)
  if (!got) {
    got = (async () => {
      doc.registerFontkit((await loadFontkit()) as Parameters<PDFDocument['registerFontkit']>[0])
      const bytes = f.face.collection ? extractFace(f.bytes, f.face.index) : f.bytes
      const font = await doc.embedFont(bytes, { subset: f.subset })
      if (!f.subset && f.face.outlines === 'cff') {
        // A whole CFF OpenType font goes in as CIDFontType0 with FontFile3 /OpenType. pdf-lib asks fontkit for a `cff`
        // property this fontkit doesn't have (it would write FontFile2), and would call the stream a bare CFF program.
        const embedder = (font as unknown as { embedder: { isCFF: () => boolean; embedFontStream: (c: PDFContext) => Promise<PDFRef> } }).embedder
        embedder.isCFF = () => true
        embedder.embedFontStream = async (context) => context.register(context.flateStream(bytes, { Subtype: 'OpenType' }))
      }
      return font
    })()
    got.catch(() => cache.delete(key))
    cache.set(key, got)
  }
  return got
}

const characterSets = new WeakMap<PDFFont, Set<number>>()

/** Whether a font has every character of a text (line breaks and other controls aside). */
export function canDraw(font: PDFFont, text: string): boolean {
  let set = characterSets.get(font)
  if (!set) characterSets.set(font, (set = new Set(font.getCharacterSet())))
  return codePoints(text).every((c) => set!.has(c))
}

let helvetica: StandardFontEmbedder | null = null
/** Whether the standard Helvetica (WinAnsi) has every character of a text. */
const winAnsi = (text: string): boolean => {
  helvetica ??= StandardFontEmbedder.for(StandardFonts.Helvetica as unknown as Parameters<typeof StandardFontEmbedder.for>[0])
  return codePoints(text).every((c) => helvetica!.encoding.canEncodeUnicodeCodePoint(c))
}

/** The PDF/A part and level the file claims in its XMP metadata, or null. */
export function claimsPdfA(doc: PDFDocument): { part: number; level: 'A' | 'B' | 'U' } | null {
  try {
    const meta = doc.catalog.lookup(PDFName.of('Metadata'))
    if (!(meta instanceof PDFRawStream)) return null
    const xml = new TextDecoder('utf-8').decode(decodePDFRawStream(meta).decode())
    const level = /pdfaid:conformance(?:>\s*|\s*=\s*["'])([ABU])/.exec(xml)?.[1] as 'A' | 'B' | 'U' | undefined
    const parsed = parsePDFAConformanceFromXmp(xml)
    if (parsed) return { part: parsed.part, level: parsed.level }
    // pdf-lib reads only the B and U levels; level A is still a PDF/A claim.
    const part = /pdfaid:part(?:>\s*|\s*=\s*["'])([1-4])/.exec(xml)?.[1]
    return part && level ? { part: Number(part), level } : null
  } catch {
    return null
  }
}

/**
 * The font to draw a text with. Text in WinAnsi's characters, in a file that claims no PDF/A, keeps the standard
 * Helvetica as before (nothing embedded). Anything else gets an embedded font from the font layer. When no font on
 * this PC (or shipped with LeafWorks) has a character, a PdfError ('font') names it.
 */
export async function drawingFont(doc: PDFDocument, text: string, o: { use: FontUse; bold?: boolean; family?: string }): Promise<PDFFont> {
  if (!o.family && winAnsi(text) && !claimsPdfA(doc)) {
    const name = o.bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica
    const cache = cacheOf(doc)
    let got = cache.get(name)
    if (!got) cache.set(name, (got = doc.embedFont(name)))
    return got
  }
  const r = await resolveFont({ family: o.family, bold: o.bold, text, use: o.use })
  if ('missing' in r) {
    const c = r.missing.codePointAt(0)!
    throw new PdfError('font', [...r.missing].length === 1 ? `No font on this PC can show ${nameCharacter(c)}.` : `No font on this PC can stand in for ${r.missing}.`)
  }
  return embedResolved(doc, r)
}

/**
 * Lists a font in the form's default resources (AcroForm /DR), where readers look up the font a field's /DA names,
 * so a field can be typed in with it. A different font already listed under the same name is never replaced: this
 * one gets a free name and the fields drawn with it are pointed at that name. NeedAppearances is cleared once every
 * widget has its own appearance.
 */
export function useInForm(doc: PDFDocument, font: PDFFont): void {
  const form = doc.getForm()
  const acro = form.acroForm.dict
  const { context } = doc
  let dr = acro.lookup(PDFName.of('DR'))
  if (!(dr instanceof PDFDict)) acro.set(PDFName.of('DR'), (dr = context.obj({})))
  const drDict = dr as PDFDict
  let fonts = drDict.lookup(PDFName.of('Font'))
  if (!(fonts instanceof PDFDict)) drDict.set(PDFName.of('Font'), (fonts = context.obj({})))
  const fontDict = fonts as PDFDict
  let key = font.name
  for (let n = 1; fontDict.get(PDFName.of(key)) && fontDict.get(PDFName.of(key)) !== font.ref; n++) key = `${font.name}_${n}`
  fontDict.set(PDFName.of(key), font.ref)
  let allDrawn = true
  for (const field of form.getFields()) {
    const widgets = field.acroField.getWidgets()
    // A look is one drawing, or (check boxes, radio buttons) a dictionary of drawings by state. An unsigned
    // signature field has nothing to draw, so it never needs a reader to draw it.
    const drawn = (n: unknown): boolean => n instanceof PDFStream || n instanceof PDFDict
    if (!(field instanceof PDFSignature) && widgets.some((w) => !drawn(w.getAppearances()?.normal))) allDrawn = false
    if (key === font.name) continue
    const da = field.acroField.getDefaultAppearance()
    const drawnWithThis = widgets.some((w) => {
      const n = w.getAppearances()?.normal
      const res = n instanceof PDFStream ? n.dict.lookup(PDFName.of('Resources')) : undefined
      const f = res instanceof PDFDict ? res.lookup(PDFName.of('Font')) : undefined
      return f instanceof PDFDict && f.get(PDFName.of(font.name)) === font.ref
    })
    if (da && drawnWithThis) field.acroField.setDefaultAppearance(da.replace(`/${font.name} `, `/${key} `))
  }
  if (allDrawn) acro.delete(PDFName.of('NeedAppearances'))
}

/** A font program a PDF embeds, opened with fontkit, with what its maker allows. */
export interface EmbeddedProgram {
  /** Null for a bare CFF program (FontFile3 /Type1C or /CIDFontType0C), which fontkit can't open. */
  font: Font | null
  rights: EmbedRights
  kind: 'TrueType' | 'CFF' | 'OpenType'
  /** The whole font, not a subset (a subset's name starts with six capitals and a plus sign, or it has no character map). */
  whole: boolean
}

/**
 * Reads the font program a font dictionary embeds (FontFile2, or FontFile3 /OpenType or bare CFF) and its fsType. A
 * Type1 program (FontFile) or a font with nothing embedded gives null. A program without an OS/2 table counts as
 * installable.
 */
export async function openEmbeddedProgram(fontDict: PDFDict): Promise<EmbeddedProgram | null> {
  let dict = fontDict
  if (fontDict.lookup(PDFName.of('Subtype')) === PDFName.of('Type0')) {
    const kids = fontDict.lookup(PDFName.of('DescendantFonts'))
    const kid = kids instanceof PDFArray ? kids.lookup(0) : undefined
    if (!(kid instanceof PDFDict)) return null
    dict = kid
  }
  const desc = dict.lookup(PDFName.of('FontDescriptor'))
  if (!(desc instanceof PDFDict)) return null
  const ff2 = desc.lookup(PDFName.of('FontFile2'))
  const ff3 = desc.lookup(PDFName.of('FontFile3'))
  const stream = ff2 instanceof PDFRawStream ? ff2 : ff3 instanceof PDFRawStream ? ff3 : null
  if (!stream) return null
  const sub = stream.dict.lookup(PDFName.of('Subtype'))
  const kind: EmbeddedProgram['kind'] = stream === ff2 ? 'TrueType' : sub === PDFName.of('OpenType') ? 'OpenType' : 'CFF'
  const base = fontDict.lookup(PDFName.of('BaseFont'))
  const tagged = base instanceof PDFName && /^[A-Z]{6}\+/.test(base.decodeText())
  if (kind === 'CFF') return { font: null, rights: 'edit', kind, whole: !tagged }
  const fk = await loadFontkit()
  let font: Font | null = null
  try {
    font = fk.create(decodePDFRawStream(stream).decode()) as Font
  } catch {
    return null
  }
  let fsType: unknown
  try {
    fsType = (font as unknown as { 'OS/2'?: { fsType?: unknown } })['OS/2']?.fsType
  } catch {
    fsType = undefined
  }
  // A subset carries a tag before its name, or (as fontkit writes them) has no character map at all.
  let mapped = false
  try {
    mapped = font.characterSet.length > 0
  } catch {
    mapped = false
  }
  return { font, rights: embedRights(fsType as number | FsTypeBits | undefined).rights, kind, whole: !tagged && mapped }
}

/** The text a glyph of a font program stands for, read back from the program's own character map; null when none maps to it. */
export function unicodeOf(font: Font, gid: number): string | null {
  // stringsForGlyph reads the character map backwards (a glyph's own codePoints only echo what it was looked up by).
  // Character maps often send U+FFFF to .notdef; noncharacters, U+0000, U+FEFF and U+FFFD never count as text.
  const ok = (c: number): boolean => c !== 0 && c !== 0xfeff && c !== 0xfffd && (c & 0xfffe) !== 0xfffe && !(c >= 0xfdd0 && c <= 0xfdef)
  try {
    const usable = (s: string): boolean => s.length > 0 && [...s].every((ch) => ok(ch.codePointAt(0)!))
    return font.stringsForGlyph(gid).find(usable) ?? null
  } catch {
    return null
  }
}

/**
 * Whether the widths a font dictionary gives (thousandths of the font size) agree with the program's own advance
 * widths for the same glyphs, within `tol` units: PDF/A requires them to match, and allows one unit.
 */
export function widthsAgree(font: Font, glyphs: { gid: number; width: number }[], tol = 1): boolean {
  const scale = 1000 / font.unitsPerEm
  return glyphs.every((g) => {
    try {
      const glyph = font.getGlyph(g.gid)
      return !!glyph && Math.abs(glyph.advanceWidth * scale - g.width) <= tol
    } catch {
      return false
    }
  })
}
