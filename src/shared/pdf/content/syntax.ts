// The syntax of content streams: a lexer and operator parser that keep the byte offsets of every operator, so an
// edit can replace exactly the bytes of one operator and copy everything else unchanged. Also writes operators
// back as bytes (strings as hex, numbers never in exponent form) and splices edits into a stream.

/** A string operand: its bytes after escapes are undone, and whether the file wrote it in hex. */
export interface PdfStr {
  bytes: Uint8Array
  hex: boolean
}

/** One operand: a number, true/false, null, a string, a name, an array or a dictionary. */
export type Operand = number | boolean | null | PdfStr | { name: string } | Operand[] | { dict: Record<string, Operand> }

/** One operator with its operands. `s` and `e` are byte offsets in the decoded bytes: [s, e) covers operands and operator. */
export interface Op {
  op: string
  args: Operand[]
  s: number
  e: number
}

/** An inline image (BI ... ID data EI), kept whole as one op. `data` is the [start, end) of the image bytes. */
export interface InlineImage extends Op {
  op: 'BI'
  dict: Record<string, Operand>
  data: [number, number]
}

/** One edit to a run of bytes: replace [s, e) with `bytes`. */
export interface Edit {
  s: number
  e: number
  bytes: Uint8Array
}

export const isStr = (o: Operand | undefined): o is PdfStr => typeof o === 'object' && o !== null && 'bytes' in o
export const isName = (o: Operand | undefined): o is { name: string } => typeof o === 'object' && o !== null && 'name' in o
export const isDict = (o: Operand | undefined): o is { dict: Record<string, Operand> } => typeof o === 'object' && o !== null && 'dict' in o
export const isInline = (op: Op): op is InlineImage => op.op === 'BI' && 'data' in op

// ---------------------------------------------------------------- lexer

const WHITE = new Uint8Array(256)
for (const c of [0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]) WHITE[c] = 1
const DELIM = new Uint8Array(256)
for (const c of '()<>[]{}/%') DELIM[c.charCodeAt(0)] = 1
const regular = (c: number): boolean => !WHITE[c] && !DELIM[c]

const hexVal = (c: number): number =>
  c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x41 && c <= 0x46 ? c - 0x37 : c >= 0x61 && c <= 0x66 ? c - 0x57 : -1

const latin1 = (b: Uint8Array, s: number, e: number): string => {
  let out = ''
  for (let i = s; i < e; i++) out += String.fromCharCode(b[i])
  return out
}

type Tok =
  | { t: 'v'; v: Operand; s: number; e: number }
  | { t: 'kw'; v: string; s: number; e: number }
  | { t: '['; s: number; e: number }
  | { t: ']'; s: number; e: number }
  | { t: '<<'; s: number; e: number }
  | { t: '>>'; s: number; e: number }
  | { t: 'eof'; s: number; e: number }

class Lexer {
  i = 0
  constructor(readonly b: Uint8Array) {}

  skipSpace(): void {
    const b = this.b
    while (this.i < b.length) {
      const c = b[this.i]
      if (WHITE[c]) this.i++
      else if (c === 0x25) {
        while (this.i < b.length && b[this.i] !== 0x0a && b[this.i] !== 0x0d) this.i++
      } else break
    }
  }

  next(): Tok {
    this.skipSpace()
    const b = this.b
    const s = this.i
    if (s >= b.length) return { t: 'eof', s, e: s }
    const c = b[s]
    if (c === 0x28) return { t: 'v', v: this.literal(), s, e: this.i }
    if (c === 0x3c) {
      if (b[s + 1] === 0x3c) {
        this.i += 2
        return { t: '<<', s, e: this.i }
      }
      return { t: 'v', v: this.hex(), s, e: this.i }
    }
    if (c === 0x3e) {
      this.i += b[s + 1] === 0x3e ? 2 : 1
      return { t: '>>', s, e: this.i }
    }
    if (c === 0x5b) {
      this.i++
      return { t: '[', s, e: this.i }
    }
    if (c === 0x5d) {
      this.i++
      return { t: ']', s, e: this.i }
    }
    if (c === 0x2f) return { t: 'v', v: { name: this.name() }, s, e: this.i }
    if (c === 0x29 || c === 0x7b || c === 0x7d) {
      // A stray ")" or a brace: one-character keyword, reported as an operator nobody knows.
      this.i++
      return { t: 'kw', v: String.fromCharCode(c), s, e: this.i }
    }
    while (this.i < b.length && regular(b[this.i])) this.i++
    const word = latin1(b, s, this.i)
    const n = number(word)
    if (n !== undefined) return { t: 'v', v: n, s, e: this.i }
    if (word === 'true') return { t: 'v', v: true, s, e: this.i }
    if (word === 'false') return { t: 'v', v: false, s, e: this.i }
    if (word === 'null') return { t: 'v', v: null, s, e: this.i }
    return { t: 'kw', v: word, s, e: this.i }
  }

  private literal(): PdfStr {
    const b = this.b
    const out: number[] = []
    let depth = 1
    this.i++
    while (this.i < b.length) {
      let c = b[this.i++]
      if (c === 0x28) depth++
      else if (c === 0x29) {
        if (--depth === 0) break
      } else if (c === 0x5c) {
        if (this.i >= b.length) break
        c = b[this.i++]
        const esc: Record<number, number> = { 0x6e: 0x0a, 0x72: 0x0d, 0x74: 0x09, 0x62: 0x08, 0x66: 0x0c }
        if (esc[c] !== undefined) out.push(esc[c])
        else if (c >= 0x30 && c <= 0x37) {
          let v = c - 0x30
          for (let k = 0; k < 2 && b[this.i] >= 0x30 && b[this.i] <= 0x37; k++) v = v * 8 + (b[this.i++] - 0x30)
          out.push(v & 0xff)
        } else if (c === 0x0d) {
          if (b[this.i] === 0x0a) this.i++ // a backslash before a line break joins the lines
        } else if (c !== 0x0a) out.push(c)
        continue
      } else if (c === 0x0d) {
        // An unescaped line break of any kind reads as one \n.
        if (b[this.i] === 0x0a) this.i++
        out.push(0x0a)
        continue
      }
      out.push(c)
    }
    return { bytes: Uint8Array.from(out), hex: false }
  }

  private hex(): PdfStr {
    const b = this.b
    const out: number[] = []
    let hi = -1
    this.i++
    while (this.i < b.length && b[this.i] !== 0x3e) {
      const v = hexVal(b[this.i++])
      if (v < 0) continue
      if (hi < 0) hi = v
      else {
        out.push(hi * 16 + v)
        hi = -1
      }
    }
    if (hi >= 0) out.push(hi * 16) // an odd last digit counts as followed by 0
    this.i++
    return { bytes: Uint8Array.from(out), hex: true }
  }

  private name(): string {
    const b = this.b
    this.i++
    let out = ''
    while (this.i < b.length && regular(b[this.i])) {
      const c = b[this.i]
      if (c === 0x23 && hexVal(b[this.i + 1]) >= 0 && hexVal(b[this.i + 2]) >= 0) {
        out += String.fromCharCode(hexVal(b[this.i + 1]) * 16 + hexVal(b[this.i + 2]))
        this.i += 3
      } else {
        out += String.fromCharCode(c)
        this.i++
      }
    }
    return out
  }
}

/** A number token ("12", "-3.5", ".5", "4.", "+1"), or undefined when the word isn't one. */
function number(word: string): number | undefined {
  if (!/^[+-]*(\d+\.?\d*|\.\d+)$/.test(word) && !/^[+-]*\.$/.test(word)) return undefined
  // Doubled signs ("--5") occur in the wild; readers take them as one minus.
  const neg = /^[+-]*-/.test(word)
  const v = Number(word.replace(/^[+-]+/, '').replace(/\.$/, '') || '0')
  if (!Number.isFinite(v)) return 0
  return neg ? -v : v
}

/** Reads one operand that starts with `t` (an array or dictionary reads to its end). Keywords inside are dropped. */
function operand(lx: Lexer, t: Tok): Operand | undefined {
  if (t.t === 'v') return t.v
  if (t.t === '[') {
    const out: Operand[] = []
    for (;;) {
      const n = lx.next()
      if (n.t === ']' || n.t === 'eof') return out
      const v = operand(lx, n)
      if (v !== undefined) out.push(v)
    }
  }
  if (t.t === '<<') return { dict: dictBody(lx, '>>') }
  return undefined
}

/** The pairs of a dictionary up to `>>` (or, for an inline image, up to the ID keyword). */
function dictBody(lx: Lexer, end: '>>' | 'ID'): Record<string, Operand> {
  const out: Record<string, Operand> = {}
  let key: string | null = null
  for (;;) {
    const save = lx.i
    const n = lx.next()
    if (n.t === 'eof') return out
    if (end === '>>' && n.t === '>>') return out
    if (end === 'ID' && n.t === 'kw' && n.v === 'ID') {
      lx.i = save
      return out
    }
    const v = operand(lx, n)
    if (v === undefined) continue
    if (key === null) {
      if (isName(v)) key = v.name
    } else {
      out[key] = v
      key = null
    }
  }
}

// ---------------------------------------------------------------- inline images

const INLINE_KEYS: Record<string, string> = {
  BPC: 'BitsPerComponent',
  CS: 'ColorSpace',
  D: 'Decode',
  DP: 'DecodeParms',
  F: 'Filter',
  H: 'Height',
  IM: 'ImageMask',
  I: 'Interpolate',
  W: 'Width',
  L: 'Length'
}

/** An inline image dictionary entry by its full or short key. */
export function inlineEntry(dict: Record<string, Operand>, key: string): Operand | undefined {
  if (dict[key] !== undefined) return dict[key]
  const short = Object.keys(INLINE_KEYS).find((k) => INLINE_KEYS[k] === key)
  return short !== undefined ? dict[short] : undefined
}

const COMPONENTS: Record<string, number> = { G: 1, DeviceGray: 1, RGB: 3, DeviceRGB: 3, CMYK: 4, DeviceCMYK: 4, I: 1, Indexed: 1, CalGray: 1, CalRGB: 3, Lab: 3 }

/** The exact length of an unfiltered inline image's data, or undefined when it can't be worked out. */
function exactLength(dict: Record<string, Operand>): number | undefined {
  const len = inlineEntry(dict, 'Length')
  if (typeof len === 'number') return len
  const filter = inlineEntry(dict, 'Filter')
  if (filter !== undefined && !(Array.isArray(filter) && filter.length === 0)) return undefined
  const w = inlineEntry(dict, 'Width')
  const h = inlineEntry(dict, 'Height')
  if (typeof w !== 'number' || typeof h !== 'number') return undefined
  let comps: number | undefined
  let bpc = inlineEntry(dict, 'BitsPerComponent')
  if (inlineEntry(dict, 'ImageMask') === true) {
    comps = 1
    bpc = 1
  } else {
    const cs = inlineEntry(dict, 'ColorSpace')
    if (isName(cs)) comps = COMPONENTS[cs.name]
    else if (Array.isArray(cs) && isName(cs[0])) comps = COMPONENTS[cs[0].name]
  }
  if (comps === undefined || typeof bpc !== 'number') return undefined
  return Math.ceil((w * comps * bpc) / 8) * h
}

const isEndEI = (b: Uint8Array, i: number): boolean =>
  b[i] === 0x45 && b[i + 1] === 0x49 && (i + 2 >= b.length || WHITE[b[i + 2]] === 1 || DELIM[b[i + 2]] === 1)

/** True when the bytes after an EI candidate read like content-stream text, not more binary image data. */
function looksLikeOps(b: Uint8Array, from: number): boolean {
  const end = Math.min(b.length, from + 48)
  for (let i = from; i < end; i++) {
    const c = b[i]
    if (c > 0x7e || (c < 0x20 && !WHITE[c])) return false
  }
  return true
}

/** Where an inline image's data ends and where its EI starts, searching from the first data byte. */
function inlineEnd(b: Uint8Array, data: number, dict: Record<string, Operand>): { dataEnd: number; ei: number } {
  const exact = exactLength(dict)
  if (exact !== undefined && data + exact <= b.length) {
    let i = data + exact
    while (i < b.length && WHITE[b[i]]) i++
    if (isEndEI(b, i)) return { dataEnd: data + exact, ei: i }
  }
  const at = (ei: number): { dataEnd: number; ei: number } => ({ dataEnd: Math.max(data, WHITE[b[ei - 1]] ? ei - 1 : ei), ei })
  const filter = inlineEntry(dict, 'Filter')
  const last = Array.isArray(filter) ? filter[0] : filter
  const f = isName(last) ? last.name : ''
  // ASCII filters end with their own marker, after which EI must follow.
  const marker = f === 'AHx' || f === 'ASCIIHexDecode' ? [0x3e] : f === 'A85' || f === 'ASCII85Decode' ? [0x7e, 0x3e] : null
  if (marker) {
    for (let i = data; i < b.length; i++) {
      if (b[i] === marker[0] && (marker.length === 1 || b[i + 1] === marker[1])) {
        let j = i + marker.length
        while (j < b.length && WHITE[b[j]]) j++
        if (isEndEI(b, j)) return at(j)
      }
    }
  }
  // Otherwise: the first EI that has white space before it and readable operators after it.
  for (let i = data; i < b.length - 1; i++) {
    if (WHITE[b[i - 1]] && isEndEI(b, i) && looksLikeOps(b, i + 2)) return at(i)
  }
  return { dataEnd: b.length, ei: b.length }
}

// ---------------------------------------------------------------- parser

/** Every operator in `bytes`, with its operands and byte offsets. Inline images come back whole, as one BI op. */
export function parseOps(bytes: Uint8Array): Op[] {
  const lx = new Lexer(bytes)
  const ops: Op[] = []
  let args: Operand[] = []
  let start = -1
  for (;;) {
    const t = lx.next()
    if (t.t === 'eof') break
    if (t.t === 'kw') {
      if (t.v === 'BI') {
        const dict = dictBody(lx, 'ID')
        const id = lx.next() // the ID keyword
        let data = id.e
        if (data < bytes.length && WHITE[bytes[data]]) data++ // one white-space byte separates ID from the data
        const { dataEnd, ei } = inlineEnd(bytes, data, dict)
        lx.i = Math.min(bytes.length, ei + 2)
        const img: InlineImage = { op: 'BI', args: [], s: t.s, e: lx.i, dict, data: [data, dataEnd] }
        ops.push(img)
      } else ops.push({ op: t.v, args, s: start < 0 ? t.s : start, e: t.e })
      args = []
      start = -1
      continue
    }
    const v = operand(lx, t)
    if (v === undefined) continue
    if (start < 0) start = t.s
    args.push(v)
  }
  return ops
}

// ---------------------------------------------------------------- writer

/** A number as PDF writes it: never in exponent form, at most 6 decimals, no trailing zeros. */
export function num(n: number): string {
  if (!Number.isFinite(n)) return '0'
  const r = Math.round(n * 1e6) / 1e6
  if (Object.is(r, -0) || r === 0) return '0'
  if (Number.isInteger(r)) return Math.abs(r) < 1e21 ? r.toFixed(0) : BigInt(r).toString()
  return r.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')
}

const HEX = '0123456789abcdef'
const hexOf = (b: Uint8Array): string => {
  let s = ''
  for (const c of b) s += HEX[c >> 4] + HEX[c & 15]
  return s
}

function nameText(name: string): string {
  let s = '/'
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i) & 0xff
    s += c < 0x21 || c > 0x7e || c === 0x23 || DELIM[c] ? '#' + HEX[c >> 4] + HEX[c & 15] : String.fromCharCode(c)
  }
  return s
}

/** One operand as PDF text. */
export function operandText(o: Operand): string {
  if (typeof o === 'number') return num(o)
  if (typeof o === 'boolean') return o ? 'true' : 'false'
  if (o === null) return 'null'
  if (Array.isArray(o)) return '[' + o.map(operandText).join(' ') + ']'
  if (isStr(o)) return '<' + hexOf(o.bytes) + '>'
  if (isName(o)) return nameText(o.name)
  return '<<' + Object.entries(o.dict).map(([k, v]) => nameText(k) + ' ' + operandText(v)).join(' ') + '>>'
}

/** One operator and its operands as bytes, ending in a line break. Strings are written in hex. */
export function opBytes(op: string, args: Operand[]): Uint8Array {
  const text = [...args.map(operandText), op].join(' ') + '\n'
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff
  return out
}

/** `src` with each edit's [s, e) replaced by its bytes. Edits may come in any order but must not overlap. */
export function splice(src: Uint8Array, edits: Edit[]): Uint8Array {
  const sorted = [...edits].sort((a, b) => a.s - b.s || a.e - b.e)
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].s < sorted[i - 1].e) throw new Error('Two edits to the same bytes of a content stream overlap.')
  }
  let size = src.length
  for (const ed of sorted) size += ed.bytes.length - (ed.e - ed.s)
  const out = new Uint8Array(size)
  let from = 0
  let at = 0
  for (const ed of sorted) {
    out.set(src.subarray(from, ed.s), at)
    at += ed.s - from
    out.set(ed.bytes, at)
    at += ed.bytes.length
    from = ed.e
  }
  out.set(src.subarray(from), at)
  return out
}

/** Bytes from text whose characters are all below 256. */
export const bytesOf = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff)
