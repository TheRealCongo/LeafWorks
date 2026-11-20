// Compare: a block-level diff of two documents, and a word-level diff inside the
// blocks that changed.
//
// Blocks are paired in four steps, each only for blocks the earlier steps left alone:
//   1. the same id (both documents came from one, as with the open document and an op's result);
//   2. the same content, in order (a longest common subsequence of content keys);
//   3. the same content, out of order;
//   4. the same kind of block with mostly the same words (a changed block).
// Derived numbers (labels, caption numbers) are not content, so a paragraph that is only renumbered is the same.
// Among paired blocks, the longest run that keeps its order stays in place; the others are moved.

import { suggestFromDiff, type SuggestContext } from '../agent/suggest'
import type { Block, PressDoc } from '../tg/model'
import { contentKey } from '../tg/keys'
import { blockPlainText } from './blockText'
import { lcs, longestIncreasing } from './lcs'
import type { Author, Suggestion } from './sidecar'

export interface WordDiff { kind: 'same' | 'added' | 'removed'; text: string }

export interface CompareRow {
  kind: 'same' | 'changed' | 'added' | 'removed' | 'moved'
  /** The block's id in the left document (absent for an added block). */
  left?: string
  /** The block's id in the right document (absent for a removed block). */
  right?: string
  /** For a changed block, and a moved block whose content also changed: the difference inside it. */
  words?: WordDiff[]
}

/** Two blocks with at least this share of their words in common are the same block, changed. */
const SIMILAR = 0.5

// ---------------------------------------------------------------- words

/** Words with the spaces that follow them (and any leading spaces as a token of their own). */
const tokens = (s: string): string[] => s.match(/\S+\s*|\s+/g) ?? []

/**
 * The difference between two texts word by word, from a longest common subsequence of words. A word is its
 * characters up to the next space, so "end." and "end" are different words; spaces don't count. Consecutive pieces
 * of one kind are joined, and removed text comes before added text where both stand in one place. Reading the
 * `same` and `added` pieces gives the right text; the `same` and `removed` ones give the left (spacing aside).
 */
export function wordDiff(a: string, b: string): WordDiff[] {
  const x = tokens(a)
  const y = tokens(b)
  const out: WordDiff[] = []
  const push = (kind: WordDiff['kind'], text: string): void => {
    const last = out[out.length - 1]
    if (last && last.kind === kind) last.text += text
    else out.push({ kind, text })
  }
  let i = 0
  let j = 0
  const catchUp = (ei: number, ej: number): void => {
    if (i < ei) push('removed', x.slice(i, ei).join(''))
    if (j < ej) push('added', y.slice(j, ej).join(''))
    i = ei
    j = ej
  }
  for (const [pi, pj] of lcs(x, y, (p, q) => p.trim() === q.trim())) {
    catchUp(pi, pj)
    push('same', y[pj])
    i++
    j++
  }
  catchUp(x.length, y.length)
  return out
}

// ---------------------------------------------------------------- blocks

interface Bag { words: Map<string, number>; n: number }

const makeBag = (b: Block): Bag => {
  const words = new Map<string, number>()
  let n = 0
  for (const w of blockPlainText(b).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    words.set(w, (words.get(w) ?? 0) + 1)
    n++
  }
  return { words, n }
}

/** How much of the words two blocks share, from 0 to 1 (the Dice coefficient). */
function similarity(a: Bag, b: Bag): number {
  if (!a.n || !b.n) return 0
  let shared = 0
  for (const [w, n] of a.words) shared += Math.min(n, b.words.get(w) ?? 0)
  return (2 * shared) / (a.n + b.n)
}

/**
 * The rows of a side-by-side view of two documents. Rows follow the right document's order; a removed block stands
 * where it was, just before the next block that kept its place. A moved block is one row at its new place with
 * both ids, so the two ends are linked.
 */
export function compareDocs(left: PressDoc, right: PressDoc): CompareRow[] {
  const L = left.blocks
  const R = right.blocks
  const ofL = new Array<number>(L.length).fill(-1) // the right index paired with each left block
  const ofR = new Array<number>(R.length).fill(-1)
  const link = (l: number, r: number): void => {
    ofL[l] = r
    ofR[r] = l
  }
  const unpaired = (of: number[]): number[] => of.flatMap((p, i) => (p < 0 ? [i] : []))

  // 1. the same id
  const rById = new Map(R.map((b, i) => [b.id, i]))
  L.forEach((b, l) => {
    const r = rById.get(b.id)
    if (r !== undefined && ofR[r] < 0) link(l, r)
  })

  // 2. the same content, in order; 3. the same content, out of order
  const lk = L.map(contentKey)
  const rk = R.map(contentKey)
  const lu = unpaired(ofL)
  const ru = unpaired(ofR)
  for (const [a, b] of lcs(lu.map((i) => lk[i]), ru.map((i) => rk[i]))) link(lu[a], ru[b])
  const pool = new Map<string, number[]>()
  for (const l of unpaired(ofL)) pool.set(lk[l], [...(pool.get(lk[l]) ?? []), l])
  for (const r of unpaired(ofR)) {
    const l = pool.get(rk[r])?.shift()
    if (l !== undefined) link(l, r)
  }

  // 4. the same kind of block, mostly the same words
  const lLeft = unpaired(ofL)
  const rLeft = unpaired(ofR)
  const lbag = new Map(lLeft.map((i) => [i, makeBag(L[i])]))
  const rbag = new Map(rLeft.map((i) => [i, makeBag(R[i])]))
  const candidates: { l: number; r: number; score: number }[] = []
  for (const r of rLeft) {
    for (const l of lLeft) {
      if (L[l].type !== R[r].type) continue
      const score = similarity(lbag.get(l)!, rbag.get(r)!)
      if (score >= SIMILAR) candidates.push({ l, r, score })
    }
  }
  candidates.sort((p, q) => q.score - p.score || Math.abs(p.l - p.r) - Math.abs(q.l - q.r) || p.l - q.l)
  for (const c of candidates) if (ofL[c.l] < 0 && ofR[c.r] < 0) link(c.l, c.r)

  // The pairs that keep their order stay in place; the rest moved.
  const pairs = ofL.flatMap((r, l) => (r < 0 ? [] : [l]))
  const stay = new Set(longestIncreasing(pairs.map((l) => ofL[l])).map((k) => pairs[k]))

  const rows: CompareRow[] = []
  let next = 0
  const removedBefore = (limit: number): void => {
    for (; next < limit; next++) if (ofL[next] < 0) rows.push({ kind: 'removed', left: L[next].id })
  }
  for (let r = 0; r < R.length; r++) {
    const l = ofR[r]
    if (l < 0) {
      rows.push({ kind: 'added', right: R[r].id })
      continue
    }
    const row: CompareRow = { kind: 'same', left: L[l].id, right: R[r].id }
    const edited = lk[l] !== rk[r]
    if (edited) row.words = wordDiff(blockPlainText(L[l]), blockPlainText(R[r]))
    if (stay.has(l)) {
      removedBefore(l)
      next = Math.max(next, l + 1)
      row.kind = edited ? 'changed' : 'same'
    } else row.kind = 'moved'
    rows.push(row)
  }
  removedBefore(L.length)
  return rows
}

// ---------------------------------------------------------------- turning the differences into suggestions

const AUTHOR_COLORS = ['#4ea3f2', '#e0a030', '#c678dd', '#56c8a0', '#e06c75', '#9aa5b8']

/** The author of suggestions made from a comparison: a person with the name typed in. The same name is the same author. */
export function compareAuthor(name: string): Author {
  const clean = name.trim().replace(/\s+/g, ' ')
  let h = 0
  for (const ch of clean.toLowerCase()) h = (h * 31 + ch.codePointAt(0)!) >>> 0
  return { id: `person:${clean.toLowerCase()}`, name: clean, color: AUTHOR_COLORS[h % AUTHOR_COLORS.length], kind: 'person' }
}

/**
 * Suggestions that would turn `open`, the document being reviewed, into `other`: a changed block is a change of words
 * (or a replace), a block only `other` has is an insert, a block only `open` has is a delete, and a moved block is a
 * delete at its old place and an insert at its new one. The suggestions are made by the one place that makes
 * suggestions from a difference (suggestFromDiff), after the paired blocks of `other` are given the ids of the open
 * document's blocks. Nothing in `open` changes; it changes as the suggestions are accepted.
 */
export function suggestFromCompare(open: PressDoc, other: PressDoc, ctx: SuggestContext): Suggestion[] {
  const idOf = new Map<string, string>()
  for (const r of compareDocs(open, other)) if (r.left && r.right) idOf.set(r.right, r.left)
  const taken = new Set(open.blocks.map((b) => b.id))
  let n = 0
  const fresh = (): string => {
    do n++
    while (taken.has(`cmp_${n}`))
    return `cmp_${n}`
  }
  return suggestFromDiff(open, { ...other, blocks: other.blocks.map((b) => ({ ...b, id: idOf.get(b.id) ?? fresh() })) }, ctx)
}
