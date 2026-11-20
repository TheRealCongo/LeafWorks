/**
 * Insert symbol: a short list the writer can search, with the ones used lately first, and Alt+X, which turns the hex
 * code before the caret into its character (type 00B0, press Alt+X, get the degree sign).
 */

export interface SymbolEntry {
  char: string
  /** The name and a few words the writer might search for. */
  name: string
}

export const SYMBOLS: readonly SymbolEntry[] = [
  { char: '°', name: 'degree sign, degrees, temperature, angle' },
  { char: '±', name: 'plus or minus' },
  { char: '×', name: 'multiplication sign, times, by' },
  { char: '÷', name: 'division sign, divide' },
  { char: '−', name: 'minus sign' },
  { char: '–', name: 'en dash, range' },
  { char: '—', name: 'em dash' },
  { char: '…', name: 'ellipsis, three dots' },
  { char: '•', name: 'bullet, dot' },
  { char: '·', name: 'middle dot' },
  { char: '§', name: 'section sign' },
  { char: '¶', name: 'paragraph sign, pilcrow' },
  { char: '©', name: 'copyright' },
  { char: '®', name: 'registered trade mark' },
  { char: '™', name: 'trade mark' },
  { char: '←', name: 'left arrow' },
  { char: '→', name: 'right arrow' },
  { char: '↑', name: 'up arrow' },
  { char: '↓', name: 'down arrow' },
  { char: '↔', name: 'left and right arrow, both ways' },
  { char: '≠', name: 'not equal' },
  { char: '≈', name: 'approximately equal, about' },
  { char: '≤', name: 'less than or equal' },
  { char: '≥', name: 'greater than or equal' },
  { char: '∞', name: 'infinity' },
  { char: '½', name: 'one half, fraction' },
  { char: '¼', name: 'one quarter, fraction' },
  { char: '¾', name: 'three quarters, fraction' },
  { char: '²', name: 'superscript two, squared' },
  { char: '³', name: 'superscript three, cubed' },
  { char: 'µ', name: 'micro sign, micro' },
  { char: '€', name: 'euro, currency' },
  { char: '£', name: 'pound, currency' },
  { char: '¥', name: 'yen, currency' },
  { char: '¢', name: 'cent, currency' },
  { char: '✓', name: 'check mark, tick, done' },
  { char: '✗', name: 'cross, ballot x, no' },
  { char: '«', name: 'left double angle quotation mark' },
  { char: '»', name: 'right double angle quotation mark' },
  { char: '‘', name: 'left single quotation mark, curly quote' },
  { char: '’', name: 'right single quotation mark, apostrophe, curly quote' },
  { char: '“', name: 'left double quotation mark, curly quote' },
  { char: '”', name: 'right double quotation mark, curly quote' },
  { char: 'α', name: 'greek alpha' },
  { char: 'β', name: 'greek beta' },
  { char: 'Δ', name: 'greek capital delta, change' },
  { char: 'λ', name: 'greek lambda' },
  { char: 'μ', name: 'greek mu' },
  { char: 'π', name: 'greek pi' },
  { char: 'Σ', name: 'greek capital sigma, sum' },
  { char: 'Ω', name: 'greek capital omega, ohm' }
]

const hex = (c: string): string => (c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')

/** The code shown beside a symbol: U+00B0. */
export const codeOf = (char: string): string => `U+${hex(char)}`

/**
 * The symbols that match `query` (every word of it appears in the name, or the query is the character or its code),
 * with the recently used ones first, most recent first. Without a query: the recent ones, then the rest in order.
 */
export function searchSymbols(query: string, recent: readonly string[] = []): SymbolEntry[] {
  const q = query.trim().toLowerCase()
  const words = q.split(/\s+/).filter(Boolean)
  const code = /^(?:u\+)?([0-9a-f]{4,6})$/.exec(q)?.[1]
  const hit = (s: SymbolEntry): boolean =>
    !words.length || s.char === query.trim() || (code !== undefined && hex(s.char).toLowerCase() === code.padStart(4, '0')) || words.every((w) => s.name.includes(w))
  const rank = (s: SymbolEntry): number => {
    const at = recent.indexOf(s.char)
    return at < 0 ? recent.length : at
  }
  return SYMBOLS.filter(hit)
    .map((s, i) => ({ s, i }))
    .sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i)
    .map((x) => x.s)
}

const RECENT_KEY = 'press.recentSymbols'
const RECENT_MAX = 8

/** The recently inserted symbols, most recent first. Kept in the browser's storage, so they survive a restart. */
export function recentSymbols(storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): string[] {
  try {
    const raw = JSON.parse(storage?.getItem(RECENT_KEY) ?? '[]') as unknown
    return Array.isArray(raw) ? raw.filter((c): c is string => typeof c === 'string').slice(0, RECENT_MAX) : []
  } catch {
    return []
  }
}

export function rememberSymbol(char: string, storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = safeStorage()): void {
  try {
    storage?.setItem(RECENT_KEY, JSON.stringify([char, ...recentSymbols(storage).filter((c) => c !== char)].slice(0, RECENT_MAX)))
  } catch {
    // Storage full or blocked: the list just isn't kept.
  }
}

function safeStorage(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

/**
 * Alt+X. `before` is the text in front of the caret. Returns how many characters (the hex digits, and "U+" when it is
 * there) to replace, and the character they stand for. It takes up to six hex digits and gives up digits from the left
 * until the number is a character: not a control code, not above U+10FFFF, not half of a surrogate pair.
 */
export function hexBefore(before: string): { length: number; char: string } | null {
  const m = /(U\+)?([0-9A-F]+)$/i.exec(before)
  if (!m) return null
  const digits = m[2].slice(-6)
  for (let n = digits.length; n >= 2; n--) {
    const code = parseInt(digits.slice(-n), 16)
    if (code < 0x20 || (code >= 0x7f && code < 0xa0) || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) continue
    // "U+" goes too when every digit was used.
    return { length: n === m[2].length && m[1] ? n + 2 : n, char: String.fromCodePoint(code) }
  }
  return null
}
