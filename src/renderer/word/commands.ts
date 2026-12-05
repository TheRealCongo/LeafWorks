/**
 * What the Word bar does to the Word editor, and the Word keyboard. Each change is one editor transaction, so one undo
 * step. Character formatting goes on the selected words (or the next words typed when nothing is selected); paragraph
 * formatting on every paragraph the selection touches.
 */
import { Extension, type Editor } from '@tiptap/core'
import { TextSelection, type EditorState } from '@tiptap/pm/state'
import type { Node as PmNode, MarkType } from '@tiptap/pm/model'

/** The paragraphs the selection touches, with their positions. */
export function paragraphsIn(state: EditorState): { node: PmNode; pos: number }[] {
  const out: { node: PmNode; pos: number }[] = []
  const { from, to } = state.selection
  state.doc.nodesBetween(from, Math.max(to, from), (node, pos) => {
    if (node.type.name === 'wParagraph') {
      out.push({ node, pos })
      return false
    }
    return true
  })
  if (!out.length) {
    const $from = state.selection.$from
    for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === 'wParagraph') return [{ node: $from.node(d), pos: $from.before(d) }]
  }
  return out
}

/** The paragraph the selection starts in. */
export const firstParagraph = (state: EditorState): PmNode | null => paragraphsIn(state)[0]?.node ?? null

function setParaAttrs(editor: Editor, attrs: (p: PmNode) => Record<string, unknown> | null): boolean {
  const { state } = editor
  const tr = state.tr
  let changed = false
  for (const { node, pos } of paragraphsIn(state)) {
    const next = attrs(node)
    if (!next) continue
    tr.setNodeMarkup(pos, null, { ...node.attrs, ...next })
    changed = true
  }
  if (!changed) return false
  editor.view.dispatch(tr.scrollIntoView())
  editor.view.focus()
  return true
}

// ---------------------------------------------------------------- characters

/** Toggles a mark without attributes (bold, italic, underline, strike, superscript, subscript). */
export function toggleWordMark(editor: Editor, name: string): boolean {
  return editor.chain().focus().toggleMark(name).run()
}

/** Sets a mark with a value (font, size, colour, highlight) on the selection, or takes it off with null. */
export function setWordMark(editor: Editor, name: 'fontFamily' | 'fontSize' | 'textColor' | 'highlight', attrs: Record<string, unknown> | null): boolean {
  const chain = editor.chain().focus()
  return (attrs ? chain.setMark(name, attrs) : chain.unsetMark(name)).run()
}

/** A mark's attribute at the caret or on the selection, or null when it isn't set (or differs across it). */
export function markValue(state: EditorState, name: string, attr: string): unknown {
  const type = state.schema.marks[name]
  if (!type) return null
  const { from, to, empty, $from } = state.selection
  if (empty) return type.isInSet(state.storedMarks ?? $from.marks())?.attrs[attr] ?? null
  let value: unknown = undefined
  let mixed = false
  state.doc.nodesBetween(from, to, (n) => {
    if (!n.isText) return
    const v = type.isInSet(n.marks)?.attrs[attr] ?? null
    if (value === undefined) value = v
    else if (value !== v) mixed = true
  })
  return mixed ? null : (value ?? null)
}

const CLEARED = ['bold', 'italic', 'underline', 'strike', 'superscript', 'subscript', 'textColor', 'highlight', 'fontFamily', 'fontSize', 'runProps']

/**
 * Clear formatting, as Word's Clear All Formatting: the selected words lose their character formatting (a link stays a
 * link) and the paragraphs go back to the document's normal style with no direct alignment, indent or spacing. With
 * nothing selected it clears the whole paragraph the caret is in.
 */
export function clearWordFormatting(editor: Editor, normalStyle: string | null): boolean {
  const { state } = editor
  const tr = state.tr
  let { from, to } = state.selection
  if (state.selection.empty) {
    const $from = state.selection.$from
    from = $from.start()
    to = $from.end()
  }
  for (const name of CLEARED) {
    const type: MarkType | undefined = state.schema.marks[name]
    if (type) {
      tr.removeMark(from, to, type)
      tr.removeStoredMark(type)
    }
  }
  for (const { node, pos } of paragraphsIn(state)) {
    tr.setNodeMarkup(pos, null, { ...node.attrs, style: normalStyle, align: null, indLeft: null, indHanging: null, indFirstLine: null, spacingLine: null, spacingRule: null, spacingBefore: null, spacingAfter: null })
  }
  editor.view.dispatch(tr.scrollIntoView())
  editor.view.focus()
  return true
}

// ---------------------------------------------------------------- paragraphs

export const setParagraphStyle = (editor: Editor, style: string | null): boolean => setParaAttrs(editor, () => ({ style }))

export const setAlign = (editor: Editor, align: 'left' | 'center' | 'right' | 'both'): boolean => setParaAttrs(editor, () => ({ align }))

/** Line spacing as a multiple of single (1, 1.15, 1.5...), Word's "auto" rule (240 = single). */
export const setLineSpacing = (editor: Editor, multiple: number): boolean => setParaAttrs(editor, () => ({ spacingLine: Math.round(240 * multiple), spacingRule: 'auto' }))

/** Bullets or numbering on every paragraph the selection touches; off again when they all have this list. */
export function toggleList(editor: Editor, numId: string, isThisKind: (numId: string | null) => boolean): boolean {
  const paras = paragraphsIn(editor.state)
  const all = paras.length > 0 && paras.every(({ node }) => isThisKind(node.attrs.numId as string | null))
  return setParaAttrs(editor, () => (all ? { numId: null, ilvl: 0 } : { numId, ilvl: 0 }))
}

/** Indent: a list item goes a level deeper (or back), another paragraph moves by half an inch (720 twips). */
export function indent(editor: Editor, dir: 1 | -1): boolean {
  return setParaAttrs(editor, (p) => {
    if (p.attrs.numId) {
      const ilvl = Math.max(0, Math.min(8, Number(p.attrs.ilvl ?? 0) + dir))
      return ilvl === p.attrs.ilvl ? null : { ilvl }
    }
    const left = Math.max(0, (Number(p.attrs.indLeft) || 0) + dir * 720)
    return { indLeft: left || null }
  })
}

// ---------------------------------------------------------------- inserting

/** A page break where the caret is (Ctrl+Enter): what follows starts on a new page. */
export function insertWordPageBreak(editor: Editor): boolean {
  return editor.chain().focus().insertContent({ type: 'wPageBreak' }).run()
}

export function insertWordTab(editor: Editor): boolean {
  return editor.chain().focus().insertContent({ type: 'wTab' }).run()
}

/** A table of empty cells after the paragraph the caret is in, the caret in its first cell. */
export function insertWordTable(editor: Editor, rows: number, cols: number): boolean {
  const { state } = editor
  const { schema } = state
  const para = (): PmNode => schema.nodes.wParagraph.create()
  const table = schema.nodes.wTable.create({ lead: [], borders: true }, Array.from({ length: rows }, () => schema.nodes.wRow.create({ lead: [] }, Array.from({ length: cols }, () => schema.nodes.wCell.create(null, para())))))
  const $from = state.selection.$from
  let at = state.doc.content.size
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === 'wParagraph') {
      at = $from.after(d)
      break
    }
  }
  const tr = state.tr.insert(at, [table, para()])
  tr.setSelection(TextSelection.near(tr.doc.resolve(at + 4)))
  editor.view.dispatch(tr.scrollIntoView())
  editor.view.focus()
  return true
}

/** A picture at the caret. `media` is the token its bytes are kept under until the document is saved. */
export function insertWordImage(editor: Editor, attrs: { media: string; src: string; width: number; height: number; alt: string }): boolean {
  return editor.chain().focus().insertContent({ type: 'wImage', attrs: { ref: null, ...attrs } }).run()
}

// ---------------------------------------------------------------- tables

/** The table cell around the caret: the table, the row and the cell, with positions. */
function cellAt(state: EditorState): { table: PmNode; tablePos: number; row: number; col: number } | null {
  const $from = state.selection.$from
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === 'wCell' && d >= 2) return { table: $from.node(d - 2), tablePos: $from.before(d - 2), row: $from.index(d - 2), col: $from.index(d - 1) }
  }
  return null
}

export const inTable = (state: EditorState): boolean => !!cellAt(state)

/** Adds a row above or below the caret's, as wide as it, the caret in its cell. */
export function addRow(editor: Editor, below: boolean): boolean {
  const at = cellAt(editor.state)
  if (!at) return false
  const { schema } = editor.state
  const rowNode = at.table.child(at.row)
  const row = schema.nodes.wRow.create({ lead: [] }, Array.from({ length: rowNode.childCount }, (_v, k) => schema.nodes.wCell.create({ tcPr: null, span: rowNode.child(k).attrs.span, merge: null }, schema.nodes.wParagraph.create())))
  let pos = at.tablePos + 1
  for (let r = 0; r < at.row + (below ? 1 : 0); r++) pos += at.table.child(r).nodeSize
  const tr = editor.state.tr.insert(pos, row)
  tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 3)))
  editor.view.dispatch(tr.scrollIntoView())
  editor.view.focus()
  return true
}

/** Adds a column left or right of the caret's in every row. */
export function addColumn(editor: Editor, right: boolean): boolean {
  const at = cellAt(editor.state)
  if (!at) return false
  const { schema } = editor.state
  const tr = editor.state.tr
  // Last row first, so earlier positions stay valid.
  const rows: number[] = []
  let pos = at.tablePos + 1
  at.table.forEach((row) => {
    rows.push(pos)
    pos += row.nodeSize
  })
  for (let r = rows.length - 1; r >= 0; r--) {
    const row = at.table.child(r)
    const k = Math.min(at.col + (right ? 1 : 0), row.childCount)
    let cellPos = rows[r] + 1
    for (let c = 0; c < k; c++) cellPos += row.child(c).nodeSize
    tr.insert(cellPos, schema.nodes.wCell.create(null, schema.nodes.wParagraph.create()))
  }
  editor.view.dispatch(tr.scrollIntoView())
  editor.view.focus()
  return true
}

export function deleteRow(editor: Editor): boolean {
  const at = cellAt(editor.state)
  if (!at) return false
  const tr = editor.state.tr
  if (at.table.childCount === 1) tr.delete(at.tablePos, at.tablePos + at.table.nodeSize)
  else {
    let pos = at.tablePos + 1
    for (let r = 0; r < at.row; r++) pos += at.table.child(r).nodeSize
    tr.delete(pos, pos + at.table.child(at.row).nodeSize)
  }
  editor.view.dispatch(tr.scrollIntoView())
  editor.view.focus()
  return true
}

export function deleteColumn(editor: Editor): boolean {
  const at = cellAt(editor.state)
  if (!at) return false
  const tr = editor.state.tr
  if (at.table.child(at.row).childCount === 1) tr.delete(at.tablePos, at.tablePos + at.table.nodeSize)
  else {
    const rows: number[] = []
    let pos = at.tablePos + 1
    at.table.forEach((row) => {
      rows.push(pos)
      pos += row.nodeSize
    })
    for (let r = rows.length - 1; r >= 0; r--) {
      const row = at.table.child(r)
      if (at.col >= row.childCount || row.childCount === 1) continue
      let cellPos = rows[r] + 1
      for (let c = 0; c < at.col; c++) cellPos += row.child(c).nodeSize
      tr.delete(cellPos, cellPos + row.child(at.col).nodeSize)
    }
  }
  editor.view.dispatch(tr.scrollIntoView())
  editor.view.focus()
  return true
}

/** Tab in a table: the next cell (a new row after the last one); Shift+Tab: the one before. */
function moveCell(editor: Editor, dir: 1 | -1): boolean {
  const at = cellAt(editor.state)
  if (!at) return false
  const cells: number[] = []
  let rowPos = at.tablePos + 1
  at.table.forEach((row) => {
    let cellPos = rowPos + 1
    row.forEach((cell) => {
      cells.push(cellPos)
      cellPos += cell.nodeSize
    })
    rowPos += row.nodeSize
  })
  let index = 0
  for (let r = 0; r < at.row; r++) index += at.table.child(r).childCount
  index += at.col
  const target = index + dir
  if (target >= cells.length) return addRow(editor, true)
  if (target < 0) return true
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(cells[target] + 2))).scrollIntoView())
  return true
}

// ---------------------------------------------------------------- keyboard

export interface WordKeysOptions {
  /**
   * The style Enter gives the next paragraph after one in this style (a heading's "next" style; null for the document's
   * normal style), or undefined when the style says nothing and the new paragraph keeps the same one.
   */
  nextStyle: (style: string | null) => string | null | undefined
}

function listParagraph(state: EditorState): { node: PmNode; pos: number } | null {
  const p = paragraphsIn(state)[0]
  return p && p.node.attrs.numId ? p : null
}

export const WordKeys = Extension.create<WordKeysOptions>({
  name: 'wordKeys',
  priority: 1000,
  addOptions: () => ({ nextStyle: () => undefined }),
  addKeyboardShortcuts() {
    const editor = this.editor
    const options = this.options
    return {
      'Mod-Enter': () => insertWordPageBreak(editor),
      Tab: () => moveCell(editor, 1) || (listParagraph(editor.state) ? indent(editor, 1) || true : insertWordTab(editor)),
      'Shift-Tab': () => moveCell(editor, -1) || (listParagraph(editor.state) ? indent(editor, -1) || true : true),
      Enter: () => {
        const { state } = editor
        const list = listParagraph(state)
        // Enter on an empty list item ends the list, as in Word.
        if (list && list.node.content.size === 0 && state.selection.empty) {
          editor.view.dispatch(state.tr.setNodeMarkup(list.pos, null, { ...list.node.attrs, numId: null, ilvl: 0 }))
          return true
        }
        // At the end of a heading, the next paragraph takes the heading's "next" style (usually Normal).
        const $from = state.selection.$from
        const para = $from.parent
        if (para.type.name === 'wParagraph' && state.selection.empty && $from.parentOffset === para.content.size && para.content.size > 0) {
          const next = options.nextStyle(para.attrs.style as string | null)
          if (next !== undefined && next !== para.attrs.style) {
            const tr = state.tr.split($from.pos)
            // The new paragraph starts right after the old one closes.
            const at = $from.pos + 1
            tr.setNodeMarkup(at, null, { ...para.attrs, style: next, pPr: null, numId: null, ilvl: 0, align: null, indLeft: null, indHanging: null, indFirstLine: null, spacingLine: null, spacingRule: null, spacingBefore: null, spacingAfter: null })
            tr.setSelection(TextSelection.create(tr.doc, at + 1))
            editor.view.dispatch(tr.scrollIntoView())
            return true
          }
        }
        return false
      },
      Backspace: () => {
        // Backspace at the start of a list item takes its bullet or number off first.
        const { state } = editor
        const list = listParagraph(state)
        if (!list || !state.selection.empty || state.selection.$from.parentOffset !== 0) return false
        editor.view.dispatch(state.tr.setNodeMarkup(list.pos, null, { ...list.node.attrs, numId: null, ilvl: 0 }))
        return true
      }
    }
  }
})
