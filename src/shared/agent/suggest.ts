// Suggest mode: turning what an op did into Suggestions (brief 05). Applying, deciding and placing them is the review
// side, in src/shared/review/suggestions.ts; suggestionOp hands over to it. A write tool in Suggest mode runs on a
// copy of the document; the difference by block id becomes suggestions:
//   one block with changed words        -> 'text', anchored by a quote of the old words
//   blocks that are new                 -> 'insert', anchored by the block they follow
//   blocks that are gone                -> 'delete'
//   a changed range, or a changed block -> 'replace' (that is not just a few words)
// Renumbering and rewritten references are consequences, not changes: maskedKey ignores them.

import type { Block, PressDoc } from '../tg/model'
import { maskedKey } from '../tg/keys'
import { serializeInline } from '../tg/inline'
import { blockLabels } from '../tg/numbering'
import { blocksToMarkdown } from '../tg/serialize'
import { OpError, type OpResult } from '../ops/docOps'
import { resolve, type Anchor } from '../ops/anchors'
import { CONTEXT } from '../review/quote'
import { applySuggestion, blockAnchor, locateBlock, ownText } from '../review/suggestions'
import type { Author, QuoteAnchor, Suggestion } from '../review/sidecar'

export interface SuggestContext {
  author: Author
  runId?: string
  now: string
  newId: () => string
  note?: string
}

export { blockAnchor, locateBlock, ownText }

/** The anchor that stands for the start of the document (an insert before the first block). */
const START: QuoteAnchor = { quote: '', prefix: '', suffix: '' }

// ---------------------------------------------------------------- the difference

/** Longest common subsequence of two id lists, as matched index pairs. */
function matchIds(a: string[], b: string[]): [number, number][] {
  let lo = 0
  while (lo < a.length && lo < b.length && a[lo] === b[lo]) lo++
  let hi = 0
  while (hi < a.length - lo && hi < b.length - lo && a[a.length - 1 - hi] === b[b.length - 1 - hi]) hi++
  const pairs: [number, number][] = []
  for (let k = 0; k < lo; k++) pairs.push([k, k])
  const am = a.slice(lo, a.length - hi)
  const bm = b.slice(lo, b.length - hi)
  if (am.length && bm.length) {
    const w = bm.length + 1
    const t = new Uint32Array((am.length + 1) * w)
    for (let i = am.length - 1; i >= 0; i--) {
      for (let j = bm.length - 1; j >= 0; j--) {
        t[i * w + j] = am[i] === bm[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < am.length && j < bm.length) {
      if (am[i] === bm[j]) {
        pairs.push([lo + i, lo + j])
        i++
        j++
      } else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++
      else j++
    }
  }
  for (let k = 0; k < hi; k++) pairs.push([a.length - hi + k, b.length - hi + k])
  return pairs
}

const MARKUP = /[*[\]`\\]/

const TEXT_BEARING = new Set(['para', 'note', 'bullet', 'subhead'])
type TextBlock = Extract<Block, { type: 'para' | 'note' | 'bullet' | 'subhead' }>

/** The words that changed in one block as {old, new, anchor}, or null when the change is not a few plain words. */
function textChange(doc: PressDoc, index: number, old: Block, next: Block): { quote: QuoteAnchor; markdown: string } | null {
  if (!TEXT_BEARING.has(old.type) || old.type !== next.type) return null
  const o = old as TextBlock
  const n = next as TextBlock
  if (old.type === 'para' && next.type === 'para' && old.numbered !== next.numbered) return null
  if (old.type === 'bullet' && next.type === 'bullet' && old.level !== next.level) return null
  const a = serializeInline(o.text)
  const b = serializeInline(n.text)
  let p = 0
  while (p < a.length && p < b.length && a[p] === b[p]) p++
  let s = 0
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++
  // Whole words only: grow the changed part to the next space on both sides.
  while (p > 0 && !/\s/.test(a[p - 1])) p--
  while (s > 0 && !/\s/.test(a[a.length - s])) s--
  let aEnd = a.length - s
  let bEnd = b.length - s
  if (aEnd === p) {
    // Only words were added: anchor on the word before (or after) so the quote is not empty.
    if (p > 0) {
      const prev = a.lastIndexOf(' ', p - 2)
      p = prev + 1
    } else {
      const nextSpace = a.indexOf(' ', aEnd)
      aEnd = nextSpace < 0 ? a.length : nextSpace
      bEnd += aEnd - (a.length - s)
    }
  }
  const quote = a.slice(p, aEnd)
  const replacement = b.slice(p, bEnd)
  if (!quote.trim() || MARKUP.test(quote)) return null
  const countIn = (hay: string): number => hay.split(quote).length - 1
  if (countIn(a) !== 1) return null
  const plain = ownText(old)
  if (countIn(plain) !== 1) return null
  const at = plain.indexOf(quote)
  const label = blockLabels(doc).get(old.id)
  return {
    quote: {
      quote,
      prefix: plain.slice(Math.max(0, at - CONTEXT), at),
      suffix: plain.slice(at + quote.length, at + quote.length + CONTEXT),
      ...(label ? { label } : {})
    },
    markdown: replacement
  }
}

/** Suggestions for the difference between a document and what an op made of it. */
export function suggestFromDiff(before: PressDoc, after: PressDoc, ctx: SuggestContext): Suggestion[] {
  const pairs = matchIds(before.blocks.map((b) => b.id), after.blocks.map((b) => b.id))
  const out: Suggestion[] = []
  const make = (kind: Suggestion['kind'], anchor: QuoteAnchor, markdown: string, span = 1): Suggestion => ({
    id: `s_${ctx.newId()}`,
    author: ctx.author,
    kind,
    anchor,
    markdown,
    ...(ctx.note ? { note: ctx.note } : {}),
    ...(ctx.runId ? { runId: ctx.runId } : {}),
    createdAt: ctx.now,
    status: 'open',
    ...(span > 1 ? { span } : {})
  })
  const gap = (oldFrom: number, oldTo: number, newFrom: number, newTo: number): void => {
    const gone = before.blocks.slice(oldFrom, oldTo)
    const fresh = after.blocks.slice(newFrom, newTo)
    if (!gone.length && !fresh.length) return
    if (!gone.length) {
      out.push(make('insert', oldFrom > 0 ? blockAnchor(before, oldFrom - 1) : START, blocksToMarkdown(fresh)))
    } else if (!fresh.length) {
      out.push(make('delete', blockAnchor(before, oldFrom), '', gone.length))
    } else {
      out.push(make('replace', blockAnchor(before, oldFrom), blocksToMarkdown(fresh), gone.length))
    }
  }
  let oi = 0
  let ni = 0
  for (const [i, j] of pairs) {
    gap(oi, i, ni, j)
    const o = before.blocks[i]
    const n = after.blocks[j]
    if (maskedKey(o) !== maskedKey(n)) {
      const t = textChange(before, i, o, n)
      if (t) out.push(make('text', t.quote, t.markdown))
      else out.push(make('replace', blockAnchor(before, i), blocksToMarkdown([n])))
    }
    oi = i + 1
    ni = j + 1
  }
  gap(oi, before.blocks.length, ni, after.blocks.length)
  return out
}

/** What the suggestions would put in the document, as TG Markdown: the changed blocks, with a comment for each deletion. */
export function previewOf(suggestions: Suggestion[]): string {
  return suggestions
    .map((s) => {
      if (s.kind === 'delete') return `<!-- deleted: ${s.anchor.label ?? s.anchor.quote.slice(0, 40)}${s.span ? ` and ${s.span - 1} more` : ''} -->`
      if (s.kind === 'text') return `<!-- in ${s.anchor.label ?? 'the text'}: "${s.anchor.quote}" becomes "${s.markdown}" -->`
      return s.markdown
    })
    .join('\n\n')
}

// ---------------------------------------------------------------- applying one

/**
 * The op that applies a suggestion (src/shared/review/suggestions.ts). It throws an OpError that says why when the
 * anchor can't be found any more or the Markdown breaks the document's structure.
 */
export function suggestionOp(s: Suggestion): (doc: PressDoc) => OpResult {
  return (doc) => applySuggestion(doc, s)
}

// ---------------------------------------------------------------- the suggest_edit tool

export interface EditRequest {
  at: Anchor
  kind: Suggestion['kind']
  markdown: string
  note?: string
}

/** The suggestion for an explicit suggest_edit call. It is tried on a copy first, so bad Markdown is an error now. */
export function suggestEdit(doc: PressDoc, req: EditRequest, ctx: SuggestContext): Suggestion {
  const r = resolve(doc, req.at)
  if ('error' in r) throw new OpError('anchor', r.error)
  const labels = blockLabels(doc)
  const label = labels.get(doc.blocks[r.index].id)
  const whole = blockAnchor(doc, r.index)
  let anchor = whole
  let markdown = req.markdown
  if (req.kind === 'text') {
    const text = ownText(doc.blocks[r.index])
    const quote = typeof req.at === 'object' && 'quote' in req.at ? req.at.quote : text
    const at = text.indexOf(quote)
    if (at < 0) throw new OpError('anchor', `The text "${quote.slice(0, 60)}" is not in ${label ?? 'that block'} as plain words; use replace_text or a replace suggestion.`)
    anchor = {
      quote,
      prefix: text.slice(Math.max(0, at - CONTEXT), at),
      suffix: text.slice(at + quote.length, at + quote.length + CONTEXT),
      ...(label ? { label } : {})
    }
  } else if (req.kind === 'delete') markdown = ''
  const s: Suggestion = {
    id: `s_${ctx.newId()}`,
    author: ctx.author,
    kind: req.kind,
    anchor,
    markdown,
    ...(req.note ? { note: req.note } : {}),
    ...(ctx.runId ? { runId: ctx.runId } : {}),
    createdAt: ctx.now,
    status: 'open'
  }
  suggestionOp(s)(doc)
  return s
}
