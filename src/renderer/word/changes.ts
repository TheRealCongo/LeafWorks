/**
 * Tracked changes in a Word document: Accept and Reject, for the change at the cursor (or every change in the
 * selection), or for all of them. Accepting keeps inserted words and removes deleted ones; rejecting does the opposite.
 * A move counts as a deletion where the words came from and an insertion where they went. A whole paragraph that was
 * inserted, deleted or moved goes or stays with its words; the move's range marks go once the move is decided. A
 * paragraph mark that goes from a paragraph with words left (Enter rejected, a deleted mark accepted) joins it with the
 * next paragraph.
 * Tracked formatting changes are left in the file as they are.
 */
import type { Editor } from '@tiptap/core'
import type { Node as PmNode } from '@tiptap/pm/model'
import { canJoin } from '@tiptap/pm/transform'
import { isMoveRangeMark, paraMarkChange, withoutParaMarkChange } from './docx'

export interface ChangeRange {
  from: number
  to: number
  kind: 'wIns' | 'wDel'
  ref: string | null
  author: string
}

const changeMark = (n: PmNode) => n.marks.find((m) => m.type.name === 'wIns' || m.type.name === 'wDel')

/** The document's tracked changes in order, each run of text with one change as one range. */
export function changeRanges(doc: PmNode): ChangeRange[] {
  const out: ChangeRange[] = []
  doc.descendants((n, pos) => {
    if (!n.isInline) return true
    const m = changeMark(n)
    if (!m) return false
    const last = out[out.length - 1]
    if (last && last.to === pos && last.kind === m.type.name && last.ref === m.attrs.ref) last.to = pos + n.nodeSize
    else out.push({ from: pos, to: pos + n.nodeSize, kind: m.type.name as 'wIns' | 'wDel', ref: (m.attrs.ref as string | null) ?? null, author: String(m.attrs.author ?? '') })
    return false
  })
  return out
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
  // The words, from the end so earlier positions hold.
  for (const r of [...ranges].reverse()) {
    const goes = accept ? r.kind === 'wDel' : r.kind === 'wIns'
    if (goes) tr.delete(r.from, r.to)
    else tr.removeMark(r.from, r.to, state.schema.marks[r.kind])
  }
  // Paragraph marks: a paragraph whose mark goes and that has nothing left goes with it; one with words left joins the
  // paragraph after it, as in Word (it keeps its own properties). Otherwise the mark's change is dropped.
  let paras = 0
  const doomed: { pos: number; size: number; join: boolean }[] = []
  const lo = all ? 0 : tr.mapping.map(sel.from, -1)
  const hi = all ? tr.doc.content.size : tr.mapping.map(sel.to, 1)
  tr.doc.nodesBetween(lo, hi, (n, pos, parent) => {
    if (n.type.name !== 'wParagraph') return true
    const kind = paraMarkChange(n.attrs.pPr as string | null)
    if (!kind) return false
    paras++
    const goes = accept ? kind === 'wDel' : kind === 'wIns'
    if (goes && emptyish(n) && parent && parent.childCount > 1) doomed.push({ pos, size: n.nodeSize, join: false })
    else {
      tr.setNodeMarkup(pos, undefined, { ...n.attrs, pPr: withoutParaMarkChange(n.attrs.pPr as string | null) })
      if (goes) doomed.push({ pos, size: n.nodeSize, join: true })
    }
    return false
  })
  // From the end, so earlier positions hold.
  for (const d of doomed.reverse()) {
    if (!d.join) tr.delete(d.pos, d.pos + d.size)
    else if (tr.doc.resolve(d.pos + d.size).nodeAfter?.type.name === 'wParagraph' && canJoin(tr.doc, d.pos + d.size)) tr.join(d.pos + d.size)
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
