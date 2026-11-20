// Text-quote anchors (docs/spec/files.md, Finding a quote anchor after edits). A QuoteAnchor names a piece of the
// document's text by what it says and what surrounds it, so it survives edits made by other programs.
//
// Offsets are into a block's plain text (blockText.ts: no label, no caption number). The prefix and the suffix are
// taken from the document's text, so they run across block boundaries (the blocks' texts joined with a line break).
// A quote may span several whole blocks; its text is then those blocks' texts joined with a line break, which is
// how suggestions anchor a replace or a delete of a range.

import type { PressDoc } from '../tg/model'
import { blockLabels } from '../tg/numbering'
import type { QuoteAnchor } from './sidecar'
import { type DocText, docText, endPos, startPos } from './blockText'

/** Characters of context kept on each side of a quote. */
export const CONTEXT = 32

/** What a matching label adds to an occurrence's score, against one point for each matching context character. */
const LABEL_BONUS = 6

/** Where a quote is now. `to` is an offset in `endBlockId`'s text when the quote spans blocks, else in `blockId`'s. */
export interface Located { blockId: string; from: number; to: number; endBlockId?: string }

const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff
const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff

/** An anchor for the document text [g0, g1). */
function anchorAt(doc: PressDoc, d: DocText, g0: number, g1: number): QuoteAnchor {
  let prefix = d.text.slice(Math.max(0, g0 - CONTEXT), g0)
  let suffix = d.text.slice(g1, g1 + CONTEXT)
  // Keep surrogate pairs whole.
  if (prefix && isLow(prefix.charCodeAt(0))) prefix = prefix.slice(1)
  if (suffix && isHigh(suffix.charCodeAt(suffix.length - 1))) suffix = suffix.slice(0, -1)
  const a: QuoteAnchor = { quote: d.text.slice(g0, g1), prefix, suffix }
  const label = blockLabels(doc).get(doc.blocks[startPos(d, g0).index].id)
  if (label !== undefined) a.label = label
  return a
}

/**
 * The anchor for the text [from, to) of one block: the quote, up to 32 characters before and after it (across
 * block boundaries, in document order) and the block's label when it has one. Throws when the block is not in the
 * document or the range holds no text.
 */
export function makeQuote(doc: PressDoc, blockId: string, from: number, to: number): QuoteAnchor {
  const i = doc.blocks.findIndex((b) => b.id === blockId)
  if (i < 0) throw new Error(`There is no block ${blockId} in this document.`)
  const d = docText(doc)
  const len = d.texts[i].length
  const a = Math.max(0, Math.min(from, to, len))
  const b = Math.min(len, Math.max(from, to))
  if (a >= b) throw new Error('The quote is empty; select some text first.')
  return anchorAt(doc, d, d.starts[i] + a, d.starts[i] + b)
}

/**
 * The anchor for a selection that may run from one block into another: the text from offset `from` in block `startId`
 * to offset `to` in block `endId`. Throws when a block is not in the document or the selection holds no text.
 */
export function makeSpanQuote(doc: PressDoc, startId: string, from: number, endId: string, to: number): QuoteAnchor {
  const i = doc.blocks.findIndex((b) => b.id === startId)
  const j = doc.blocks.findIndex((b) => b.id === endId)
  if (i < 0 || j < 0) throw new Error(`There is no block ${i < 0 ? startId : endId} in this document.`)
  const d = docText(doc)
  const g0 = d.starts[i] + Math.max(0, Math.min(from, d.texts[i].length))
  const g1 = d.starts[j] + Math.max(0, Math.min(to, d.texts[j].length))
  if (g0 >= g1) throw new Error('The quote is empty; select some text first.')
  return anchorAt(doc, d, g0, g1)
}

/** The anchor for whole blocks from `fromId` to `toId` (the same block for one): their texts joined with a line break. */
export function makeRangeQuote(doc: PressDoc, fromId: string, toId: string): QuoteAnchor {
  const i = doc.blocks.findIndex((b) => b.id === fromId)
  const j = doc.blocks.findIndex((b) => b.id === toId)
  if (i < 0 || j < 0) throw new Error(`There is no block ${i < 0 ? fromId : toId} in this document.`)
  if (j < i) throw new Error('The range runs backwards; give the blocks in document order.')
  const d = docText(doc)
  return anchorAt(doc, d, d.starts[i], d.starts[j] + d.texts[j].length)
}

const commonSuffix = (text: string, end: number, ctx: string): number => {
  let n = 0
  while (n < ctx.length && end - n - 1 >= 0 && text[end - n - 1] === ctx[ctx.length - n - 1]) n++
  return n
}

const commonPrefix = (text: string, start: number, ctx: string): number => {
  let n = 0
  while (n < ctx.length && start + n < text.length && text[start + n] === ctx[n]) n++
  return n
}

/** The offset in the document's text of the best occurrence of the anchor, or -1. */
function bestOccurrence(doc: PressDoc, d: DocText, a: QuoteAnchor, labels: () => Map<string, string>): number {
  if (!a.quote) return -1
  const prefix = a.prefix.slice(-CONTEXT)
  const suffix = a.suffix.slice(0, CONTEXT)
  let best = -1
  let bestScore = -1
  for (let at = d.text.indexOf(a.quote); at >= 0; at = d.text.indexOf(a.quote, at + 1)) {
    let score = commonSuffix(d.text, at, prefix) + commonPrefix(d.text, at + a.quote.length, suffix)
    if (a.label !== undefined && labels().get(doc.blocks[startPos(d, at).index].id) === a.label) score += LABEL_BONUS
    if (score > bestScore) {
      best = at
      bestScore = score
    }
  }
  return best
}

function located(d: DocText, doc: PressDoc, at: number, len: number): Located {
  const s = startPos(d, at)
  const e = endPos(d, at + len)
  const blockId = doc.blocks[s.index].id
  if (e.index === s.index) return { blockId, from: s.offset, to: e.offset }
  return { blockId, from: s.offset, to: e.offset, endBlockId: doc.blocks[e.index].id }
}

/**
 * Where each anchor is in the document now, null for an anchor that can't be found (it is detached). Every
 * occurrence of the quote is scored by how many characters of the prefix (backwards) and the suffix (forwards)
 * match around it, plus a bonus for being in the block labeled `label`; the best score wins, and the first of
 * equals. Several anchors share one pass over the document.
 */
export function locateMany(doc: PressDoc, anchors: readonly QuoteAnchor[]): (Located | null)[] {
  if (!anchors.length || !doc.blocks.length) return anchors.map(() => null)
  const d = docText(doc)
  let map: Map<string, string> | null = null
  const labels = (): Map<string, string> => (map ??= blockLabels(doc))
  return anchors.map((a) => {
    const at = bestOccurrence(doc, d, a, labels)
    return at < 0 ? null : located(d, doc, at, a.quote.length)
  })
}

export function locate(doc: PressDoc, anchor: QuoteAnchor): Located | null {
  return locateMany(doc, [anchor])[0]
}

/**
 * The anchor made again from where the quote is now, so its prefix, suffix and label follow the document; null
 * when the quote can't be found.
 */
export function refreshAnchor(doc: PressDoc, anchor: QuoteAnchor): QuoteAnchor | null {
  if (!anchor.quote || !doc.blocks.length) return null
  const d = docText(doc)
  const at = bestOccurrence(doc, d, anchor, () => blockLabels(doc))
  return at < 0 ? null : anchorAt(doc, d, at, at + anchor.quote.length)
}
