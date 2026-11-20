// Python 3 string semantics that build_guide.py relies on, so the TypeScript parser splits, strips and matches
// exactly as `parse()` does. Python's `str.strip()`, `str.split()` and the `re` classes `\s`, `\w` and `\d` are
// Unicode-aware and differ from JavaScript's: Python's whitespace adds U+001C-U+001F and U+0085 and lacks U+FEFF.

/** Python's whitespace (`str.isspace()`, the `re` class `\s`), as a regex character-class body. */
export const PY_WS = '\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000'
/** Python's `\w` (Unicode letters and numbers, and `_`), as a character-class body. Needs the `u` flag. */
export const PY_WORD = '\\p{L}\\p{N}_'
/** Python's `\d` (Unicode decimal digits). Needs the `u` flag. */
export const PY_DIGIT = '\\p{Nd}'

const WS_CODES = new Set<number>([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x85, 0xa0, 0x1680,
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000
])

export function isPySpace(code: number): boolean {
  return WS_CODES.has(code)
}

/** Index of the first non-whitespace character (s.length when there is none). */
export function lstripIndex(s: string): number {
  let i = 0
  while (i < s.length && WS_CODES.has(s.charCodeAt(i))) i++
  return i
}

/** Index just past the last non-whitespace character (0 when there is none). */
export function rstripIndex(s: string): number {
  let j = s.length
  while (j > 0 && WS_CODES.has(s.charCodeAt(j - 1))) j--
  return j
}

/** Python's `s.strip()`. */
export function pyStrip(s: string): string {
  const i = lstripIndex(s)
  if (i === s.length) return ''
  const j = rstripIndex(s)
  return i === 0 && j === s.length ? s : s.slice(i, j)
}

/** Python's `s.lstrip()`. */
export function pyLstrip(s: string): string {
  return s.slice(lstripIndex(s))
}

/** Python's `s.split()` (no argument): split on runs of whitespace, dropping empty pieces. */
export function pySplit(s: string): string[] {
  const out: string[] = []
  let i = 0
  while (i < s.length) {
    while (i < s.length && WS_CODES.has(s.charCodeAt(i))) i++
    if (i >= s.length) break
    let j = i
    while (j < s.length && !WS_CODES.has(s.charCodeAt(j))) j++
    out.push(s.slice(i, j))
    i = j
  }
  return out
}

const ND = /\p{Nd}/u

/** Replace every Unicode decimal digit with its ASCII digit, as Python's int() and float() read them. */
export function asciiDigits(s: string): string {
  let out = ''
  for (const ch of s) {
    const cp = ch.codePointAt(0)!
    if (cp >= 0x30 && cp <= 0x39) { out += ch; continue }
    if (cp > 0x7f && ND.test(ch)) {
      // Decimal digits are encoded in runs of ten from zero; walk back to the start of the run.
      let zero = cp
      while (ND.test(String.fromCodePoint(zero - 1))) zero--
      out += String((cp - zero) % 10)
    } else out += ch
  }
  return out
}

/** Python's int() on a string of decimal digits. */
export function pyInt(s: string): number {
  return parseInt(asciiDigits(s), 10)
}

/** Python's float() on a token made of digits and dots; NaN where Python would raise ValueError. */
export function pyFloat(s: string): number {
  const a = asciiDigits(s)
  if (!/^(\d+\.?\d*|\.\d+)$/.test(a)) return NaN
  return Number(a)
}
