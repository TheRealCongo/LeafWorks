// Where the red blocks of a converted PDF are in the new draft, as quote anchors for review comments. Convert lists
// the plain text of each red block (cst.ts splitByColour); once the draft is parsed into a document, this finds the
// block each one became.

import type { PressDoc } from '../tg/model'
import { makeQuote } from '../review/quote'
import { ownText } from '../review/suggestions'
import type { QuoteAnchor } from '../review/sidecar'

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase()

/** How much of a red block's start is compared with the blocks of the document. */
const START = 60

/** How much of a red block's text its comment quotes. */
const QUOTED = 160

/**
 * One anchor for each red block that is found, in the order given. The blocks are looked for in document order, so
 * two red blocks that start with the same words get two different blocks. A red block that is not found is left
 * out.
 */
export function redAnchors(doc: PressDoc, reds: readonly string[]): QuoteAnchor[] {
  const texts = doc.blocks.map((b) => flat(ownText(b)))
  const out: QuoteAnchor[] = []
  let from = 0
  for (const red of reds) {
    const want = flat(red).slice(0, START)
    if (!want) continue
    for (let i = from; i < doc.blocks.length; i++) {
      if (!texts[i].startsWith(want)) continue
      out.push(makeQuote(doc, doc.blocks[i].id, 0, Math.min(QUOTED, ownText(doc.blocks[i]).length)))
      from = i + 1
      break
    }
  }
  return out
}
