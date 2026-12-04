/**
 * A Word document's comments in the editor: the words each comment is about, found between its range marks (the kept
 * w:commentRangeStart and w:commentRangeEnd, whose ids docx.ts puts on them as "s:<id>" and "e:<id>"), drawn as a
 * highlight. The comment picked in the Comments list is drawn stronger.
 */
import { Extension } from '@tiptap/core'
import type { Node as PmNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { WordComment } from './docx'

/** Where each comment's words are in the document: from after its start mark to before its end mark. */
export function commentRanges(doc: PmNode): Map<string, { from: number; to: number }> {
  const starts = new Map<string, number>()
  const out = new Map<string, { from: number; to: number }>()
  doc.descendants((n, pos) => {
    if (n.type.name !== 'wRawInline') return true
    const note = String(n.attrs.note ?? '')
    if (note.startsWith('s:')) starts.set(note.slice(2), pos + n.nodeSize)
    else if (note.startsWith('e:')) {
      const id = note.slice(2)
      const from = starts.get(id)
      if (from !== undefined && pos >= from) out.set(id, { from, to: pos })
    }
    return false
  })
  return out
}

/** The words a comment is about, as plain text (empty when its marks are gone). */
export function commentQuote(doc: PmNode, id: string): string {
  const r = commentRanges(doc).get(id)
  return r ? doc.textBetween(r.from, r.to, ' ', ' ').replace(/\s+/g, ' ').trim() : ''
}

export interface CommentThread {
  first: WordComment
  replies: WordComment[]
}

/** Comments grouped into threads: each first comment with the replies to it (and to its replies), in file order. */
export function commentThreads(all: WordComment[]): CommentThread[] {
  const byId = new Map(all.map((c) => [c.id, c]))
  const rootOf = (c: WordComment): WordComment => {
    let at = c
    for (let n = 0; at.parent && byId.has(at.parent) && n < 50; n++) at = byId.get(at.parent)!
    return at
  }
  const threads = new Map<string, CommentThread>()
  for (const c of all) {
    const root = rootOf(c)
    if (!threads.has(root.id)) threads.set(root.id, { first: root, replies: [] })
    if (root !== c) threads.get(root.id)!.replies.push(c)
  }
  return [...threads.values()]
}

const key = new PluginKey<{ picked: string | null; set: DecorationSet }>('wordComments')

function decorate(state: EditorState | { doc: PmNode }, picked: string | null): DecorationSet {
  const decos: Decoration[] = []
  for (const [id, r] of commentRanges(state.doc)) {
    if (r.to > r.from) decos.push(Decoration.inline(r.from, r.to, { class: id === picked ? 'lw-wcomment lit' : 'lw-wcomment', 'data-comment': id }))
  }
  return DecorationSet.create(state.doc, decos)
}

export const WordCommentMarks = Extension.create({
  name: 'wordCommentMarks',
  addProseMirrorPlugins() {
    return [
      new Plugin<{ picked: string | null; set: DecorationSet }>({
        key,
        state: {
          init: (_, state) => ({ picked: null, set: decorate(state, null) }),
          apply: (tr, prev, _old, state) => {
            const picked = (tr.getMeta(key) as { picked: string | null } | undefined)?.picked
            if (picked !== undefined) return { picked, set: decorate(state, picked) }
            return tr.docChanged ? { picked: prev.picked, set: decorate(state, prev.picked) } : prev
          }
        },
        props: { decorations: (state) => key.getState(state)?.set }
      })
    ]
  }
})

/** Draws one comment's words stronger (the one picked in the list), or none. */
export function pickComment(view: { state: EditorState; dispatch: (tr: EditorState['tr']) => void }, id: string | null): void {
  view.dispatch(view.state.tr.setMeta(key, { picked: id }).setMeta('addToHistory', false))
}
