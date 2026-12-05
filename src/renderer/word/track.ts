/**
 * Track changes (recording): while it is on, what is typed or pasted carries an insertion mark with the author and
 * time, and Backspace, Delete and typing over a selection mark the words deleted instead of removing them, as Word
 * does. Removing words of your own that are still marked inserted removes them outright. The marks are the same wIns
 * and wDel the reader gives a file's own changes, so Accept and Reject (word/changes.ts) and the writer treat both
 * alike.
 *
 * The right-click menu's spelling suggestions and Cut go through `trackedReplace` and `trackedDelete`, so they are
 * recorded too.
 *
 * Not recorded (as in this first version): splitting or joining paragraphs, formatting, Ctrl+X and drag.
 */
import { Extension } from '@tiptap/core'
import type { Mark, Node as PmNode, Slice } from '@tiptap/pm/model'
import { closeHistory } from '@tiptap/pm/history'
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { keepXml } from './docx'

export interface TrackOptions {
  /** Who is editing (the profile's name). */
  author: () => string
  /** The next w:id for a change, unique in the document. */
  nextId: () => string
  /** The time in Word's form (local wall-clock time with a "Z"). */
  now: () => string
}

const key = new PluginKey<{ on: boolean }>('wordTrack')

export const isTracking = (state: EditorState): boolean => !!key.getState(state)?.on
/** Turns recording on or off (not an undo step). */
export const setTracking = (view: EditorView, on: boolean): void => view.dispatch(view.state.tr.setMeta(key, { on }).setMeta('addToHistory', false))

const xml = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string)

/** The recorded edits the plugin builds, kept on its spec for `trackedReplace` and `trackedDelete`. */
interface Recorder {
  replace(state: EditorState, from: number, to: number, text: string): Transaction
  remove(state: EditorState, from: number, to: number): Transaction
}

const recorder = (state: EditorState): Recorder | undefined => (isTracking(state) ? (key.get(state)?.spec as { recorder?: Recorder } | undefined)?.recorder : undefined)

/**
 * Replaces from..to with `text` as one undo step of its own. While Track changes is on, the old words are marked
 * deleted and the new ones inserted, as typing over a selection is.
 */
export function trackedReplace(view: EditorView, from: number, to: number, text: string): void {
  const r = recorder(view.state)
  const tr = r ? r.replace(view.state, from, to, text) : view.state.tr.insertText(text, from, to)
  view.dispatch(closeHistory(tr).scrollIntoView())
}

/** Deletes from..to as one undo step (the right-click menu's Cut). While Track changes is on, the words are marked deleted. */
export function trackedDelete(view: EditorView, from: number, to: number): void {
  if (to <= from) return
  const r = recorder(view.state)
  const tr = r ? r.remove(view.state, from, to) : view.state.tr.delete(from, to)
  view.dispatch(closeHistory(tr).scrollIntoView())
}

export const WordTrack = Extension.create<TrackOptions>({
  name: 'wordTrack',
  addOptions: () => ({ author: () => 'LeafWorks user', nextId: () => '0', now: () => '' }),
  addProseMirrorPlugins() {
    const o = this.options
    const change = (state: EditorState, kind: 'wIns' | 'wDel'): Mark => {
      const author = o.author()
      const date = o.now()
      const ref = keepXml(`<w:${kind === 'wIns' ? 'ins' : 'del'} w:id="${o.nextId()}" w:author="${xml(author)}" w:date="${date}"/>`)
      return state.schema.marks[kind].create({ ref, author, date })
    }
    const insOf = (n: PmNode | null | undefined): Mark | undefined => n?.marks.find((m) => m.type.name === 'wIns')
    const mine = (m: Mark | undefined): boolean => !!m && m.attrs.author === o.author()

    /** Marks from..to deleted; your own insertions in it are removed outright. */
    const markDeleted = (tr: Transaction, state: EditorState, from: number, to: number): void => {
      if (to <= from) return
      const del = change(state, 'wDel')
      const own: { from: number; to: number }[] = []
      tr.doc.nodesBetween(from, to, (n, pos) => {
        if (!n.isInline) return true
        const a = Math.max(from, pos)
        const b = Math.min(to, pos + n.nodeSize)
        if (mine(insOf(n))) own.push({ from: a, to: b })
        else if (!n.marks.some((m) => m.type.name === 'wDel')) tr.addMark(a, b, del)
        return false
      })
      for (const r of own.reverse()) tr.delete(r.from, r.to)
    }

    /** The insertion mark for new text at `pos`: the one your typing just made there, or a new one. */
    const insAt = (state: EditorState, doc: PmNode, pos: number): Mark => {
      const before = pos > 0 ? doc.resolve(pos).nodeBefore : null
      const m = insOf(before)
      return mine(m) ? m! : change(state, 'wIns')
    }

    /** from..to marked deleted and what `put` adds marked inserted after it, with the caret after the new words. */
    const insertTr = (state: EditorState, from: number, to: number, put: (tr: Transaction, at: number) => number): Transaction => {
      const tr = state.tr
      markDeleted(tr, state, from, to)
      // New words go after what was marked deleted, as Word puts them.
      const at = tr.mapping.map(to)
      const mark = insAt(state, tr.doc, at)
      const end = put(tr, at)
      tr.removeMark(at, end, state.schema.marks.wDel)
      tr.addMark(at, end, mark)
      tr.setSelection(TextSelection.create(tr.doc, end))
      return tr
    }

    const insert = (view: EditorView, from: number, to: number, put: (tr: Transaction, at: number) => number): boolean => {
      view.dispatch(insertTr(view.state, from, to, put).scrollIntoView())
      return true
    }

    const recorder: Recorder = {
      replace: (state, from, to, text) =>
        insertTr(state, from, to, (tr, at) => {
          tr.insertText(text, at)
          return at + text.length
        }),
      remove: (state, from, to) => {
        const tr = state.tr
        markDeleted(tr, state, from, to)
        return tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(from, -1)))
      }
    }

    return [
      new Plugin<{ on: boolean }>({
        key,
        recorder,
        state: {
          init: () => ({ on: false }),
          apply: (tr, v) => (tr.getMeta(key) as { on: boolean } | undefined) ?? v
        },
        props: {
          handleTextInput(view, from, to, text) {
            if (!isTracking(view.state)) return false
            return insert(view, from, to, (tr, at) => {
              tr.insertText(text, at)
              return at + text.length
            })
          },
          handlePaste(view, _event, slice: Slice) {
            if (!isTracking(view.state)) return false
            const { from, to } = view.state.selection
            return insert(view, from, to, (tr, at) => {
              const before = tr.doc.content.size
              tr.replace(at, at, slice)
              return at + (tr.doc.content.size - before)
            })
          },
          handleKeyDown(view, event) {
            if (!isTracking(view.state) || (event.key !== 'Backspace' && event.key !== 'Delete') || event.ctrlKey || event.metaKey || event.altKey) return false
            const { state } = view
            const sel = state.selection
            let tr = state.tr
            if (!sel.empty) {
              tr = recorder.remove(state, sel.from, sel.to)
            } else {
              const back = event.key === 'Backspace'
              const $at = sel.$from
              // At a paragraph's edge the paragraphs join as usual (not recorded in this version).
              if (back ? $at.parentOffset === 0 : $at.parentOffset === $at.parent.content.size) return false
              const from = back ? sel.from - 1 : sel.from
              markDeleted(tr, state, from, from + 1)
              const gone = tr.doc.content.size < state.doc.content.size
              tr.setSelection(TextSelection.create(tr.doc, back ? from : gone ? from : from + 1))
            }
            view.dispatch(tr.scrollIntoView())
            return true
          }
        }
      })
    ]
  }
})
