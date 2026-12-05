/**
 * Tracked changes in a Word document: Accept and Reject, for the change at the cursor (or every change in the
 * selection), or for all of them. Accepting keeps inserted words and removes deleted ones; rejecting does the opposite.
 * A move counts as a deletion where the words came from and an insertion where they went. Words one author deleted out
 * of another's insertion go when either is decided that way (the deletion accepted, the insertion rejected). A whole
 * paragraph that was inserted, deleted or moved goes or stays with its words; the move's range marks go once the move
 * is decided. A paragraph mark that goes from a paragraph with words left (Enter rejected, a deleted mark accepted)
 * joins it with the next paragraph.
 * Tracked formatting changes are left in the file as they are.
 */
import type { Editor } from '@tiptap/core'
import type { Mark, Node as PmNode } from '@tiptap/pm/model'
import { canJoin } from '@tiptap/pm/transform'
import { isMoveRangeMark, joinedParaProps, paraMarkChange, paraMarkKinds, withoutParaMarkChange } from './docx'

export interface ChangeRange {
  from: number
  to: number
  kind: 'wIns' | 'wDel'
  ref: string | null
  author: string
}

const isChange = (m: Mark): boolean => m.type.name === 'wIns' || m.type.name === 'wDel'
const changeMark = (n: PmNode) => n.marks.find(isChange)

/**
 * The document's tracked changes in order, each run of text with one change as one range. Words one author deleted out
 * of another's insertion are in two ranges, the insertion and the deletion.
 */
export function changeRanges(doc: PmNode): ChangeRange[] {
  const out: ChangeRange[] = []
  /** The range each kind of change is growing, while the runs that carry it follow one another. */
  const open: Partial<Record<string, ChangeRange>> = {}
  doc.descendants((n, pos) => {
    if (!n.isInline) return true
    for (const kind of ['wIns', 'wDel'] as const) {
      const m = n.marks.find((x) => x.type.name === kind)
      const last = open[kind]
      if (!m) open[kind] = undefined
      else if (last && last.to === pos && last.ref === m.attrs.ref) last.to = pos + n.nodeSize
      else out.push((open[kind] = { from: pos, to: pos + n.nodeSize, kind, ref: (m.attrs.ref as string | null) ?? null, author: String(m.attrs.author ?? '') }))
    }
    return false
  })
  return out.sort((a, b) => a.from - b.from)
}

/** Whether the document has a tracked change (stops at the first one). */
export function hasTrackedChanges(doc: PmNode): boolean {
  let found = false
  doc.descendants((n) => {
    if (found) return false
    if (n.type.name === 'wParagraph' && paraMarkChange(n.attrs.pPr as string | null)) found = true
    else if (n.isInline && changeMark(n)) found = true
    return !found
  })
  return found
}

/** A paragraph with nothing left in it but marks that show nothing (a move's range marks). */
const emptyish = (p: PmNode): boolean => {
  let shown = false
  p.forEach((c) => {
    if (!(c.type.name === 'wRawInline' && c.attrs.kind === 'hidden')) shown = true
  })
  return !shown
}

/**
 * Accepts or rejects tracked changes: all of them, or those at the cursor or in the selection. Returns how many
 * changes were decided (0 when there were none there).
 */
export function decideChanges(editor: Editor, accept: boolean, all: boolean): number {
  const { state } = editor
  const sel = state.selection
  const inScope = (from: number, to: number): boolean => all || (sel.empty ? from <= sel.from && sel.from <= to : to > sel.from && from < sel.to)
  const ranges = changeRanges(state.doc).filter((r) => inScope(r.from, r.to))
  const tr = state.tr
  // The words: a run goes when a change decided on it goes (an accepted deletion, a rejected insertion); otherwise the
  // decided changes come off it. From the end, so earlier positions hold.
  const decided = (m: Mark, from: number, to: number): boolean => isChange(m) && (all || ranges.some((r) => r.kind === m.type.name && r.ref === ((m.attrs.ref as string | null) ?? null) && r.from <= from && to <= r.to))
  const runs: { from: number; to: number; goes: boolean; marks: Mark[] }[] = []
  if (ranges.length) {
    state.doc.nodesBetween(ranges[0].from, Math.max(...ranges.map((r) => r.to)), (n, pos) => {
      if (!n.isInline) return true
      const marks = n.marks.filter((m) => decided(m, pos, pos + n.nodeSize))
      if (marks.length) runs.push({ from: pos, to: pos + n.nodeSize, goes: marks.some((m) => (accept ? m.type.name === 'wDel' : m.type.name === 'wIns')), marks })
      return false
    })
  }
  for (const r of runs.reverse()) {
    if (r.goes) tr.delete(r.from, r.to)
    else for (const m of r.marks) tr.removeMark(r.from, r.to, m)
  }
  // Paragraph marks: a paragraph whose mark goes and that has nothing left goes with it; one with words left joins the
  // paragraph after it, as in Word (it keeps its own properties; the next one's mark, with its change, remains).
  // Otherwise the mark's change is dropped. A selection decides the marks inside it; the cursor decides its paragraph's
  // mark only when no change in the words is there.
  let paras = 0
  const doomed: { pos: number; size: number; join: boolean }[] = []
  const lo = all ? 0 : tr.mapping.map(sel.from, -1)
  const hi = all ? tr.doc.content.size : tr.mapping.map(sel.to, 1)
  const markInScope = (end: number): boolean => all || (sel.empty ? !ranges.length : end >= lo && end < hi)
  tr.doc.nodesBetween(lo, hi, (n, pos, parent) => {
    if (n.type.name !== 'wParagraph') return true
    const pPr = n.attrs.pPr as string | null
    if (!paraMarkChange(pPr) || !markInScope(pos + n.nodeSize - 1)) return false
    paras++
    const kinds = paraMarkKinds(pPr)
    const goes = accept ? kinds.del : kinds.ins
    if (goes && emptyish(n) && parent && parent.childCount > 1) doomed.push({ pos, size: n.nodeSize, join: false })
    else {
      tr.setNodeMarkup(pos, undefined, { ...n.attrs, pPr: withoutParaMarkChange(pPr) })
      if (goes) doomed.push({ pos, size: n.nodeSize, join: true })
    }
    return false
  })
  // From the end, so earlier positions hold.
  for (const d of doomed.reverse()) {
    if (!d.join) {
      tr.delete(d.pos, d.pos + d.size)
      continue
    }
    const next = tr.doc.resolve(d.pos + d.size).nodeAfter
    if (next?.type.name !== 'wParagraph' || !canJoin(tr.doc, d.pos + d.size)) continue
    const p = tr.doc.nodeAt(d.pos)!
    tr.setNodeMarkup(d.pos, undefined, { ...p.attrs, pPr: joinedParaProps(p.attrs.pPr as string | null, next.attrs.pPr as string | null) })
    tr.join(d.pos + d.size)
  }
  // Once every change is decided, a move's range marks have nothing left to mark.
  if (all) {
    const marks: { pos: number; size: number }[] = []
    tr.doc.descendants((n, pos) => {
      if ((n.type.name === 'wRawInline' || n.type.name === 'wRawBlock') && isMoveRangeMark(n.attrs.ref as string | null)) marks.push({ pos, size: n.nodeSize })
      return !n.isInline
    })
    for (const m of marks.reverse()) {
      const $at = tr.doc.resolve(m.pos)
      if ($at.parent.childCount > 1 || $at.parent.isTextblock) tr.delete(m.pos, m.pos + m.size)
    }
  }
  if (!ranges.length && !paras) return 0
  editor.view.dispatch(tr.scrollIntoView())
  return ranges.length + paras
}
