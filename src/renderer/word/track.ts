/**
 * Track changes (recording): while it is on, what is typed or pasted carries an insertion mark with the author and
 * time, and Backspace, Delete and typing over a selection mark the words deleted instead of removing them, as Word
 * does. Removing words of your own that are still marked inserted removes them outright. The marks are the same wIns
 * and wDel the reader gives a file's own changes, so Accept and Reject (word/changes.ts) and the writer treat both
 * alike.
 *
 * Paragraphs too: Enter marks the new paragraph mark inserted (on the first of the two paragraphs, as Word writes it),
 * and Backspace at a paragraph's start, Delete at its end and a deletion across paragraphs mark the marks deleted, so
 * Accept joins the paragraphs. Ctrl+Backspace and Ctrl+Delete mark a word deleted. Cut (Ctrl+X, and the right-click
 * menu's Cut through `trackedDelete`) leaves the words marked deleted, and dragging words to another place marks them
 * deleted where they were and inserted where they went (a picture dragged without selecting it first too). The menu's
 * spelling suggestions go through `trackedReplace`, Find and replace through `trackedReplaceMany`, and tabs, line and
 * page breaks, pictures and symbols the Word bar inserts through `trackedInsertNode`. Deleting words someone else
 * inserted keeps their insertion under your deletion (both are written, w:del inside w:ins). Words that carry a
 * deletion are never brought back as inserted by a paste or a drag.
 *
 * Not recorded: formatting (as in Word's "track formatting" off), tables (inserting one, rows, columns, merges) and
 * the table of contents.
 */
import { Extension } from '@tiptap/core'
import type { Mark, Node as PmNode, Slice } from '@tiptap/pm/model'
import { closeHistory } from '@tiptap/pm/history'
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { canJoin, dropPoint } from '@tiptap/pm/transform'
import type { EditorView } from '@tiptap/pm/view'
import { joinedParaProps, keepXml, paraMarkAuthor, paraMarkChange, withParaMarkChange } from './docx'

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

/** The recorded edits the plugin builds, kept on its spec for `trackedReplace`, `trackedDelete` and `trackedDrop`. */
interface Recorder {
  replace(state: EditorState, from: number, to: number, text: string): Transaction
  /** Several replacements in one transaction (Find and replace's Replace all), from the last to the first. */
  replaceMany(state: EditorState, edits: { from: number; to: number; text: string }[]): Transaction
  remove(state: EditorState, from: number, to: number): Transaction
  insertNode(state: EditorState, node: PmNode): Transaction
  drop(state: EditorState, pos: number, slice: Slice, moved: boolean, range: { from: number; to: number }): Transaction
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

/**
 * Words dragged to `pos` (the editor's drop, while Track changes is on), as one undo step: inserted there, and when
 * they were moved, marked deleted where they came from. Returns false when not recording (the editor drops as usual).
 */
export function trackedDrop(view: EditorView, pos: number, slice: Slice, moved: boolean): boolean {
  const r = recorder(view.state)
  if (!r) return false
  // A picture dragged without clicking it first is the editor's dragged node, not the selection.
  const node = (view as unknown as { dragging?: { node?: NodeSelection } | null }).dragging?.node
  const range = node ? { from: node.from, to: node.to } : { from: view.state.selection.from, to: view.state.selection.to }
  view.dispatch(closeHistory(r.drop(view.state, pos, slice, moved, range)).scrollIntoView())
  return true
}

/**
 * A tab, line break, page break or picture put in at the selection (the Word bar and its keys), as one undo step: while
 * Track changes is on, a selection is marked deleted and the new node inserted after it. False when not recording.
 */
export function trackedInsertNode(view: EditorView, node: PmNode): boolean {
  const r = recorder(view.state)
  if (!r) return false
  view.dispatch(closeHistory(r.insertNode(view.state, node)).scrollIntoView())
  return true
}

/**
 * Find and replace's replacements while Track changes is on, in one transaction (one undo step): each match marked
 * deleted and its replacement inserted. Null when not recording (Find and replace replaces as usual).
 */
export function trackedReplaceMany(state: EditorState, edits: { from: number; to: number; text: string }[]): Transaction | null {
  const r = recorder(state)
  return r ? r.replaceMany(state, edits) : null
}

const pPrOf = (p: PmNode): string | null => p.attrs.pPr as string | null

/** How many paragraphs the document has (tables' included). */
function paragraphCount(doc: PmNode): number {
  let n = 0
  doc.descendants((x) => {
    if (x.type.name === 'wParagraph') n++
    return !x.isTextblock
  })
  return n
}

const isWordChar = (c: string): boolean => /[\p{L}\p{N}_'’]/u.test(c)
const isSpace = (c: string): boolean => /\s/.test(c)

/**
 * Where Ctrl+Backspace (back) or Ctrl+Delete deletes to from the caret in its paragraph: back over spaces and then one
 * word (or run of punctuation), or forward over one word and the spaces after it, as on Windows. Words already marked
 * deleted are passed over.
 */
function wordEdge(state: EditorState, back: boolean): number {
  const $at = state.selection.$from
  const start = $at.start()
  const cur = $at.pos
  const chars: { pos: number; ch: string }[] = []
  $at.parent.forEach((n, off) => {
    if (n.marks.some((m) => m.type.name === 'wDel')) return
    if (n.isText) for (let i = 0; i < n.text!.length; i++) chars.push({ pos: start + off + i, ch: n.text![i] })
    else chars.push({ pos: start + off, ch: '￼' })
  })
  // After the first character, a step stops where deleted words lie between two characters.
  if (back) {
    let j = chars.findIndex((c) => c.pos >= cur)
    if (j < 0) j = chars.length
    const i = j
    const step = (test: (c: string) => boolean): boolean => j > 0 && (j === i || chars[j - 1].pos + 1 === chars[j].pos) && test(chars[j - 1].ch)
    while (step(isSpace)) j--
    if (j > 0) {
      const word = isWordChar(chars[j - 1].ch)
      while (step((c) => !isSpace(c) && isWordChar(c) === word)) j--
    }
    return j < i ? chars[j].pos : cur
  }
  let j = chars.findIndex((c) => c.pos >= cur)
  if (j < 0) return cur
  const i = j
  const step = (test: (c: string) => boolean): boolean => j < chars.length && (j === i || chars[j - 1].pos + 1 === chars[j].pos) && test(chars[j].ch)
  if (!isSpace(chars[j].ch)) {
    const word = isWordChar(chars[j].ch)
    while (step((c) => !isSpace(c) && isWordChar(c) === word)) j++
  }
  while (step(isSpace)) j++
  return j > i ? chars[j - 1].pos + 1 : cur
}

export const WordTrack = Extension.create<TrackOptions>({
  name: 'wordTrack',
  addOptions: () => ({ author: () => 'LeafWorks user', nextId: () => '0', now: () => '' }),
  addProseMirrorPlugins() {
    const o = this.options
    /** A new w:ins or w:del element's XML, with who and when. */
    const changeXml = (kind: 'wIns' | 'wDel'): { xml: string; author: string; date: string } => {
      const author = o.author()
      const date = o.now()
      return { xml: `<w:${kind === 'wIns' ? 'ins' : 'del'} w:id="${o.nextId()}" w:author="${xml(author)}" w:date="${date}"/>`, author, date }
    }
    const change = (state: EditorState, kind: 'wIns' | 'wDel'): Mark => {
      const c = changeXml(kind)
      return state.schema.marks[kind].create({ ref: keepXml(c.xml), author: c.author, date: c.date })
    }
    const insOf = (n: PmNode | null | undefined): Mark | undefined => n?.marks.find((m) => m.type.name === 'wIns')
    const mine = (m: Mark | undefined): boolean => !!m && m.attrs.author === o.author()

    /** Whether a paragraph's mark is one you inserted (Enter while recording). */
    const ownParaMark = (p: PmNode): boolean => paraMarkChange(pPrOf(p)) === 'wIns' && paraMarkAuthor(pPrOf(p)) === o.author()
    /** Whether a paragraph follows the paragraph that ends at `end`, so the two can join. */
    const joinsNext = (doc: PmNode, end: number): boolean => doc.resolve(end).nodeAfter?.type.name === 'wParagraph'
    const setParaMark = (tr: Transaction, pos: number, kind: 'wIns' | 'wDel'): void => {
      const p = tr.doc.nodeAt(pos)!
      tr.setNodeMarkup(pos, undefined, { ...p.attrs, pPr: withParaMarkChange(pPrOf(p), changeXml(kind).xml) })
    }
    /**
     * Joins the paragraph at `pos` with the next one outright (its mark was your own). It keeps its properties, and the
     * mark that remains, the next one's, keeps its own change.
     */
    const joinOwn = (tr: Transaction, pos: number): void => {
      const p = tr.doc.nodeAt(pos)!
      const next = tr.doc.nodeAt(pos + p.nodeSize)
      tr.setNodeMarkup(pos, undefined, { ...p.attrs, pPr: joinedParaProps(pPrOf(p), next ? pPrOf(next) : null) })
      if (canJoin(tr.doc, pos + p.nodeSize)) tr.join(pos + p.nodeSize)
    }

    /**
     * Marks from..to deleted; your own insertions in it are removed outright, and someone else's keep their insertion
     * under your deletion. A paragraph mark inside the range (the paragraph ends before `to` and another follows) is
     * marked deleted too, or, when it is your own, the paragraphs join outright.
     */
    const markDeleted = (tr: Transaction, state: EditorState, from: number, to: number): void => {
      if (to <= from) return
      const del = change(state, 'wDel')
      const own: { from: number; to: number }[] = []
      const joins: number[] = []
      tr.doc.nodesBetween(from, to, (n, pos) => {
        if (n.type.name === 'wParagraph') {
          const end = pos + n.nodeSize - 1
          if (end >= from && end < to && paraMarkChange(pPrOf(n)) !== 'wDel' && joinsNext(tr.doc, end + 1)) {
            if (ownParaMark(n) && joinsNext(tr.doc, end + 1)) joins.push(pos)
            else setParaMark(tr, pos, 'wDel')
          }
          return true
        }
        if (!n.isInline) return true
        const a = Math.max(from, pos)
        const b = Math.min(to, pos + n.nodeSize)
        if (mine(insOf(n))) own.push({ from: a, to: b })
        else if (!n.marks.some((m) => m.type.name === 'wDel')) tr.addMark(a, b, del)
        return false
      })
      const before = tr.steps.length
      for (const r of own.reverse()) tr.delete(r.from, r.to)
      for (const pos of joins.reverse()) joinOwn(tr, tr.mapping.slice(before).map(pos))
    }

    /** The paragraph marks inside from..to (new words that span paragraphs) marked inserted. */
    const markParasInserted = (tr: Transaction, from: number, to: number): void => {
      tr.doc.nodesBetween(from, to, (n, pos) => {
        if (n.type.name !== 'wParagraph') return !n.isInline
        const end = pos + n.nodeSize - 1
        if (end >= from && end < to) setParaMark(tr, pos, 'wIns')
        return false
      })
    }

    /**
     * Backspace at a paragraph's start or Delete at its end: the paragraph mark between the two paragraphs is marked
     * deleted and the caret steps over it; your own mark goes outright. Nothing happens without a paragraph on the
     * other side (the document's start or end, a table).
     */
    const paragraphEdge = (view: EditorView, back: boolean): boolean => {
      const { state } = view
      const $at = state.selection.$from
      if ($at.parent.type.name !== 'wParagraph') return false
      const parent = $at.node($at.depth - 1)
      const index = $at.index($at.depth - 1)
      const here = $at.before()
      if (back ? index === 0 : index + 1 >= parent.childCount) return true
      const p = back ? parent.child(index - 1) : $at.parent
      const pos = back ? here - p.nodeSize : here
      const end = pos + p.nodeSize
      if (p.type.name !== 'wParagraph' || !joinsNext(state.doc, end)) return true
      const tr = state.tr
      if (ownParaMark(p)) {
        joinOwn(tr, pos)
        tr.setSelection(TextSelection.create(tr.doc, end - 1))
      } else {
        if (paraMarkChange(pPrOf(p)) !== 'wDel') setParaMark(tr, pos, 'wDel')
        tr.setSelection(TextSelection.create(tr.doc, back ? end - 1 : end + 1))
      }
      view.dispatch(tr.scrollIntoView())
      return true
    }

    /** Set on a recorded Enter's keydown until its split is marked (or the key's handling is over). */
    let enterPending = false
    /** The selection a recorded Enter replaces, marked deleted with the split it makes (one undo step). */
    let enterDelete: { from: number; to: number } | null = null

    /** The insertion mark for new text at `pos`: the one your typing just made there, or a new one. */
    const insAt = (state: EditorState, doc: PmNode, pos: number): Mark => {
      const before = pos > 0 ? doc.resolve(pos).nodeBefore : null
      const m = insOf(before)
      return mine(m) ? m! : change(state, 'wIns')
    }

    /**
     * Removes what is marked deleted from words just put in at from..to (words dragged or pasted with someone's
     * deletion in them stay deleted where they were, and don't come back as inserted). Returns where the new words end.
     */
    const dropDeleted = (tr: Transaction, from: number, to: number): number => {
      const gone: [number, number][] = []
      tr.doc.nodesBetween(from, to, (n, pos) => {
        if (!n.isInline) return true
        if (n.marks.some((m) => m.type.name === 'wDel')) gone.push([Math.max(from, pos), Math.min(to, pos + n.nodeSize)])
        return false
      })
      for (const [a, b] of gone.reverse()) tr.delete(a, b)
      return gone.reduce((end, [a, b]) => end - (b - a), to)
    }

    /**
     * from..to marked deleted and what `put` adds marked inserted after it, with the caret after the new words. `tr` may
     * already hold edits after `to` (Replace all goes from the last match to the first).
     */
    const insertTr = (state: EditorState, from: number, to: number, put: (tr: Transaction, at: number) => number, tr = state.tr): Transaction => {
      const start = tr.steps.length
      markDeleted(tr, state, from, to)
      // New words go after what was marked deleted, as Word puts them, in a paragraph (not after a whole document).
      let at = tr.mapping.slice(start).map(to)
      if (!tr.doc.resolve(at).parent.inlineContent) at = Selection.near(tr.doc.resolve(at), -1).from
      const mark = insAt(state, tr.doc, at)
      const end = dropDeleted(tr, at, put(tr, at))
      tr.addMark(at, end, mark)
      markParasInserted(tr, at, end)
      tr.setSelection(TextSelection.near(tr.doc.resolve(end), -1))
      return tr
    }

    const insert = (view: EditorView, from: number, to: number, put: (tr: Transaction, at: number) => number): boolean => {
      view.dispatch(insertTr(view.state, from, to, put).scrollIntoView())
      return true
    }

    /** Typed words: inside words marked deleted they take the deletion's mark from the text around them, which they don't keep. */
    const putText = (text: string) => (tr: Transaction, at: number): number => {
      tr.insertText(text, at)
      tr.removeMark(at, at + text.length, tr.doc.type.schema.marks.wDel)
      return at + text.length
    }

    const recorder: Recorder = {
      replace: (state, from, to, text) => insertTr(state, from, to, putText(text)),
      replaceMany: (state, edits) => {
        const tr = state.tr
        for (const e of [...edits].sort((a, b) => b.from - a.from)) insertTr(state, e.from, e.to, putText(e.text), tr)
        return tr
      },
      remove: (state, from, to) => {
        const tr = state.tr
        markDeleted(tr, state, from, to)
        return tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.map(from, -1)), 1))
      },
      insertNode: (state, node) =>
        insertTr(state, state.selection.from, state.selection.to, (tr, at) => {
          tr.insert(at, node)
          return at + node.nodeSize
        }),
      drop: (state, pos, slice, moved, { from, to }) => {
        const tr = state.tr
        // Dropped back inside what is being moved: nothing changes.
        if (moved && from < pos && pos < to) return tr
        if (moved) markDeleted(tr, state, from, to)
        const mapped = tr.mapping.map(pos)
        const at = dropPoint(tr.doc, mapped, slice) ?? mapped
        const size = tr.doc.content.size
        tr.replace(at, at, slice)
        const end = dropDeleted(tr, at, at + (tr.doc.content.size - size))
        tr.addMark(at, end, change(state, 'wIns'))
        markParasInserted(tr, at, end)
        return tr.setSelection(TextSelection.between(tr.doc.resolve(at), tr.doc.resolve(end)))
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
            return insert(view, from, to, putText(text))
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
            if (enterPending && event.key === 'Enter') {
              // A selection: the caret goes to its end, where the keymap's Enter (next) splits, and appendTransaction
              // marks the selection deleted along with the split, so one undo takes back both.
              const { state } = view
              const { from, empty } = state.selection
              if (!empty) {
                const to = Selection.near(state.doc.resolve(state.selection.to), -1).from
                enterDelete = { from, to }
                view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, to)))
              }
              return false
            }
            if (!isTracking(view.state) || (event.key !== 'Backspace' && event.key !== 'Delete') || event.metaKey || event.altKey) return false
            const { state } = view
            const sel = state.selection
            let tr = state.tr
            if (!sel.empty) {
              tr = recorder.remove(state, sel.from, sel.to)
            } else {
              const back = event.key === 'Backspace'
              const $at = sel.$from
              if (back ? $at.parentOffset === 0 : $at.parentOffset === $at.parent.content.size) return paragraphEdge(view, back)
              // Ctrl: a word at a time.
              const edge = event.ctrlKey ? wordEdge(state, back) : back ? sel.from - 1 : sel.from + 1
              const from = back ? edge : sel.from
              const to = back ? sel.from : edge
              if (to <= from) return true
              markDeleted(tr, state, from, to)
              tr.setSelection(TextSelection.create(tr.doc, back ? tr.mapping.map(from, -1) : tr.mapping.map(to)))
            }
            view.dispatch(tr.scrollIntoView())
            return true
          },
          handleDOMEvents: {
            keydown(view, event) {
              // Enter splits the paragraph as usual (lists and headings included); appendTransaction then marks the
              // new paragraph mark inserted. Only the flag is set here: the editor reads the page's selection after
              // this handler, so a selection is dealt with in handleKeyDown.
              enterPending = isTracking(view.state) && event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
              enterDelete = null
              if (enterPending)
                queueMicrotask(() => {
                  enterPending = false
                  enterDelete = null
                })
              return false
            },
            cut(view, event) {
              const sel = view.state.selection
              if (!isTracking(view.state) || sel.empty || !event.clipboardData) return false
              const { dom, text } = view.serializeForClipboard(sel.content())
              event.preventDefault()
              event.clipboardData.clearData()
              event.clipboardData.setData('text/html', dom.innerHTML)
              event.clipboardData.setData('text/plain', text)
              trackedDelete(view, sel.from, sel.to)
              return true
            }
          },
          handleDrop(view, event, slice, moved) {
            if (!isTracking(view.state)) return false
            const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
            return !!at && trackedDrop(view, at.pos, slice, moved)
          }
        },
        appendTransaction(trs, before, after) {
          if (!enterPending || !trs.some((t) => t.docChanged) || !after.selection.empty) return null
          // The split: the caret at the start of a new paragraph, right after the one Enter split.
          const $at = after.selection.$from
          const index = $at.depth > 0 ? $at.index($at.depth - 1) : 0
          if ($at.parent.type.name !== 'wParagraph' || $at.parentOffset !== 0 || index === 0) return null
          const prev = $at.node($at.depth - 1).child(index - 1)
          if (prev.type.name !== 'wParagraph' || paragraphCount(after.doc) !== paragraphCount(before.doc) + 1) return null
          enterPending = false
          const tr = after.tr
          setParaMark(tr, $at.before() - prev.nodeSize, 'wIns')
          if (enterDelete) {
            // The selection Enter replaced, before the split (positions mapped up to it, never past it).
            const map = (p: number): number => trs.reduce((x, t) => t.mapping.map(x, -1), p)
            markDeleted(tr, after, map(enterDelete.from), map(enterDelete.to))
            enterDelete = null
          }
          return tr
        }
      })
    ]
  }
})
