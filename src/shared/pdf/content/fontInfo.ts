// What a font in a PDF does with the bytes of a string: how they split into character codes, how wide each code
// is, what text each code stands for (from the font's own ToUnicode map, read here with its codespace, then from
// the encoding and glyph names), and the reverse map from text back to codes. Simple fonts (Type1, TrueType) and
// Type0 fonts with Identity-H are read; Type3 fonts, vertical writing and other character maps are not.

import { PDFArray, PDFDict, PDFName, PDFNumber, PDFStream, StandardFontEmbedder } from 'pdf-lib'
import type { PDFContext, PDFObject } from 'pdf-lib'
import { encodingTable, glyphUnicode, type EncodingTable } from './encodings'
import { isUnsupported, no, readStream, type Unsupported } from './stream'
import { isName, isStr, parseOps, type PdfStr } from './syntax'

/** One character code in a string: its value and where its bytes sit in the string. */
export interface CodeAt {
  code: number
  at: number
  len: number
}

export interface FontInfo {
  kind: 'simple' | 'type0'
  /** The font's name in the page's resources (F1, say). */
  name: string
  /** The font's /BaseFont, with any subset prefix (ABCDEF+). */
  baseFont: string
  /** True when the file carries the font program. */
  embedded: boolean
  /** The FontDescriptor's /Flags (0 when there is none). */
  flags: number
  /** The codes in a string: one byte each for simple fonts, two bytes each for Identity-H. */
  split(s: PdfStr): CodeAt[]
  /** The width of a code, in thousandths of the font size. */
  width(code: number): number
  /** The text a code stands for, or undefined when the font doesn't say. */
  unicode(code: number): string | undefined
  /** The bytes that draw `text` in this font, and the characters it has no code for (left out of the bytes). */
  encode(text: string): { bytes: Uint8Array; missing: string[] }
  /** Height above and below the baseline, in thousandths of the font size (descent is negative). */
  ascent: number
  descent: number
  /** The embedded font program, for checking its licence. */
  program?: { stream: PDFStream; kind: 'FontFile' | 'FontFile2' | 'FontFile3' }
}

const N = (n: string): PDFName => PDFName.of(n)

const nameOf = (o: PDFObject | undefined): string | undefined => (o instanceof PDFName ? o.decodeText() : undefined)

const numOf = (o: PDFObject | undefined): number | undefined => (o instanceof PDFNumber ? o.asNumber() : undefined)

function dictAt(ctx: PDFContext, o: PDFObject | undefined): PDFDict | undefined {
  const v = o === undefined ? undefined : ctx.lookup(o)
  return v instanceof PDFDict ? v : undefined
}

function arrayAt(ctx: PDFContext, o: PDFObject | undefined): PDFObject[] | undefined {
  const v = o === undefined ? undefined : ctx.lookup(o)
  return v instanceof PDFArray ? v.asArray().map((x) => ctx.lookup(x) ?? x) : undefined
}

// ---------------------------------------------------------------- base-14 fonts

const STD_STYLES: Record<string, [string, string, string, string]> = {
  Helvetica: ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'],
  Times: ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'],
  Courier: ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique']
}

/** The base-14 font a /BaseFont names (Arial counts as Helvetica, Times New Roman as Times), or undefined. */
export function standardFont(baseFont: string): string | undefined {
  const plain = baseFont.replace(/^[A-Z]{6}\+/, '').replace(/\s+/g, '')
  if (plain === 'Symbol' || plain === 'ZapfDingbats') return plain
  const family = /^(Helvetica|Arial)/i.test(plain) ? 'Helvetica' : /^Times/i.test(plain) ? 'Times' : /^Courier/i.test(plain) ? 'Courier' : null
  if (!family) return undefined
  const rest = plain.replace(/^(Helvetica|Arial|TimesNewRoman|Times|CourierNew|Courier)(PSMT|MT)?/i, '')
  const bold = /bold|black|heavy/i.test(rest)
  const italic = /italic|oblique/i.test(rest)
  return STD_STYLES[family][(bold ? 1 : 0) + (italic ? 2 : 0)]
}

type Afm = { width(name: string): number | undefined; ascent: number; descent: number; builtIn?: EncodingTable }

const afms = new Map<string, Afm>()

function afm(std: string): Afm {
  let a = afms.get(std)
  if (!a) {
    const font = StandardFontEmbedder.for(std as never).font
    a = {
      width: (n) => font.getWidthOfGlyph(n) || undefined,
      ascent: (font.Ascender as number | undefined) || font.FontBBox[3],
      descent: (font.Descender as number | undefined) || font.FontBBox[1],
      builtIn: std === 'Symbol' || std === 'ZapfDingbats' ? encodingTable(std) : undefined
    }
    afms.set(std, a)
  }
  return a
}

// ---------------------------------------------------------------- ToUnicode

/** UTF-16BE bytes as text. */
function utf16(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1])
  if (b.length % 2 === 1) s += String.fromCharCode(b[b.length - 1])
  return s
}

const codeOf = (b: Uint8Array): number => b.reduce((n, c) => n * 256 + c, 0)

/**
 * A ToUnicode map: code to text. Reads codespace ranges, bfchar and both bfrange forms. In the offset form of
 * bfrange the LAST UTF-16 unit of the destination counts up, so a multi-unit destination stays whole.
 */
export function parseToUnicode(bytes: Uint8Array): Map<number, string> {
  const map = new Map<number, string>()
  for (const op of parseOps(bytes)) {
    const a = op.args
    if (op.op === 'endbfchar') {
      for (let i = 0; i + 1 < a.length; i += 2) {
        const src = a[i]
        const dst = a[i + 1]
        if (!isStr(src)) continue
        if (isStr(dst)) map.set(codeOf(src.bytes), utf16(dst.bytes))
        else if (isName(dst)) {
          const u = glyphUnicode(dst.name)
          if (u !== undefined) map.set(codeOf(src.bytes), u)
        }
      }
    } else if (op.op === 'endbfrange') {
      for (let i = 0; i + 2 < a.length; i += 3) {
        const lo = a[i]
        const hi = a[i + 1]
        const dst = a[i + 2]
        if (!isStr(lo) || !isStr(hi)) continue
        const from = codeOf(lo.bytes)
        const to = Math.min(codeOf(hi.bytes), from + 0xffff)
        if (Array.isArray(dst)) {
          dst.forEach((d, k) => {
            if (isStr(d) && from + k <= to) map.set(from + k, utf16(d.bytes))
          })
        } else if (isStr(dst) && dst.bytes.length > 0) {
          const units = utf16(dst.bytes)
          const head = units.slice(0, -1)
          const last = units.charCodeAt(units.length - 1)
          for (let c = from; c <= to; c++) map.set(c, head + String.fromCharCode((last + c - from) & 0xffff))
        }
      }
    }
    // begincodespacerange ... endcodespacerange only says which byte lengths codes may have. Code length is
    // taken from the font's /Encoding, never from here, so the ranges are read past.
  }
  return map
}

// ---------------------------------------------------------------- reading a font

function descriptorOf(ctx: PDFContext, d: PDFDict): PDFDict | undefined {
  return dictAt(ctx, d.get(N('FontDescriptor')))
}

function programOf(ctx: PDFContext, fd: PDFDict | undefined): FontInfo['program'] {
  if (!fd) return undefined
  for (const kind of ['FontFile', 'FontFile2', 'FontFile3'] as const) {
    const s = fd.get(N(kind)) && ctx.lookup(fd.get(N(kind)) as PDFObject)
    if (s instanceof PDFStream) return { stream: s, kind }
  }
  return undefined
}

function toUnicodeOf(ctx: PDFContext, d: PDFDict): Map<number, string> | undefined {
  const v = d.get(N('ToUnicode')) && ctx.lookup(d.get(N('ToUnicode')) as PDFObject)
  if (!(v instanceof PDFStream)) return undefined
  const bytes = readStream(v)
  return isUnsupported(bytes) ? undefined : parseToUnicode(bytes)
}

function metrics(fd: PDFDict | undefined, ctx: PDFContext, fallback?: Afm): { ascent: number; descent: number } {
  const asc = numOf(fd?.lookup(N('Ascent')))
  const desc = numOf(fd?.lookup(N('Descent')))
  if (asc && desc !== undefined && asc > 0) return { ascent: asc, descent: Math.min(0, desc) }
  if (fallback) return { ascent: fallback.ascent, descent: fallback.descent }
  const bbox = arrayAt(ctx, fd?.get(N('FontBBox')))?.map((o) => numOf(o) ?? 0)
  if (bbox && bbox.length === 4 && bbox[3] > bbox[1]) return { ascent: bbox[3], descent: Math.min(0, bbox[1]) }
  return { ascent: 800, descent: -200 }
}

/** Builds the text-to-codes map from a code-to-text function over the given codes; the first code wins. */
function encoder(codes: Iterable<number>, unicode: (c: number) => string | undefined, bytesPer: number): FontInfo['encode'] {
  let rev: Map<string, number> | null = null
  return (text) => {
    if (!rev) {
      rev = new Map()
      for (const c of codes) {
        const u = unicode(c)
        if (u !== undefined && u.length > 0 && !rev.has(u)) rev.set(u, c)
      }
    }
    const out: number[] = []
    const missing: string[] = []
    for (const ch of text) {
      const c = rev.get(ch)
      if (c === undefined) {
        missing.push(ch)
        continue
      }
      if (bytesPer === 2) out.push((c >> 8) & 0xff, c & 0xff)
      else out.push(c & 0xff)
    }
    return { bytes: Uint8Array.from(out), missing }
  }
}

function simpleFont(name: string, d: PDFDict, ctx: PDFContext): FontInfo | Unsupported {
  const baseFont = nameOf(d.lookup(N('BaseFont'))) ?? ''
  const fd = descriptorOf(ctx, d)
  const flags = numOf(fd?.lookup(N('Flags'))) ?? 0
  const program = programOf(ctx, fd)
  const std = program ? undefined : standardFont(baseFont)
  const stdAfm = std ? afm(std) : undefined

  // The encoding: /Encoding by name, or a dictionary with /BaseEncoding and /Differences.
  const encObj = d.get(N('Encoding')) && ctx.lookup(d.get(N('Encoding')) as PDFObject)
  let baseName = nameOf(encObj)
  let diffs: PDFObject[] | undefined
  if (encObj instanceof PDFDict) {
    baseName = nameOf(encObj.lookup(N('BaseEncoding')))
    diffs = arrayAt(ctx, encObj.get(N('Differences')))
  } else if (encObj instanceof PDFStream) return no(`The font ${baseFont || name} uses a character map LeafWorks can’t read.`)
  const symbolic = (flags & 4) !== 0 && (flags & 32) === 0
  let names: EncodingTable | undefined = baseName ? encodingTable(baseName) : undefined
  if (!names) names = stdAfm?.builtIn ?? (symbolic && program ? undefined : encodingTable('StandardEncoding'))
  const codeNames: EncodingTable = names ? [...names] : new Array(256).fill(undefined)
  if (diffs) {
    let code = 0
    for (const o of diffs) {
      if (o instanceof PDFNumber) code = o.asNumber()
      else if (o instanceof PDFName) {
        if (code >= 0 && code < 256) codeNames[code] = o.decodeText()
        code++
      }
    }
  }

  // Widths: /Widths from /FirstChar, else the base-14 metrics by glyph name, else /MissingWidth.
  const first = numOf(d.lookup(N('FirstChar'))) ?? 0
  const widths = arrayAt(ctx, d.get(N('Widths')))?.map((o) => numOf(o) ?? 0)
  const missingWidth = numOf(fd?.lookup(N('MissingWidth'))) ?? 0
  const metricsFont = stdAfm ?? (widths ? undefined : afm((flags & 2) !== 0 ? 'Times-Roman' : 'Helvetica'))
  const width = (code: number): number => {
    if (widths) {
      const w = widths[code - first]
      return w === undefined ? missingWidth : w
    }
    const glyph = codeNames[code]
    return (glyph !== undefined ? metricsFont?.width(glyph) : undefined) ?? missingWidth
  }

  const toUnicode = toUnicodeOf(ctx, d)
  const unicode = (code: number): string | undefined => {
    const t = toUnicode?.get(code)
    if (t !== undefined) return t
    const glyph = codeNames[code]
    return glyph !== undefined ? glyphUnicode(glyph) : undefined
  }
  const codes = Array.from({ length: 256 }, (_, i) => i)
  return {
    kind: 'simple',
    name,
    baseFont,
    embedded: program !== undefined,
    flags,
    split: (s) => Array.from(s.bytes, (code, at) => ({ code, at, len: 1 })),
    width,
    unicode,
    encode: encoder(codes, unicode, 1),
    ...metrics(fd, ctx, stdAfm),
    ...(program ? { program } : {})
  }
}

function type0Font(name: string, d: PDFDict, ctx: PDFContext): FontInfo | Unsupported {
  const baseFont = nameOf(d.lookup(N('BaseFont'))) ?? ''
  const label = baseFont || name
  const enc = d.get(N('Encoding')) && ctx.lookup(d.get(N('Encoding')) as PDFObject)
  const encName = nameOf(enc)
  if (encName === 'Identity-V') return no(`The font ${label} writes vertically, which LeafWorks can’t edit.`)
  if (encName !== 'Identity-H') return no(`The font ${label} uses a character map LeafWorks can’t read.`)
  const kids = arrayAt(ctx, d.get(N('DescendantFonts')))
  const cid = kids?.[0] instanceof PDFDict ? kids[0] : undefined
  if (!cid) return no(`The font ${label} is missing its glyph font.`)
  const fd = descriptorOf(ctx, cid)
  const program = programOf(ctx, fd)

  // Widths: /W holds "c [w1 w2 ...]" and "cfirst clast w" entries; /DW for the rest.
  const dw = numOf(cid.lookup(N('DW'))) ?? 1000
  const w = new Map<number, number>()
  const list = arrayAt(ctx, cid.get(N('W'))) ?? []
  for (let i = 0; i < list.length; ) {
    const a = numOf(list[i])
    const b = list[i + 1]
    if (a === undefined) break
    if (b instanceof PDFArray) {
      b.asArray().forEach((x, k) => w.set(a + k, numOf(ctx.lookup(x)) ?? dw))
      i += 2
    } else {
      const last = numOf(b)
      const width = numOf(list[i + 2])
      if (last === undefined || width === undefined) break
      for (let c = a; c <= last && c - a <= 0xffff; c++) w.set(c, width)
      i += 3
    }
  }
  const toUnicode = toUnicodeOf(ctx, d)
  const unicode = (code: number): string | undefined => toUnicode?.get(code)
  return {
    kind: 'type0',
    name,
    baseFont,
    embedded: program !== undefined,
    flags: numOf(fd?.lookup(N('Flags'))) ?? 0,
    split: (s) => {
      const out: CodeAt[] = []
      for (let i = 0; i < s.bytes.length; i += 2) {
        const len = i + 1 < s.bytes.length ? 2 : 1
        out.push({ code: len === 2 ? (s.bytes[i] << 8) | s.bytes[i + 1] : s.bytes[i], at: i, len })
      }
      return out
    },
    width: (code) => w.get(code) ?? dw,
    unicode,
    encode: encoder(toUnicode ? toUnicode.keys() : [], unicode, 2),
    ...metrics(fd, ctx),
    ...(program ? { program } : {})
  }
}

/** How a font in a page's resources turns string bytes into codes, widths and text. */
export function fontInfo(name: string, dict: PDFDict, ctx: PDFContext): FontInfo | Unsupported {
  const subtype = nameOf(dict.lookup(N('Subtype'))) ?? ''
  const label = nameOf(dict.lookup(N('BaseFont'))) || name
  if (subtype === 'Type3') return no(`The font ${label} is drawn with its own drawing commands (Type 3), which LeafWorks can’t edit.`)
  if (subtype === 'Type0') return type0Font(name, dict, ctx)
  if (subtype === 'Type1' || subtype === 'TrueType' || subtype === 'MMType1' || subtype === '') return simpleFont(name, dict, ctx)
  return no(`The font ${label} is of a kind LeafWorks can’t read (${subtype}).`)
}
