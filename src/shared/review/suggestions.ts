// Suggestions in review (docs/spec/files.md, the sidecar; brief 08): where each one sits in the document now, applying
// it with the ops, deciding it (accepted or rejected, with who and when), detaching it when its words are gone and
// attaching it again. Pure; src/shared/agent/suggest.ts makes suggestions from agent writes and applies them with this.
//
// Every anchor lookup goes through `locate` in quote.ts, so the scoring lives in one place.

import type { Block, PressDoc } from '../tg/model'
import { parseInline, plainText } from '../tg/inline'
import { blockLabels } from '../tg/numbering'
import { parseBlocks } from '../tg/parse'
import { OpError, deleteBlocks, insertMarkdown, replaceBlocks, replaceText, type OpResult } from '../ops/docOps'
import type { Anchor } from '../ops/anchors'
import { CONTEXT, locate, locateMany, type Located } from './quote'
import type { Author, QuoteAnchor, Suggestion } from './sidecar'

/** The text of a block as a quote sees it: plain, without its label or number. */
export function ownText(b: Block): string {
  switch (b.type) {
    case 'para':
    case 'note':
    case 'bullet':
    case 'subhead':
      return plainText(b.text)
    case 'band':
      return plainText(b.title)
    case 'part':
      return b.title
    case 'front':
      return b.which
    case 'table':
      return b.rows[0]?.[0] ? plainText(b.rows[0][0]) : ''
    case 'figure':
      return plainText(b.caption.text)
    case 'comment':
    case 'raw':
      return b.text
    case 'pagebreak':
      return ''
  }
}

// ---------------------------------------------------------------- finding an anchor

/** The index of the block an anchor starts in now, or null. */
export function locateBlock(doc: PressDoc, a: QuoteAnchor): number | null {
  const f = locate(doc, a)
  return f ? doc.blocks.findIndex((b) => b.id === f.blockId) : null
}

const BLOCK_QUOTE = 160

/** A quote anchor for a whole block: the start of its text, and its label. */
export function blockAnchor(doc: PressDoc, index: number): QuoteAnchor {
  const b = doc.blocks[index]
  const label = blockLabels(doc).get(b.id)
  return { quote: ownText(b).slice(0, BLOCK_QUOTE), prefix: '', suffix: '', ...(label ? { label } : {}) }
}

/** A quote anchor for the words from `from` to `to` of a block's own text, with their context and the block's label. */
export function wordsAnchor(doc: PressDoc, index: number, from: number, to: number): QuoteAnchor {
  const b = doc.blocks[index]
  const text = ownText(b)
  const label = blockLabels(doc).get(b.id)
  return {
    quote: text.slice(from, to),
    prefix: text.slice(Math.max(0, from - CONTEXT), from),
    suffix: text.slice(to, to + CONTEXT),
    ...(label ? { label } : {})
  }
}

// ---------------------------------------------------------------- where a suggestion is

/** A suggestion placed in the document as it is now, for the editor's marks and for stepping through them. */
export interface Placed {
  id: string
  kind: Suggestion['kind']
  /** The blocks it takes away or changes, in order: the one block of a 'text', the span of a 'replace' or 'delete'. */
  blocks: string[]
  /** For 'text': the old words, as offsets in the block's own text. */
  from?: number
  to?: number
  /** Where what it adds goes: after this block, or at the start of the document. Not set for 'delete'. */
  after?: string | 'start'
  /** What it adds, as plain text: the new words of a 'text', one entry per new block otherwise. */
  adds: string[]
  /** The block index it starts at, for sorting (an insert sorts just after its block). */
  order: number
}

/** The new words or blocks of a suggestion as plain text. */
export function addsOf(s: Suggestion): string[] {
  if (s.kind === 'delete' || !s.markdown) return []
  if (s.kind === 'text') return [plainText(parseInline(s.markdown))]
  try {
    return parseBlocks(s.markdown).map(ownText)
  } catch {
    return [s.markdown]
  }
}

/** Where a suggestion is in the document now, or null when its words are gone (it is detached). */
export function place(doc: PressDoc, s: Suggestion): Placed | null {
  return placeAt(doc, s, locate(doc, s.anchor))
}

/** `place` for a suggestion whose anchor was already looked up (several anchors share one pass over the document). */
function placeAt(doc: PressDoc, s: Suggestion, f: Located | null): Placed | null {
  const adds = addsOf(s)
  if (s.kind === 'insert' && s.anchor.quote === '') return { id: s.id, kind: s.kind, blocks: [], after: 'start', adds, order: -0.5 }
  if (!f) return null
  const i = doc.blocks.findIndex((b) => b.id === f.blockId)
  switch (s.kind) {
    case 'text':
      // New words go inside one block; a quote that runs across blocks is not where this suggestion was made.
      if (f.endBlockId) return null
      return { id: s.id, kind: s.kind, blocks: [f.blockId], from: f.from, to: f.to, after: f.blockId, adds, order: i + f.from / 1e6 }
    case 'insert':
      return { id: s.id, kind: s.kind, blocks: [], after: f.blockId, adds, order: i + 0.5 }
    case 'replace':
    case 'delete': {
      const span = doc.blocks.slice(i, i + (s.span ?? 1)).map((b) => b.id)
      return { id: s.id, kind: s.kind, blocks: span, ...(s.kind === 'replace' ? { after: span[span.length - 1] } : {}), adds, order: i }
    }
  }
}

/** The open suggestions placed in document order, and the ids of the ones (open or detached) whose words are gone. */
export function placeAll(doc: PressDoc, list: Suggestion[]): { placed: Placed[]; missing: string[] } {
  const live = list.filter((s) => s.status === 'open' || s.status === 'detached')
  const found = locateMany(doc, live.map((s) => s.anchor))
  const placed: Placed[] = []
  const missing: string[] = []
  live.forEach((s, k) => {
    const p = placeAt(doc, s, found[k])
    if (!p) missing.push(s.id)
    else if (s.status === 'open') placed.push(p)
  })
  placed.sort((a, b) => a.order - b.order)
  return { placed, missing }
}

/** Ids of placed suggestions that change the same text, each with the ids it overlaps. */
export function overlaps(placed: Placed[]): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const add = (a: string, b: string): void => {
    out.set(a, [...(out.get(a) ?? []), b])
  }
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i]
      const b = placed[j]
      const shared = a.blocks.filter((id) => b.blocks.includes(id))
      if (!shared.length) continue
      const bothText = a.kind === 'text' && b.kind === 'text'
      if (bothText && (a.to! <= b.from! || b.to! <= a.from!)) continue
      add(a.id, b.id)
      add(b.id, a.id)
    }
  }
  return out
}

/** The next (dir 1) or previous (dir -1) suggestion after `current`, going round; the first or last without one. */
export function stepSuggestion(placed: Placed[], current: string | null, dir: 1 | -1): string | null {
  if (!placed.length) return null
  const k = current ? placed.findIndex((p) => p.id === current) : -1
  if (k < 0) return (dir === 1 ? placed[0] : placed[placed.length - 1]).id
  return placed[(k + dir + placed.length) % placed.length].id
}

// ---------------------------------------------------------------- applying

export const GONE = "That suggestion can't be applied: the text it points at has changed or is gone. Reject it, or select the text it belongs to and attach it again."

/**
 * Applies a suggestion with the ops. Throws an OpError that says why when its words can't be found any more or the
 * Markdown breaks the document's structure. The caller puts the result in the editor as one undo step.
 */
export function applySuggestion(doc: PressDoc, s: Suggestion): OpResult {
  const span = s.span ?? 1
  if (s.kind === 'insert' && s.anchor.quote === '') return insertMarkdown(doc, 'start', 'before', s.markdown)
  const i = locateBlock(doc, s.anchor)
  if (i === null) throw new OpError('anchor', GONE)
  const here: Anchor = { id: doc.blocks[i].id }
  const last: Anchor | null = span > 1 && doc.blocks[i + span - 1] ? { id: doc.blocks[i + span - 1].id } : null
  try {
    switch (s.kind) {
      case 'text':
        return replaceText(doc, s.anchor.quote, s.markdown, { within: here })
      case 'insert':
        return insertMarkdown(doc, here, 'after', s.markdown)
      case 'replace':
        return replaceBlocks(doc, here, last, s.markdown)
      case 'delete':
        return deleteBlocks(doc, here, last)
    }
  } catch (e) {
    if (e instanceof OpError && (e.code === 'not-found' || e.code === 'ambiguous')) throw new OpError('anchor', GONE)
    throw e
  }
}

/**
 * Applies several suggestions in document order as one result (one undo step). One that can't be applied any more,
 * usually because an earlier one changed its words (they overlap), is left out and listed in `failed`.
 */
export function applyAll(doc: PressDoc, list: Suggestion[]): { result: OpResult | null; accepted: string[]; failed: string[] } {
  const order = new Map(placeAll(doc, list).placed.map((p, k) => [p.id, k]))
  const todo = list.filter((s) => s.status === 'open').sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity))
  let cur = doc
  const accepted: string[] = []
  const failed: string[] = []
  const changed = new Set<string>()
  const added = new Set<string>()
  const removed = new Set<string>()
  const renumbered = new Map<string, string>()
  for (const s of todo) {
    try {
      const r = applySuggestion(cur, s)
      cur = r.doc
      r.changed.forEach((x) => changed.add(x))
      r.added.forEach((x) => added.add(x))
      r.removed.forEach((x) => removed.add(x))
      r.renumbered.forEach((v, k) => renumbered.set(k, v))
      accepted.push(s.id)
    } catch (e) {
      if (!(e instanceof OpError)) throw e
      failed.push(s.id)
    }
  }
  if (!accepted.length) return { result: null, accepted, failed }
  return { result: { doc: cur, changed: [...changed], added: [...added], removed: [...removed], renumbered }, accepted, failed }
}

// ---------------------------------------------------------------- deciding, detaching, attaching again

export interface SuggestionChange {
  id: string
  status: Suggestion['status']
  /** A new anchor, when the suggestion is attached to other words. */
  anchor?: QuoteAnchor
}

/**
 * The list after `changes`. Accepted and rejected record who decided and when; open and detached clear it, so undoing
 * an accept opens the suggestion again. An open suggestion can be decided or detached; a detached one can be rejected
 * or opened again (attached), never accepted; a decided one can only be opened again.
 */
export function changeSuggestions(list: Suggestion[], changes: SuggestionChange[], by: Author, at: string): Suggestion[] {
  const want = new Map(changes.map((c) => [c.id, c]))
  return list.map((s) => {
    const c = want.get(s.id)
    if (!c || !allowed(s.status, c.status)) return s
    const decided = c.status === 'accepted' || c.status === 'rejected' ? { by, at } : undefined
    return inOrder({ ...s, status: c.status, anchor: c.anchor ?? s.anchor, decided })
  })
}

/** A suggestion with its keys in the spec's order, so a sidecar diff shows only what changed. */
function inOrder(s: Suggestion): Suggestion {
  const a = s.anchor
  return {
    id: s.id,
    author: s.author,
    kind: s.kind,
    anchor: { quote: a.quote, prefix: a.prefix, suffix: a.suffix, ...(a.label !== undefined ? { label: a.label } : {}) },
    markdown: s.markdown,
    ...(s.note !== undefined ? { note: s.note } : {}),
    ...(s.runId !== undefined ? { runId: s.runId } : {}),
    createdAt: s.createdAt,
    status: s.status,
    ...(s.decided ? { decided: s.decided } : {}),
    ...(s.span !== undefined ? { span: s.span } : {})
  }
}

function allowed(from: Suggestion['status'], to: Suggestion['status']): boolean {
  if (from === to) return false
  if (from === 'open') return true
  if (from === 'detached') return to === 'rejected' || to === 'open'
  return to === 'open'
}

/** What the document says about the open and detached suggestions: open ones whose words are gone become detached; detached ones whose words are back open again. */
export function anchorChanges(doc: PressDoc, list: Suggestion[]): SuggestionChange[] {
  const missing = new Set(placeAll(doc, list).missing)
  const out: SuggestionChange[] = []
  for (const s of list) {
    if (s.status === 'open' && missing.has(s.id)) out.push({ id: s.id, status: 'detached' })
    else if (s.status === 'detached' && !missing.has(s.id)) out.push({ id: s.id, status: 'open' })
  }
  return out
}

/**
 * A new anchor for a suggestion, from a selection in block `index` (offsets in its own text). A 'text' suggestion takes
 * the selected words; the others take the whole block. Throws when a 'text' suggestion is given no words.
 */
export function reanchor(doc: PressDoc, s: Suggestion, index: number, from: number, to: number): QuoteAnchor {
  if (s.kind !== 'text') return blockAnchor(doc, index)
  if (to <= from || !ownText(doc.blocks[index]).slice(from, to).trim()) throw new OpError('anchor', 'Select the words this suggestion changes, then attach it.')
  return wordsAnchor(doc, index, from, to)
}

// ---------------------------------------------------------------- showing some of them

/** What the Suggestions list shows: everyone's, one author's, or one agent run's. */
export type SuggestionFilter = { by: 'all' } | { by: 'author'; id: string } | { by: 'run'; id: string }

export function matchesFilter(s: Suggestion, f: SuggestionFilter): boolean {
  if (f.by === 'author') return s.author.id === f.id
  if (f.by === 'run') return s.runId === f.id
  return true
}
