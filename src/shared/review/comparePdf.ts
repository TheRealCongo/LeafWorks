// Compare PDFs: the text of each page of two PDFs, compared word by word with
// compare.ts's word diff. Only the words are compared, never the layout or the pictures. Pages are paired in order:
// pages with the same words first, then pages that are mostly the same words (a changed page); the rest are pages
// that were added on the right or removed from the left.

import { span, type TextItem } from '../pdf/text'
import type { Rect } from '../pdf/types'
import { wordDiff } from './compare'
import { lcs } from './lcs'

export interface WordBox {
  text: string
  /** Where the word sits on the page, in PDF points from the bottom-left. */
  box: Rect
}

/** The words on a page in reading order as the file gives them, each with a box (split by the characters of its run). */
export function wordBoxes(items: readonly TextItem[]): WordBox[] {
  const out: WordBox[] = []
  for (const it of items) {
    for (const m of it.str.matchAll(/\S+/g)) {
      const { x0, x1 } = span(it, m.index, m.index + m[0].length - 1)
      out.push({ text: m[0], box: { x: x0, y: it.y - it.size * 0.2, w: x1 - x0, h: it.size * 1.1 } })
    }
  }
  return out
}

/** A range of word numbers on one page: from the first word, up to but not including the last. */
export type WordRange = [from: number, to: number]

export interface PagePair {
  kind: 'same' | 'changed' | 'added' | 'removed'
  /** Page numbers from 1; null on the side that has no such page. */
  left: number | null
  right: number | null
  /** The words that differ, as ranges of word numbers on each side's page (empty for a page that is the same). */
  leftWords: WordRange[]
  rightWords: WordRange[]
}

export interface PdfChange {
  kind: 'changed' | 'added' | 'removed'
  /** The row in `pairs`. */
  pair: number
  /** From 1: the right page when there is one, else the left. */
  page: number
  /** What was there (left) and what is there now (right), shortened. For an added or removed page, the page's start. */
  removed: string
  added: string
}

export interface PdfCompare {
  pairs: PagePair[]
  changes: PdfChange[]
  /** One line that says what differs, for the top of the view. */
  summary: string
}

/** Two pages with at least this share of their words in common are the same page, changed. */
const SIMILAR = 0.5

const same = (p: string[], q: string[]): boolean => p.length === q.length && p.every((w, i) => w === q[i])

function similarity(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0
  const have = new Map<string, number>()
  for (const w of a) have.set(w, (have.get(w) ?? 0) + 1)
  let shared = 0
  for (const w of b) {
    const n = have.get(w) ?? 0
    if (n > 0) {
      shared++
      have.set(w, n - 1)
    }
  }
  return (2 * shared) / (a.length + b.length)
}

const brief = (words: string[], n = 12): string => {
  const s = words.join(' ')
  return words.length > n ? `${words.slice(0, n).join(' ')}...` : s
}

const countWords = (s: string): number => s.match(/\S+/g)?.length ?? 0

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** Pairs the pages of two lists of words: same pages, then changed pages, then added and removed ones. */
function pairPages(L: string[][], R: string[][]): [number, number][] {
  const out: [number, number][] = []
  const exact = lcs(L, R, same)
  let li = 0
  let ri = 0
  const gap = (le: number, re: number): void => {
    const a = L.slice(li, le)
    const b = R.slice(ri, re)
    const similar = lcs(a, b, (p, q) => similarity(p, q) >= SIMILAR)
    let i = 0
    let j = 0
    for (const [pi, pj] of similar) {
      for (; i < pi; i++) out.push([li + i, -1])
      for (; j < pj; j++) out.push([-1, ri + j])
      out.push([li + pi, ri + pj])
      i = pi + 1
      j = pj + 1
    }
    for (; i < a.length; i++) out.push([li + i, -1])
    for (; j < b.length; j++) out.push([-1, ri + j])
  }
  for (const [pl, pr] of exact) {
    gap(pl, pr)
    out.push([pl, pr])
    li = pl + 1
    ri = pr + 1
  }
  gap(L.length, R.length)
  return out
}

/**
 * Compares two PDFs by the words on their pages. `left` and `right` hold the words of each page in order. Pages
 * with the same words are `same`; a page whose words changed lists the words that differ on each side; a page with
 * no partner is `added` (on the right) or `removed` (from the left).
 */
export function comparePdfWords(left: string[][], right: string[][]): PdfCompare {
  const pairs: PagePair[] = []
  const changes: PdfChange[] = []
  for (const [l, r] of pairPages(left, right)) {
    if (r < 0) {
      pairs.push({ kind: 'removed', left: l + 1, right: null, leftWords: [], rightWords: [] })
      changes.push({ kind: 'removed', pair: pairs.length - 1, page: l + 1, removed: brief(left[l]), added: '' })
    } else if (l < 0) {
      pairs.push({ kind: 'added', left: null, right: r + 1, leftWords: [], rightWords: [] })
      changes.push({ kind: 'added', pair: pairs.length - 1, page: r + 1, removed: '', added: brief(right[r]) })
    } else if (same(left[l], right[r])) {
      pairs.push({ kind: 'same', left: l + 1, right: r + 1, leftWords: [], rightWords: [] })
    } else {
      const pair: PagePair = { kind: 'changed', left: l + 1, right: r + 1, leftWords: [], rightWords: [] }
      pairs.push(pair)
      let li = 0
      let ri = 0
      let open: PdfChange | null = null
      let removed: string[] = []
      let added: string[] = []
      const close = (): void => {
        if (open) {
          open.removed = brief(removed)
          open.added = brief(added)
          changes.push(open)
        }
        open = null
        removed = []
        added = []
      }
      for (const piece of wordDiff(left[l].join(' '), right[r].join(' '))) {
        const n = countWords(piece.text)
        if (piece.kind === 'same') {
          close()
          li += n
          ri += n
          continue
        }
        open ??= { kind: 'changed', pair: pairs.length - 1, page: r + 1, removed: '', added: '' }
        if (piece.kind === 'removed') {
          pair.leftWords.push([li, li + n])
          removed.push(...left[l].slice(li, li + n))
          li += n
        } else {
          pair.rightWords.push([ri, ri + n])
          added.push(...right[r].slice(ri, ri + n))
          ri += n
        }
      }
      close()
    }
  }
  return { pairs, changes, summary: summary(pairs, changes, left.length, right.length) }
}

function summary(pairs: PagePair[], changes: PdfChange[], leftPages: number, rightPages: number): string {
  const text = changes.filter((c) => c.kind === 'changed')
  const added = changes.filter((c) => c.kind === 'added').length
  const removed = changes.filter((c) => c.kind === 'removed').length
  if (!changes.length) return `No differences in the text: ${plural(leftPages, 'page')} compared.`
  const pagesChanged = new Set(text.map((c) => c.pair)).size
  const parts: string[] = []
  if (text.length) parts.push(`${plural(text.length, 'change')} in the words on ${plural(pagesChanged, 'page')}`)
  if (added) parts.push(`${plural(added, 'page')} added`)
  if (removed) parts.push(`${plural(removed, 'page')} removed`)
  const line = `${parts.join(', ')}.`
  return `${line[0].toUpperCase()}${line.slice(1)} Left has ${plural(leftPages, 'page')}, right has ${plural(rightPages, 'page')}.`
}
