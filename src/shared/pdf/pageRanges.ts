// Page ranges: "1-3,7" -> [1, 2, 3, 7].

import { PdfError } from './errors'
import type { PageSpec } from './types'

const pagesWord = (n: number): string => `${n} page${n === 1 ? '' : 's'}`

/** The error for a page number outside the document. */
export function noSuchPage(n: number, pageCount: number): PdfError {
  return new PdfError('pages', `Page ${n} doesn't exist; the PDF has ${pagesWord(pageCount)}.`)
}

/**
 * Turns "1-3,7" into page numbers (from 1) in the order written. "7-" runs to the last page and "all" is every
 * page. Repeats are kept, so "2,1,2" is three pages. Bad input throws a PdfError that says what to write instead.
 */
export function parsePageRanges(spec: string, pageCount: number): number[] {
  const text = spec.trim().toLowerCase()
  if (!text) throw new PdfError('pages', 'No pages given; write pages like 1-3,7.')
  if (text === 'all') return Array.from({ length: pageCount }, (_, i) => i + 1)
  const out: number[] = []
  for (const raw of text.split(',')) {
    const token = raw.replace(/\s+/g, '')
    if (!token) throw new PdfError('pages', `"${spec.trim()}" has an empty entry; write pages like 1-3,7.`)
    const m = /^(\d+)(?:(-)(\d*))?$/.exec(token)
    if (!m) throw new PdfError('pages', `"${raw.trim()}" is not a page or range; write pages like 1-3,7.`)
    const from = Number(m[1])
    const to = m[2] ? (m[3] ? Number(m[3]) : pageCount) : from
    if (from < 1) throw new PdfError('pages', `Page numbers start at 1; "${m[1]}" is not a page.`)
    if (from > pageCount) throw noSuchPage(from, pageCount)
    if (to > pageCount) throw noSuchPage(to, pageCount)
    if (to < from) throw new PdfError('pages', `The range ${from}-${to} runs backwards; write ${to}-${from} instead.`)
    for (let p = from; p <= to; p++) out.push(p)
  }
  return out
}

/** Page numbers from a string, a number or a list, checked against the page count. */
export function resolvePages(spec: PageSpec, pageCount: number): number[] {
  if (typeof spec === 'string') return parsePageRanges(spec, pageCount)
  const list = Array.isArray(spec) ? spec : [spec]
  if (list.length === 0) throw new PdfError('pages', 'No pages given; write pages like 1-3,7.')
  for (const n of list) {
    if (!Number.isInteger(n)) throw new PdfError('pages', `"${n}" is not a page number; use whole numbers from 1.`)
    if (n < 1) throw new PdfError('pages', `Page numbers start at 1; "${n}" is not a page.`)
    if (n > pageCount) throw noSuchPage(n, pageCount)
  }
  return [...list]
}

/** The same pages without repeats, in the order first seen. */
export function unique(pages: number[]): number[] {
  return [...new Set(pages)]
}

/** [1, 2, 3, 7] -> "1-3,7". Sorted, repeats dropped. */
export function formatPageRanges(pages: number[]): string {
  const sorted = unique(pages).sort((a, b) => a - b)
  const parts: string[] = []
  for (let i = 0; i < sorted.length; ) {
    let j = i
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++
    parts.push(j > i ? `${sorted[i]}-${sorted[j]}` : String(sorted[i]))
    i = j + 1
  }
  return parts.join(',')
}

/** [3, 1, 2, 5] -> "3,1-2,5". Keeps the order and the repeats; only runs that count up by one are joined. */
export function formatPageOrder(pages: number[]): string {
  const parts: string[] = []
  for (let i = 0; i < pages.length; ) {
    let j = i
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++
    parts.push(j > i ? `${pages[i]}-${pages[j]}` : String(pages[i]))
    i = j + 1
  }
  return parts.join(',')
}
