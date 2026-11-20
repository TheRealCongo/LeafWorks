// Finding text to mark for redaction: terms the user types and presets (email addresses, phone numbers, long runs
// of digits). The boxes come from findQuote, so they are close to the text, not exact (see text.ts).

import { pdfInfo } from './info'
import type { OpenOptions } from './pdfjs'
import { extractItems, findQuote, type TextItem } from './text'
import type { Rect } from './types'

export type PatternId = 'email' | 'phone' | 'digits'

export const PATTERNS: Record<PatternId, { label: string; re: RegExp }> = {
  email: { label: 'Email address', re: /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi },
  phone: { label: 'Phone number', re: /(?<![\d-])(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,4}\)[ .-]?|\d{2,4}[ .-])\d{3,4}[ .-]\d{3,4}(?![\d-])/g },
  digits: { label: 'Long run of digits', re: /\d{9,}/g }
}

export interface MatchOptions extends OpenOptions {
  /** Plain text to find, each on its own. Spaces and line breaks inside a term don't matter. */
  terms: string[]
  patterns: PatternId[]
  /** Default false: "smith" also finds "Smith". */
  matchCase?: boolean
  /** Pages to look at (from 1). Default all. */
  pages?: number[]
}

export interface Match {
  page: number
  rects: Rect[]
  /** What was found, as it is written on the page. */
  text: string
}

/** The text of each page as one line, runs joined by a space when they sit on different lines. */
function pageText(items: TextItem[]): string {
  let out = ''
  let prev: TextItem | undefined
  for (const it of items) {
    if (prev && Math.abs(prev.y - it.y) > 0.4 * Math.min(prev.size, it.size)) out += ' '
    out += it.str
    prev = it
  }
  return out.replace(/\s+/g, ' ')
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Every place the terms and patterns occur. Matches on a page come in the order found. */
export function findMatches(items: TextItem[], opts: MatchOptions): Match[] {
  const out: Match[] = []
  const pages = [...new Set(items.map((i) => i.page))].sort((a, b) => a - b).filter((p) => !opts.pages || opts.pages.includes(p))
  const terms = opts.terms.map((t) => t.trim().replace(/\s+/g, ' ')).filter(Boolean)
  for (const p of pages) {
    const on = items.filter((i) => i.page === p)
    const text = pageText(on)
    // The spellings that really occur on the page: "smith" may be written Smith and SMITH.
    const wanted = new Set<string>()
    for (const t of terms) {
      const re = new RegExp(escapeRe(t).replace(/ /g, '\\s+'), opts.matchCase ? 'g' : 'gi')
      for (const m of text.matchAll(re)) wanted.add(m[0])
    }
    for (const id of opts.patterns) for (const m of text.matchAll(PATTERNS[id].re)) wanted.add(m[0])
    for (const w of wanted) for (const hit of findQuote(on, w, p, 1)) out.push({ page: p, rects: hit.rects, text: w })
  }
  return out
}

/** Reads the text of a PDF and finds the matches. `unreadable` lists the pages with no text to search. */
export async function findInPdf(bytes: Uint8Array, opts: MatchOptions): Promise<{ matches: Match[]; unreadable: number[] }> {
  const [items, info] = await Promise.all([extractItems(bytes, { password: opts.password }), pdfInfo(bytes, { password: opts.password })])
  const unreadable = info.hasTextLayer.flatMap((has, i) => (has || (opts.pages && !opts.pages.includes(i + 1)) ? [] : [i + 1]))
  return { matches: findMatches(items, opts), unreadable }
}
