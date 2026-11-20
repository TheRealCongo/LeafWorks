// "Go to" targets for the palette: type a label such as 3-12 or Table 2-1, or a heading, and the document block it
// names is offered. Nothing here leaves the app.
import type { Block, PressDoc } from '@shared/tg/model'
import { headingTexts, quoteTexts, resolve } from '@shared/ops/anchors'
import { blockLabels } from '@shared/tg/numbering'

export interface GotoTarget {
  /** The block's id. */
  id: string
  /** What the palette shows first: "Paragraph 3-12", "Table 2-1", the heading's text. */
  label: string
  /** A few words from the block. */
  detail: string
}

const SERIES_NUMBER = /^\s*(?:[PI]|\d+|[A-Z])-\d+\s*$/i

/** The first words of a block's text. */
function summary(b: Block): string {
  const t = (quoteTexts(b)[0] ?? '').replace(/\s+/g, ' ').trim()
  return t.length > 70 ? `${t.slice(0, 70)}…` : t
}

function describe(doc: PressDoc, id: string, labels: Map<string, string>): GotoTarget {
  const b = doc.blocks.find((x) => x.id === id)!
  const l = labels.get(id) ?? ''
  const label = b.type === 'para' && l ? `Paragraph ${l}` : l || b.type
  return { id, label, detail: summary(b) }
}

/**
 * The blocks a typed label names. A bare 2-1 names paragraph 2-1, then Table 2-1 and Figure 2-1; "table 2-1" and
 * "chapter 3" name what they say. Empty when the text isn't a label of this document.
 */
export function labelTargets(doc: PressDoc, query: string): GotoTarget[] {
  const q = query.trim()
  if (!q) return []
  const tries = SERIES_NUMBER.test(q) ? [q, `Table ${q}`, `Figure ${q}`] : [q]
  const labels = blockLabels(doc)
  const out: GotoTarget[] = []
  for (const t of tries) {
    const r = resolve(doc, { label: t })
    if ('error' in r || out.some((o) => o.id === r.id)) continue
    out.push(describe(doc, r.id, labels))
  }
  return out
}

/** Headings (bands, subheads, parts, front parts) whose text has every word of the query, in document order. */
export function headingTargets(doc: PressDoc, query: string, limit = 8, skip: ReadonlySet<string> = new Set()): GotoTarget[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length || query.trim().length < 2) return []
  const labels = blockLabels(doc)
  const out: GotoTarget[] = []
  for (const b of doc.blocks) {
    if (skip.has(b.id)) continue
    const texts = headingTexts(b)
    if (!texts.length) continue
    const hit = texts.find((t) => words.every((w) => t.toLowerCase().includes(w)))
    if (hit === undefined) continue
    const l = labels.get(b.id)
    out.push({ id: b.id, label: texts[texts.length - 1], detail: l && l !== texts[texts.length - 1] ? l : '' })
    if (out.length === limit) break
  }
  return out
}

/** Everything the palette can go to for `query`: the labels it names, then the headings that match. */
export function gotoTargets(doc: PressDoc, query: string): { labels: GotoTarget[]; headings: GotoTarget[] } {
  const labels = labelTargets(doc, query)
  return { labels, headings: headingTargets(doc, query, 8, new Set(labels.map((l) => l.id))) }
}
