/**
 * What the formatting bar above the text does to the editor (pages/write/FormatBar.tsx, commands in blockCommands.ts):
 * bold and italic, links, clearing them, a paragraph's number, and new parts (chapter, appendix, Preface, Introduction).
 *
 * Each is one editor transaction, so one undo step. Labels, part numbers and references follow in the document
 * plugin's appended transaction (extensions.ts), as they do for typing. TG has three marks and no others
 * (docs/spec/tg-markdown.md, Inline text), so nothing here can make text the PDF could not show.
 */
import { getMarkRange, type Editor, type Range } from '@tiptap/core'
import { TextSelection, type EditorState } from '@tiptap/pm/state'
import type { MarkType, Node as PmNode } from '@tiptap/pm/model'
import { newId } from '@shared/ids'
import { NODE } from './schema'
import { trackedReplaceMany } from '../word/track'
import { TEXT_BLOCKS, newPara, numberedHere, topLevel } from './extensions'

/** TG's marks: what Clear formatting takes off. */
export const FORMAT_MARKS = ['bold', 'italic', 'link'] as const
export type FormatMark = (typeof FORMAT_MARKS)[number]

const markTypes = (state: EditorState): MarkType[] => FORMAT_MARKS.map((m) => state.schema.marks[m]).filter(Boolean)

// ---------------------------------------------------------------- marks

/** Whether the text at the selection may carry bold, italic and links: not a chapter title, a comment or a raw block. */
export function marksAllowed(state: EditorState): boolean {
  const { $from } = state.selection
  return $from.parent.isTextblock && $from.parent.type.allowsMarkType(state.schema.marks.bold)
}

/** Bold or italic on the selected words, or for the next words typed when nothing is selected (Ctrl+B, Ctrl+I). */
export function toggleFormat(editor: Editor, mark: 'bold' | 'italic'): boolean {
  if (!marksAllowed(editor.state)) return false
  return editor.chain().focus().toggleMark(mark).run()
}

/** Any of TG's marks at the caret (nothing selected) or anywhere in the selection. */
export function hasFormatting(state: EditorState): boolean {
  const { from, to, empty, $from } = state.selection
  const types = markTypes(state)
  if (empty) return [...(state.storedMarks ?? []), ...$from.marks()].some((m) => types.includes(m.type))
  return types.some((t) => state.doc.rangeHasMark(from, to, t))
}

/**
 * Takes bold, italic and links off the selected words. With nothing selected it takes them off the run of formatted
 * words the caret is in (and off the next words typed). False when there is nothing to take off.
 */
export function clearFormatting(editor: Editor): boolean {
  const { state } = editor
  const { from, to, empty, $from } = state.selection
  const types = markTypes(state)
  const tr = state.tr
  if (!empty) {
    for (const t of types) tr.removeMark(from, to, t)
  } else {
    for (const m of $from.marks()) {
      if (!types.includes(m.type)) continue
      const r = getMarkRange($from, m.type, m.attrs)
      if (r) tr.removeMark(r.from, r.to, m.type)
    }
    for (const t of types) tr.removeStoredMark(t)
  }
  if (!tr.docChanged && !tr.storedMarksSet) return false
  editor.view.dispatch(tr.scrollIntoView())
  return true
}

// ---------------------------------------------------------------- links

/** An address a TG link may have: http or https, no spaces. */
export const LINK_ADDRESS = /^https?:\/\/[^\s]+$/i

/** Why an address can't be a link, or null. */
export function checkLinkAddress(href: string): string | null {
  if (!LINK_ADDRESS.test(href)) return 'Give a web address that starts with https:// or http://, with no spaces.'
  return null
}

/** The address of the link at the caret or selection, or null. */
export function linkAt(state: EditorState): string | null {
  const link = state.schema.marks.link
  const { from, to, empty, $from } = state.selection
  if (empty) return (link.isInSet($from.marks())?.attrs.href as string | undefined) ?? null
  let href: string | null = null
  state.doc.nodesBetween(from, to, (n) => {
    const m = href === null && n.isText ? link.isInSet(n.marks) : undefined
    if (m) href = String(m.attrs.href)
  })
  return href
}

/** The whole link at `pos`, or undefined when there is none there. */
function linkRangeAt(state: EditorState, pos: number): Range | undefined {
  const link = state.schema.marks.link
  const $pos = state.doc.resolve(pos)
  const m = link.isInSet($pos.marks())
  return m ? (getMarkRange($pos, link, m.attrs) as Range | undefined) : undefined
}

/**
 * Links the selected words to `href`, or changes the link the caret or selection is in (all of it, not only the
 * selected part). With nothing selected outside a link, `text` is typed at the caret as the link's words. An empty
 * `href` takes the link off. False when nothing changed.
 */
export function setLink(editor: Editor, href: string, text = ''): boolean {
  const { state } = editor
  const link = state.schema.marks.link
  if (!marksAllowed(state) || (href && checkLinkAddress(href))) return false
  let { from, to } = state.selection
  const { empty, $from } = state.selection
  let tr = state.tr
  if (!empty) {
    const a = linkRangeAt(state, from)
    const b = linkRangeAt(state, to)
    if (a) from = Math.min(from, a.from)
    if (b) to = Math.max(to, b.to)
  } else {
    const inLink = link.isInSet($from.marks())
    if (inLink) {
      const r = getMarkRange($from, link, inLink.attrs)
      if (!r) return false
      ;({ from, to } = r)
    } else {
      if (!href || !text) return false
      // In a Word document with Track changes on, the link's words are recorded as inserted.
      tr = trackedReplaceMany(state, [{ from, to: from, text }]) ?? tr.insertText(text, from)
      to = from + text.length
      tr.setSelection(TextSelection.create(tr.doc, to))
    }
  }
  if (href) tr.addMark(from, to, link.create({ href }))
  else tr.removeMark(from, to, link)
  // The words typed after a new link are not part of it.
  tr.removeStoredMark(link)
  editor.view.dispatch(tr.scrollIntoView())
  editor.view.focus()
  return true
}

// ---------------------------------------------------------------- the caret after renumbering

/**
 * Puts the caret back `offset` characters into the top-level block `id`. Renumbering replaces a block whose references
 * it rewrote (extensions.ts, patchBlocks), and a caret inside it would land in the block after it.
 */
function caretBack(editor: Editor, id: string, offset: number): void {
  const { state } = editor
  const top = topLevel(state)
  if (top?.node.attrs.id === id && state.selection.empty && state.selection.$from.parentOffset === offset) return
  let at = -1
  state.doc.forEach((n, p) => {
    if (at < 0 && n.attrs.id === id) at = p
  })
  const node = at >= 0 ? state.doc.nodeAt(at) : null
  if (!node?.isTextblock) return
  editor.view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, at + 1 + Math.min(offset, node.content.size))).scrollIntoView())
}

// ---------------------------------------------------------------- numbered paragraphs

/** Whether the paragraph at the caret is numbered; null when the caret is not in a paragraph. */
export function paraNumbered(state: EditorState): boolean | null {
  const top = topLevel(state)
  return top && top.node.type.name === NODE.para ? !!top.node.attrs.numbered : null
}

/** Why the paragraph at the caret can't be numbered, or have its number taken off, right now; null when it can. */
export function numberedBlocked(state: EditorState, numbering: 'tg' | 'none'): string | null {
  const top = topLevel(state)
  if (!top || top.node.type.name !== NODE.para) return 'Put the cursor in a paragraph first.'
  if (top.node.attrs.numbered) return null
  if (numbering === 'none') return "This document's style numbers paragraphs by their headings, not with labels like 1-4."
  if (!numberedHere(state.doc, top.pos)) return 'Numbered paragraphs go inside a chapter or appendix. Insert one first (Chapter, in the bar above the text).'
  return null
}

/** Numbers the paragraph at the caret, or takes its number off. The labels after it and the references follow. */
export function toggleNumbered(editor: Editor, numbering: 'tg' | 'none'): boolean {
  const { state } = editor
  if (numberedBlocked(state, numbering)) return false
  const top = topLevel(state)!
  const numbered = !top.node.attrs.numbered
  const offset = state.selection.$from.parentOffset
  editor.view.dispatch(state.tr.setNodeMarkup(top.pos, null, { ...top.node.attrs, numbered, label: null }).scrollIntoView())
  caretBack(editor, String(top.node.attrs.id), offset)
  return true
}

// ---------------------------------------------------------------- parts

export type PartKind = 'chapter' | 'appendix'
export type FrontKind = 'Preface' | 'Introduction'

/** Why a chapter or appendix can't have this title and these header words, or null. */
export function checkPart(title: string, header: string): string | null {
  const t = title.trim()
  if (!t) return 'Give it a title.'
  if (/[\r\n]/.test(t)) return 'The title goes on one line.'
  const words = header.trim().split(/\s+/).filter(Boolean)
  if (words.length < 1 || words.length > 3) return 'The header needs 1 to 3 words. They are printed big above the title band.'
  if (/--|[<>]/.test(header)) return 'The header words can\'t hold "--", "<" or ">".'
  return null
}

/** Whether the document has this front part. */
export function hasFront(doc: PmNode, which: FrontKind): boolean {
  let found = false
  doc.forEach((n) => {
    if (n.type.name === NODE.front && n.attrs.which === which) found = true
  })
  return found
}

/**
 * Puts `node` in the document at `at` (in place of the top-level block from `at` to `end` when that is an empty text
 * block), then the caret in the text block after it, adding an empty paragraph there when the next block is not one.
 */
function placeHeading(editor: Editor, node: PmNode, at: number, replaceTo: number | null): boolean {
  const tr = editor.state.tr
  if (replaceTo !== null) tr.replaceWith(at, replaceTo, node)
  else tr.insert(at, node)
  const after = at + node.nodeSize
  const next = tr.doc.nodeAt(after)
  if (!next || !next.isTextblock || !TEXT_BLOCKS.has(next.type.name)) tr.insert(after, newPara(editor, false))
  const target = String(tr.doc.nodeAt(after)!.attrs.id)
  tr.setSelection(TextSelection.create(tr.doc, after + 1))
  editor.view.dispatch(tr.scrollIntoView())
  caretBack(editor, target, 0)
  editor.view.focus()
  return true
}

/**
 * A chapter or appendix after the block with the caret (in place of it when that block is an empty text block): what
 * follows belongs to it until the next part. Its number is worked out with the others.
 */
export function insertPart(editor: Editor, kind: PartKind, title: string, header: string): boolean {
  if (checkPart(title, header)) return false
  const { state } = editor
  const top = topLevel(state)
  const end = top ? top.pos + top.node.nodeSize : state.doc.content.size
  const blank = !!top && TEXT_BLOCKS.has(top.node.type.name) && top.node.content.size === 0
  const words = header.trim().split(/\s+/).filter(Boolean).join(' ')
  const node = state.schema.nodes[NODE.part].create({ id: newId('b_'), kind, num: '', header: words }, state.schema.text(title.trim()))
  return placeHeading(editor, node, blank ? top!.pos : end, blank ? end : null)
}

/**
 * A Preface at the top of the document, or an Introduction before the first chapter or appendix (after the block with
 * the caret when there is none). A document has at most one of each.
 */
export function insertFront(editor: Editor, which: FrontKind): boolean {
  const { state } = editor
  if (hasFront(state.doc, which)) return false
  let at = 0
  if (which === 'Introduction') {
    let first = -1
    state.doc.forEach((n, pos) => {
      if (first < 0 && n.type.name === NODE.part) first = pos
    })
    const top = topLevel(state)
    at = first >= 0 ? first : top ? top.pos + top.node.nodeSize : state.doc.content.size
  }
  const node = state.schema.nodes[NODE.front].create({ id: newId('b_'), which })
  return placeHeading(editor, node, at, null)
}
