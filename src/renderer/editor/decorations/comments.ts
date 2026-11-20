/**
 * Comments in the editor: the highlights over the words a thread is anchored to, and the conversion between the
 * editor's positions and the places review names (a block id and an offset in the block's plain text, as
 * src/shared/review/blockText.ts defines it).
 *
 * The highlights are decorations, never part of the document, so they change neither the file nor the undo history.
 * Between two relocations the decorations follow typing through the transaction's mapping; the review store sends a
 * fresh set (setCommentMarks) after the document has settled.
 */
import { Extension, type Editor } from '@tiptap/core'
import type { Node as PmNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { makeSpanQuote } from '@shared/review/quote'
import type { Located } from '@shared/review/quote'
import type { QuoteAnchor } from '@shared/review/sidecar'
import { editorDoc } from '../docState'

export interface CommentMark {
  /** The thread's id (a draft's anchor uses `draft`). */
  id: string
  from: number
  to: number
  kind: 'open' | 'selected' | 'draft'
}

export const commentsKey = new PluginKey<DecorationSet>('tgComments')

/** Called with a thread id when its highlight is clicked. Set by the review store. */
let onPick: (threadId: string) => void = () => {}
export function setCommentPick(fn: (threadId: string) => void): void {
  onPick = fn
}

function decorations(doc: PmNode, marks: CommentMark[]): DecorationSet {
  const size = doc.content.size
  const list = marks
    .filter((m) => m.from < m.to && m.from >= 0 && m.to <= size)
    .map((m) => Decoration.inline(m.from, m.to, { class: `thread-hl ${m.kind}`, 'data-thread': m.id }))
  return DecorationSet.create(doc, list)
}

export const TgComments = Extension.create({
  name: 'tgComments',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: commentsKey,
        state: {
          init: () => DecorationSet.empty,
          apply: (tr, prev) => {
            const meta = tr.getMeta(commentsKey) as CommentMark[] | undefined
            if (meta) return decorations(tr.doc, meta)
            return tr.docChanged ? prev.map(tr.mapping, tr.doc) : prev
          }
        },
        props: {
          decorations: (state) => commentsKey.getState(state),
          handleDOMEvents: {
            click: (_view, event) => {
              const el = (event.target as HTMLElement | null)?.closest?.('[data-thread]') as HTMLElement | null
              const id = el?.dataset.thread
              if (id && id !== 'draft') onPick(id)
              return false
            }
          }
        }
      })
    ]
  }
})

/** Replaces the highlights. Not an edit: it is not saved in the undo history. */
export function setCommentMarks(editor: Editor, marks: CommentMark[]): void {
  if (!editor.view) return
  editor.view.dispatch(editor.state.tr.setMeta(commentsKey, marks).setMeta('addToHistory', false))
}

// ---------------------------------------------------------------- positions

interface Textblock {
  /** The position where its text starts. */
  pos: number
  len: number
  /** Where its text starts in the block's plain text. */
  start: number
}

/** The text blocks inside a top-level node (the node itself for a paragraph, each cell and the caption for a table). */
function textblocks(node: PmNode, nodePos: number): Textblock[] {
  const out: Textblock[] = []
  let start = 0
  const add = (n: PmNode, pos: number): void => {
    out.push({ pos, len: n.content.size, start })
    start += n.content.size + 1
  }
  if (node.isTextblock) add(node, nodePos + 1)
  else node.descendants((n, p) => {
    if (!n.isTextblock) return true
    add(n, nodePos + 1 + p + 1)
    return false
  })
  return out
}

/** The editor position for an offset in the plain text of the top-level block with this id. Null when the block is gone. */
export function blockOffsetToPos(doc: PmNode, blockId: string, offset: number): number | null {
  let found: number | null = null
  doc.forEach((node, nodePos) => {
    if (found !== null || node.attrs.id !== blockId) return
    const tbs = textblocks(node, nodePos)
    if (!tbs.length) {
      found = nodePos
      return
    }
    const tb = [...tbs].reverse().find((t) => t.start <= offset) ?? tbs[0]
    found = tb.pos + Math.max(0, Math.min(offset - tb.start, tb.len))
  })
  return found
}

/** The block and the offset in its plain text for an editor position, or null outside the blocks. */
export function posToBlockOffset(doc: PmNode, pos: number): { blockId: string; offset: number } | null {
  let out: { blockId: string; offset: number } | null = null
  doc.forEach((node, nodePos) => {
    if (out || pos < nodePos || pos > nodePos + node.nodeSize) return
    const id = node.attrs.id as string | undefined
    if (!id) return
    const tbs = textblocks(node, nodePos)
    if (!tbs.length) {
      out = { blockId: id, offset: 0 }
      return
    }
    const tb = tbs.find((t) => pos >= t.pos && pos <= t.pos + t.len) ?? (pos < tbs[0].pos ? tbs[0] : tbs[tbs.length - 1])
    out = { blockId: id, offset: tb.start + Math.max(0, Math.min(pos - tb.pos, tb.len)) }
  })
  return out
}

/** Where a located quote is in the editor, as a range. Null when its block is gone. */
export function locatedRange(doc: PmNode, l: Located): { from: number; to: number } | null {
  const from = blockOffsetToPos(doc, l.blockId, l.from)
  const to = blockOffsetToPos(doc, l.endBlockId ?? l.blockId, l.to)
  return from === null || to === null || from >= to ? null : { from, to }
}

/**
 * The quote anchor for the editor's selection, or the reason there is none. A selection that runs across blocks is
 * one quote. Words only: a selection of no text (a caret, a figure, a page break) has no anchor.
 */
export function selectionAnchor(editor: Editor): { anchor: QuoteAnchor } | { error: string } {
  const { from, to, empty } = editor.state.selection
  if (empty) return { error: 'Select the words to comment on first.' }
  const a = posToBlockOffset(editor.state.doc, from)
  const b = posToBlockOffset(editor.state.doc, to)
  if (!a || !b) return { error: 'Select the words to comment on first.' }
  try {
    return { anchor: makeSpanQuote(editorDoc(editor.state), a.blockId, a.offset, b.blockId, b.offset) }
  } catch {
    return { error: 'Select the words to comment on first.' }
  }
}
