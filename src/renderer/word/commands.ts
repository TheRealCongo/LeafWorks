/**
 * What the Word bar does to the Word editor, and the Word keyboard. Each change is one editor transaction, so one undo
 * step. Character formatting goes on the selected words (or the next words typed when nothing is selected); paragraph
 * formatting on every paragraph the selection touches.
 */
import { Extension, type Editor } from '@tiptap/core'
import { Plugin, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { closeHistory } from '@tiptap/pm/history'
import type { Node as PmNode, MarkType } from '@tiptap/pm/model'
import {
  cellOf, cellRange, deleteColumns, deleteRows, gridOfModel, insertColumn, insertRow, mergeCells, normalizeMerges, splitCell, tableGrid, tableModel, tableNode, whyNoSplit,
  type CellTarget, type Slot, type TableModel
} from './tableGrid'
import { hasMarkOrSection, splitParaProps } from './docx'
import { trackedInsertNode } from './track'

/**
 * The paragraphs the selection touches, with their positions. A selection that ends at the very start of a paragraph
 * (Shift+Down from a line's start) doesn't touch that one, as in Word.
 */
export function paragraphsIn(state: EditorState): { node: PmNode; pos: number }[] {
  const out: { node: PmNode; pos: number }[] = []
  const { from, to, empty, $to } = state.selection
  const end = !empty && $to.parent.type.name === 'wParagraph' && $to.parentOffset === 0 ? to - 1 : to
  state.doc.nodesBetween(from, Math.max(end, from), (node, pos) => {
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

/** The style of each paragraph the selection touches (null: the default style), each style once. */
export const selectedParagraphStyles = (state: EditorState): (string | null)[] => [...new Set(paragraphsIn(state).map(({ node }) => (node.attrs.style as string | null) ?? null))]

/** `focus` false leaves the keyboard where it is (a style picked with the keys in the bar's list keeps the list). */
function setParaAttrs(editor: Editor, attrs: (p: PmNode) => Record<string, unknown> | null, focus = true): boolean {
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
  if (focus) editor.view.focus()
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

export const setParagraphStyle = (editor: Editor, style: string | null, focus = true): boolean => setParaAttrs(editor, () => ({ style }), focus)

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

/** A node put in at the selection while Track changes is on (the selection marked deleted); false when it is off. */
function trackedInsert(editor: Editor, node: PmNode): boolean {
  if (!trackedInsertNode(editor.view, node)) return false
  editor.view.focus()
  return true
}

/** A page break where the caret is (Ctrl+Enter): what follows starts on a new page. */
export function insertWordPageBreak(editor: Editor): boolean {
  return trackedInsert(editor, editor.schema.nodes.wPageBreak.create()) || editor.chain().focus().insertContent({ type: 'wPageBreak' }).run()
}

export function insertWordTab(editor: Editor): boolean {
  return trackedInsert(editor, editor.schema.nodes.wTab.create()) || editor.chain().focus().insertContent({ type: 'wTab' }).run()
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
  return trackedInsert(editor, editor.schema.nodes.wImage.create({ ref: null, ...attrs })) || editor.chain().focus().insertContent({ type: 'wImage', attrs: { ref: null, ...attrs } }).run()
}

// ---------------------------------------------------------------- tables

/** The table cell around the caret. */
const cellAt = (state: EditorState): ReturnType<typeof cellOf> => cellOf(state.selection.$from)

export const inTable = (state: EditorState): boolean => !!cellAt(state)

/** Whether the selection runs over two or more cells of a table (Merge cells has something to merge). */
export const canMergeCells = (state: EditorState): boolean => !!cellRange(state)

/** Where the cell covering `target` starts (the first cell of its merge down), in a table at `tablePos`. */
function cellStart(table: PmNode, tablePos: number, target: CellTarget): number {
  const g = tableGrid(table)
  const row = Math.max(0, Math.min(target.row, g.rows.length - 1))
  const s = g.top(g.at(row, target.col) ?? g.rows[row][g.rows[row].length - 1])
  let pos = tablePos + 2
  for (let r = 0; r < s.row; r++) pos += table.child(r).nodeSize
  for (let c = 0; c < s.index; c++) pos += table.child(s.row).child(c).nodeSize
  return pos
}

/**
 * One table edit as one transaction: the edit changes a plain copy of the caret's table (tableGrid.ts), which replaces
 * the table, with the caret in the cell the edit names; or the edit says the whole table goes.
 */
function editTable(editor: Editor, edit: (m: TableModel, s: Slot) => CellTarget | 'table' | false): boolean {
  const { state } = editor
  const at = cellAt(state)
  if (!at) return false
  const m = tableModel(at.table)
  const s = gridOfModel(m).rows[at.row]?.[at.col]
  if (!s) return false
  const done = edit(m, s)
  if (done === false) return false
  const end = at.tablePos + at.table.nodeSize
  const tr = state.tr
  if (done === 'table') tr.delete(at.tablePos, end)
  else {
    normalizeMerges(m)
    const table = tableNode(state.schema, m)
    tr.replaceWith(at.tablePos, end, table)
    tr.setSelection(TextSelection.near(tr.doc.resolve(cellStart(table, at.tablePos, done) + 1)))
  }
  // Its own undo step, as in Word, however soon it follows the last table edit.
  closeHistory(tr)
  editor.view.dispatch(tr.scrollIntoView())
  editor.view.focus()
  return true
}

/** Adds a row above or below the caret's (below the last row of a cell merged down), the caret in its cell. */
export const addRow = (editor: Editor, below: boolean): boolean => editTable(editor, (m, s) => insertRow(m, s, below))

/** Adds a grid column left or right of the caret's cell in every row. */
export const addColumn = (editor: Editor, right: boolean): boolean => editTable(editor, (m, s) => insertColumn(m, s, right))

/** Deletes the caret's row (every row of a cell merged down; the table, when they are all its rows). */
export const deleteRow = (editor: Editor): boolean => editTable(editor, deleteRows)

/** Deletes the caret cell's grid columns (the table, when they are all its columns). */
export const deleteColumn = (editor: Editor): boolean => editTable(editor, deleteColumns)

/** Merges the selected cells into one; false when the selection doesn't run over two or more cells. */
export function mergeWordCells(editor: Editor): boolean {
  const range = cellRange(editor.state)
  return !!range && editTable(editor, (m) => mergeCells(m, range.rect))
}

/** Splits the caret's cell into columns and rows. */
export const splitWordCell = (editor: Editor, cols: number, rows: number): boolean => editTable(editor, (m, s) => splitCell(m, s, cols, rows))

/** Why the caret's cell can't be split into `rows` rows, or null. */
export function splitProblem(state: EditorState, rows: number): string | null {
  const at = cellAt(state)
  if (!at) return null
  const g = tableGrid(at.table)
  return whyNoSplit(g, g.rows[at.row][at.col], rows)
}

/** Tab in a table: the next cell (a new row after the last one); Shift+Tab: the one before. A merged cell counts once. */
function moveCell(editor: Editor, dir: 1 | -1): boolean {
  const at = cellAt(editor.state)
  if (!at) return false
  const g = tableGrid(at.table)
  const order = g.rows.flat().filter((s) => !g.joinsAbove(s))
  const here = g.top(g.rows[at.row][at.col])
  const target = order.findIndex((s) => s.row === here.row && s.index === here.index) + dir
  if (target >= order.length) return addRow(editor, true)
  if (target < 0) return true
  const t = order[target]
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(cellStart(at.table, at.tablePos, { row: t.row, col: t.col }) + 1))).scrollIntoView())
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

/**
 * Takes the page's selection into the editor when they differ. The browser reports a selection change (Shift+Arrow,
 * an arrow key, a click) a moment after the key that made it, and the editor reads it only then, so a key pressed
 * right after (Backspace, Enter, typing) would act on the selection before it. Run before any key is handled.
 */
function readPageSelection(view: EditorView): void {
  const sel = view.state.selection
  const page = (view.root as Document).getSelection?.()
  if (!(sel instanceof TextSelection) || !page?.anchorNode || !page.focusNode) return
  if (!view.dom.contains(page.anchorNode) || !view.dom.contains(page.focusNode)) return
  try {
    const anchor = view.posAtDOM(page.anchorNode, page.anchorOffset)
    const head = view.posAtDOM(page.focusNode, page.focusOffset)
    if (anchor === sel.anchor && head === sel.head) return
    const doc = view.state.doc
    view.dispatch(view.state.tr.setSelection(TextSelection.between(doc.resolve(anchor), doc.resolve(head))).setMeta('addToHistory', false))
  } catch {
    // A point the editor can't place (inside a drawn widget): it reads the selection itself as before.
  }
}

/**
 * After a paragraph is split (Enter), both halves have the same kept properties. The paragraph's mark, with its tracked
 * change and the section break it may end, now ends the second half, so the first half gets its properties without
 * them: otherwise the file would have the section break twice, and the change on two marks. Only the paragraphs where
 * the document changed are looked at.
 */
function splitParagraphs(trs: readonly Transaction[], after: EditorState): Transaction | null {
  if (!trs.some((t) => t.docChanged)) return null
  const maps = trs.flatMap((t) => t.mapping.maps)
  const size = after.doc.content.size
  const firsts = new Set<number>()
  maps.forEach((m, i) =>
    m.forEach((_a, _b, start, end) => {
      let from = start
      let to = end
      for (let k = i + 1; k < maps.length; k++) {
        from = maps[k].map(from, -1)
        to = maps[k].map(to, 1)
      }
      after.doc.nodesBetween(Math.max(0, from - 1), Math.min(size, to + 1), (n, pos, parent, index) => {
        if (n.type.name !== 'wParagraph') return true
        const next = parent && index + 1 < parent.childCount ? parent.child(index + 1) : null
        if (next?.type.name === 'wParagraph' && n.attrs.pPr && next.attrs.pPr === n.attrs.pPr && hasMarkOrSection(n.attrs.pPr as string)) firsts.add(pos)
        const prev = parent && index > 0 ? parent.child(index - 1) : null
        if (prev?.type.name === 'wParagraph' && n.attrs.pPr && prev.attrs.pPr === n.attrs.pPr && hasMarkOrSection(n.attrs.pPr as string)) firsts.add(pos - prev.nodeSize)
        return false
      })
    })
  )
  if (!firsts.size) return null
  const tr = after.tr
  for (const pos of firsts) {
    const p = tr.doc.nodeAt(pos)!
    tr.setNodeMarkup(pos, undefined, { ...p.attrs, pPr: splitParaProps(p.attrs.pPr as string).first })
  }
  return tr
}

function listParagraph(state: EditorState): { node: PmNode; pos: number } | null {
  const p = paragraphsIn(state)[0]
  return p && p.node.attrs.numId ? p : null
}

export const WordKeys = Extension.create<WordKeysOptions>({
  name: 'wordKeys',
  priority: 1000,
  addOptions: () => ({ nextStyle: () => undefined }),
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            keydown(view, event) {
              if (!event.isComposing && event.keyCode !== 229) readPageSelection(view)
              return false
            }
          }
        },
        appendTransaction: (trs, _before, after) => splitParagraphs(trs, after)
      })
    ]
  },
  addKeyboardShortcuts() {
    const editor = this.editor
    const options = this.options
    return {
      'Mod-Enter': () => insertWordPageBreak(editor),
      // A line break over a selection while Track changes is on; otherwise the usual line break.
      'Shift-Enter': () => trackedInsert(editor, editor.schema.nodes.hardBreak.create()),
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
            // The new paragraph starts right after the old one closes. It takes the paragraph's mark (its tracked
            // change and the section break it may end), and none of the heading's other properties.
            const at = $from.pos + 1
            const cut = hasMarkOrSection(para.attrs.pPr as string | null) ? splitParaProps(para.attrs.pPr as string) : null
            if (cut) tr.setNodeMarkup($from.before(), null, { ...para.attrs, pPr: cut.first })
            tr.setNodeMarkup(at, null, { ...para.attrs, style: next, pPr: cut?.rest ?? null, numId: null, ilvl: 0, align: null, indLeft: null, indHanging: null, indFirstLine: null, spacingLine: null, spacingRule: null, spacingBefore: null, spacingAfter: null })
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
