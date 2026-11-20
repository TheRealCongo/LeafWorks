// Reforger term swaps (docs/spec/kits.md, terms.json). Army doctrine says things the game does not have or says them
// another way: a radio net, a soldier. A kit lists the words to swap, and "Swap Reforger terms" offers each one found
// in a document as a suggestion with the reason in its note. Nothing changes until a suggestion is accepted.
//
// Matching is whole words, case-insensitive. The swap keeps the capitalisation of what it replaces.

import { serializeInline } from '../tg/inline'
import type { Block, PressDoc } from '../tg/model'
import { newId } from '../ids'
import { ownText, wordsAnchor } from '../review/suggestions'
import type { Author, Suggestion } from '../review/sidecar'

export interface Swap {
  from: string
  to: string
  /** Why: shown as the suggestion's comment. */
  note: string
}

export interface Terms {
  swaps: Swap[]
}

const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

/**
 * Reads what a terms.json holds. An entry without a `from` or a `to`, or a second entry for the same words, is left
 * out and named in `problems`, so one slip does not lose the rest of the list. A missing `note` is allowed.
 */
export function parseTerms(raw: unknown): { terms: Terms; problems: string[] } {
  const problems: string[] = []
  const swaps: Swap[] = []
  const list = obj(raw)?.swaps
  if (!Array.isArray(list)) return { terms: { swaps }, problems: ['The terms file has no "swaps" list, so no terms are offered.'] }
  const seen = new Set<string>()
  list.forEach((item, n) => {
    const o = obj(item)
    const from = typeof o?.from === 'string' ? o.from.replace(/\s+/g, ' ').trim() : ''
    const to = typeof o?.to === 'string' ? o.to.trim() : ''
    if (!from || !to) {
      problems.push(`Swap ${n + 1} in the terms file needs a "from" and a "to", so it was left out.`)
      return
    }
    if (seen.has(from.toLowerCase())) {
      problems.push(`"${from}" is in the terms file twice; the second one was left out.`)
      return
    }
    seen.add(from.toLowerCase())
    swaps.push({ from, to, note: typeof o?.note === 'string' ? o.note.trim() : '' })
  })
  return { terms: { swaps }, problems }
}

/** `to` written the way `found` was: ALL CAPS, Every Word Capitalised, First capital, or as it stands. */
export function matchCase(found: string, to: string): string {
  const letters = found.replace(/[^\p{L}]/gu, '')
  if (letters.length > 1 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) return to.toUpperCase()
  const words = found.split(/\s+/).filter((w) => /\p{L}/u.test(w))
  const up = (w: string): string => w.charAt(0).toUpperCase() + w.slice(1)
  const capital = (w: string): boolean => /^\p{Lu}/u.test(w)
  if (words.length > 1 && words.every(capital)) return to.split(/(\s+)/).map((w) => (/^\s+$/.test(w) ? w : up(w))).join('')
  return capital(found) ? up(to) : to
}

// ---------------------------------------------------------------- finding them

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A swap found in the text of one block. */
export interface Hit {
  /** The block's index. */
  block: number
  /** Offsets in the block's own text (ownText). */
  from: number
  to: number
  swap: Swap
  /** What the text says there. */
  found: string
  /** What it becomes. */
  replacement: string
}

const TEXT_BEARING = new Set(['para', 'note', 'bullet', 'subhead'])
type TextBlock = Extract<Block, { type: 'para' | 'note' | 'bullet' | 'subhead' }>

/** Whole-word, case-insensitive matches of every swap in the text, none overlapping another (the earlier, the longer, wins). */
function hitsIn(text: string, swaps: readonly Swap[]): { from: number; to: number; swap: Swap }[] {
  const all: { from: number; to: number; swap: Swap }[] = []
  for (const swap of swaps) {
    const body = swap.from.split(/\s+/).map(escapeRe).join('\\s+')
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`, 'giu')
    for (const m of text.matchAll(re)) all.push({ from: m.index!, to: m.index! + m[0].length, swap })
  }
  all.sort((a, b) => a.from - b.from || b.to - b.from - (a.to - a.from))
  const out: typeof all = []
  for (const h of all) if (!out.length || h.from >= out[out.length - 1].to) out.push(h)
  return out
}

/** Every swap found in the document's paragraphs, notes, bullets and subheads, in document order. */
export function findSwaps(doc: PressDoc, swaps: readonly Swap[]): Hit[] {
  const out: Hit[] = []
  doc.blocks.forEach((b, block) => {
    if (!TEXT_BEARING.has(b.type)) return
    const text = ownText(b)
    for (const h of hitsIn(text, swaps)) {
      const found = text.slice(h.from, h.to)
      out.push({ block, from: h.from, to: h.to, swap: h.swap, found, replacement: matchCase(found, h.swap.to) })
    }
  })
  return out
}

// ---------------------------------------------------------------- suggestions

export interface SwapContext {
  author: Author
  now: string
  newId?: () => string
}

const MARKUP = /[*[\]`\\]/

function count(hay: string, needle: string): number {
  let n = 0
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) n++
  return n
}

/**
 * The widest the quote of a swap may grow. A suggestion changes the one place its quote names, and accepting it
 * fails when the quote is in the block twice, so a swap that shares its words with another is quoted with the
 * words around it.
 */
const MAX_EXTRA_WORDS = 3

/** The word-boundary offsets before and after `from`..`to`: how far a quote can grow to the left and right. */
function growth(text: string, from: number, to: number, others: { from: number; to: number }[]): { left: number[]; right: number[] } {
  const left: number[] = [from]
  const right: number[] = [to]
  let a = from
  while (left.length <= MAX_EXTRA_WORDS) {
    const m = /\S+\s*$/.exec(text.slice(0, a))
    if (!m) break
    const next = m.index
    if (others.some((o) => o.to > next && o.from < a)) break
    left.push(next)
    a = next
  }
  let z = to
  while (right.length <= MAX_EXTRA_WORDS) {
    const m = /^\S*\s+\S+/.exec(text.slice(z))
    if (!m) break
    const next = z + m[0].length
    if (others.some((o) => o.from < next && o.to > z)) break
    right.push(next)
    z = next
  }
  return { left, right }
}

/**
 * One 'text' suggestion for each swap found: the old words as the quote, the new words as the change, the swap's note
 * as the comment. `skipped` counts the swaps that could not be offered, because they sit across bold or italic
 * text or repeat within a block in a way that cannot be told apart.
 */
export function swapSuggestions(doc: PressDoc, swaps: readonly Swap[], ctx: SwapContext): { suggestions: Suggestion[]; skipped: number } {
  const hits = findSwaps(doc, swaps)
  const make = ctx.newId ?? (() => newId())
  const suggestions: Suggestion[] = []
  let skipped = 0
  for (const h of hits) {
    const b = doc.blocks[h.block] as TextBlock
    const plain = ownText(b)
    const markdown = serializeInline(b.text)
    const others = hits.filter((o) => o !== h && o.block === h.block)
    const { left, right } = growth(plain, h.from, h.to, others)
    // The smallest quote that is one place in the block, both as plain text and as Markdown.
    let chosen: { from: number; to: number } | null = null
    for (let extra = 0; extra <= 2 * MAX_EXTRA_WORDS && !chosen; extra++) {
      for (let l = 0; l <= Math.min(extra, left.length - 1); l++) {
        const r = extra - l
        if (r >= right.length) continue
        const q = plain.slice(left[l], right[r])
        if (!MARKUP.test(q) && count(plain, q) === 1 && count(markdown, q) === 1) {
          chosen = { from: left[l], to: right[r] }
          break
        }
      }
    }
    if (!chosen) {
      skipped++
      continue
    }
    const s: Suggestion = {
      id: make(),
      author: ctx.author,
      kind: 'text',
      anchor: wordsAnchor(doc, h.block, chosen.from, chosen.to),
      markdown: plain.slice(chosen.from, h.from) + h.replacement + plain.slice(h.to, chosen.to),
      ...(h.swap.note ? { note: h.swap.note } : {}),
      createdAt: ctx.now,
      status: 'open'
    }
    suggestions.push(s)
  }
  return { suggestions, skipped }
}
