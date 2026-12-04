// The single-byte font encodings (code to glyph name) and glyph names to Unicode. WinAnsi, Symbol and ZapfDingbats
// come from pdf-lib's own tables; StandardEncoding and MacRomanEncoding (which pdf-lib lacks) are written out here
// from the PDF reference.

import { StandardFontEmbedder } from 'pdf-lib'

export type EncodingTable = (string | undefined)[]

/** A table of 256 entries from runs: each run is a start code followed by the glyph names from there on. */
function table(runs: [number, string][]): EncodingTable {
  const out: EncodingTable = new Array(256).fill(undefined)
  for (const [start, names] of runs) names.split(' ').forEach((n, i) => (out[start + i] = n === '-' ? undefined : n))
  return out
}

const ASCII_MID =
  'space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash ' +
  'zero one two three four five six seven eight nine colon semicolon less equal greater question at ' +
  'A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore grave ' +
  'a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde'

const STANDARD = table([
  [32, ASCII_MID.replace('quotesingle', 'quoteright').replace(' grave ', ' quoteleft ')],
  [161, 'exclamdown cent sterling fraction yen florin section currency quotesingle quotedblleft guillemotleft guilsinglleft guilsinglright fi fl'],
  [177, 'endash dagger daggerdbl periodcentered - paragraph bullet quotesinglbase quotedblbase quotedblright guillemotright ellipsis perthousand - questiondown'],
  [193, 'grave acute circumflex tilde macron breve dotaccent dieresis - ring cedilla - hungarumlaut ogonek caron emdash'],
  [225, 'AE - ordfeminine'],
  [232, 'Lslash Oslash OE ordmasculine'],
  [241, 'ae'],
  [245, 'dotlessi'],
  [248, 'lslash oslash oe germandbls']
])

const MAC_ROMAN = table([
  [32, ASCII_MID],
  [
    128,
    'Adieresis Aring Ccedilla Eacute Ntilde Odieresis Udieresis aacute agrave acircumflex adieresis atilde aring ccedilla eacute egrave ' +
      'ecircumflex edieresis iacute igrave icircumflex idieresis ntilde oacute ograve ocircumflex odieresis otilde uacute ugrave ucircumflex udieresis ' +
      'dagger degree cent sterling section bullet paragraph germandbls registered copyright trademark acute dieresis notequal AE Oslash ' +
      'infinity plusminus lessequal greaterequal yen mu partialdiff summation product pi integral ordfeminine ordmasculine Omega ae oslash ' +
      'questiondown exclamdown logicalnot radical florin approxequal Delta guillemotleft guillemotright ellipsis space Agrave Atilde Otilde OE oe ' +
      'endash emdash quotedblleft quotedblright quoteleft quoteright divide lozenge ydieresis Ydieresis fraction currency guilsinglleft guilsinglright fi fl ' +
      'daggerdbl periodcentered quotesinglbase quotedblbase perthousand Acircumflex Ecircumflex Aacute Edieresis Egrave Iacute Icircumflex Idieresis Igrave Oacute Ocircumflex ' +
      'apple Ograve Uacute Ucircumflex Ugrave dotlessi circumflex tilde macron breve dotaccent ring cedilla hungarumlaut ogonek caron'
  ]
])

/** Glyph name to Unicode for the names the encodings use, plus common names pdf-lib's tables leave out. */
const NAMES = new Map<string, string>([
  ['fi', 'ﬁ'],
  ['fl', 'ﬂ'],
  ['ff', 'ﬀ'],
  ['ffi', 'ﬃ'],
  ['ffl', 'ﬄ'],
  ['dotlessi', 'ı'],
  ['Lslash', 'Ł'],
  ['lslash', 'ł'],
  ['ring', '˚'],
  ['ogonek', '˛'],
  ['caron', 'ˇ'],
  ['hungarumlaut', '˝'],
  ['dotaccent', '˙'],
  ['breve', '˘'],
  ['apple', ''],
  ['nbspace', ' '],
  ['nonbreakingspace', ' '],
  ['sfthyphen', '­'],
  ['softhyphen', '­'],
  ['middot', '·'],
  ['minus', '−'],
  ['quoteright', '’'],
  ['quoteleft', '‘']
])

/** pdf-lib's tables, read once: code to glyph name, and glyph name to Unicode (first and lowest code point wins). */
function fromPdfLib(font: 'Helvetica' | 'Symbol' | 'ZapfDingbats'): EncodingTable {
  const enc = StandardFontEmbedder.for(font as never).encoding
  const out: EncodingTable = new Array(256).fill(undefined)
  for (const u of [...enc.supportedCodePoints].sort((a, b) => a - b)) {
    const { code, name } = enc.encodeUnicodeCodePoint(u)
    if (out[code] === undefined) out[code] = name
    if (!NAMES.has(name)) NAMES.set(name, String.fromCodePoint(u))
  }
  return out
}

let tables: Record<string, EncodingTable> | null = null

/** The named encodings (WinAnsiEncoding, MacRomanEncoding, StandardEncoding) and the built-in Symbol and ZapfDingbats ones. */
function all(): Record<string, EncodingTable> {
  if (!tables) {
    tables = {
      WinAnsiEncoding: fromPdfLib('Helvetica'),
      Symbol: fromPdfLib('Symbol'),
      ZapfDingbats: fromPdfLib('ZapfDingbats'),
      MacRomanEncoding: MAC_ROMAN,
      StandardEncoding: STANDARD
    }
  }
  return tables
}

/** One encoding by its PDF name, or a built-in one ('Symbol', 'ZapfDingbats'); undefined for an unknown name. */
export function encodingTable(name: string): EncodingTable | undefined {
  return all()[name]
}

/** The Unicode text a glyph name stands for: a known name, uniXXXX (one or more), uXXXX to uXXXXXX, or name.suffix. */
export function glyphUnicode(name: string): string | undefined {
  all()
  const known = NAMES.get(name)
  if (known !== undefined) return known
  const base = name.split('.')[0]
  if (base !== name && base) return glyphUnicode(base)
  if (name.includes('_')) {
    const parts = name.split('_').map(glyphUnicode)
    return parts.every((p) => p !== undefined) ? parts.join('') : undefined
  }
  const uni = /^uni((?:[0-9A-F]{4})+)$/.exec(name)
  if (uni) {
    const units = uni[1].match(/.{4}/g) ?? []
    return String.fromCharCode(...units.map((h) => parseInt(h, 16)))
  }
  const u = /^u([0-9A-F]{4,6})$/.exec(name)
  if (u) {
    const cp = parseInt(u[1], 16)
    return cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : undefined
  }
  return undefined
}
