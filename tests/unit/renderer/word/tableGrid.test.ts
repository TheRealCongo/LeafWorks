// @vitest-environment jsdom
// Word tables on their grid (src/renderer/word/tableGrid.ts) and the table tools that use it (word/commands.ts): which
// grid columns each cell covers, merges down, and the row, column, merge, split and Tab edits keeping the grid whole.
import { describe, expect, it } from 'vitest'
import { Editor, type JSONContent } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import type { Node as PmNode } from '@tiptap/pm/model'
import { wordExtensions } from '@renderer/word/schema'
import { WordKeys, addColumn, addRow, deleteColumn, deleteRow, mergeWordCells, splitProblem, splitWordCell } from '@renderer/word/commands'
import { WordTableGrid, cellRange, gridOf, gridWidths, tableGrid, tableModel } from '@renderer/word/tableGrid'
import { WordPageMarks, setPageMarks } from '@renderer/word/pageMarks'
import { keepXml } from '@renderer/word/docx'

type Merge = 'restart' | 'continue' | null
const P = (t = ''): JSONContent => ({ type: 'wParagraph', content: t ? [{ type: 'text', text: t }] : [] })
const C = (t: string, span = 1, merge: Merge = null, tcPr: string | null = null): JSONContent => ({ type: 'wCell', attrs: { tcPr, span, merge }, content: [P(t)] })
const R = (...cells: JSONContent[]): JSONContent => ({ type: 'wRow', attrs: { lead: [] }, content: cells })
const T = (lead: string[], ...rows: JSONContent[]): JSONContent => ({ type: 'wTable', attrs: { lead, borders: true }, content: rows })
const grid = (...w: number[]): string => keepXml(`<w:tblGrid>${w.map((x) => `<w:gridCol w:w="${x}"/>`).join('')}</w:tblGrid>`)

function editorWith(table: JSONContent): Editor {
  return new Editor({ extensions: wordExtensions([WordKeys]), content: { type: 'doc', content: [table, P('after')] } })
}

const tableIn = (ed: Editor): PmNode => ed.state.doc.child(0)

/** The table as text: each row's cells as text[span](merge), rows on their own lines. */
function look(ed: Editor): string {
  const out: string[] = []
  tableIn(ed).forEach((row) => {
    const cells: string[] = []
    row.forEach((c) => cells.push(`${c.textContent || '_'}${c.attrs.span > 1 ? `[${c.attrs.span}]` : ''}${c.attrs.merge === 'restart' ? 'v' : c.attrs.merge === 'continue' ? '^' : ''}`))
    out.push(cells.join(' '))
  })
  return out.join('\n')
}

/** Puts the caret in the cell with this text. */
function caretIn(ed: Editor, text: string): void {
  let at = -1
  ed.state.doc.descendants((n, pos) => {
    if (at < 0 && n.type.name === 'wCell' && n.textContent === text) at = pos + 2
    return at < 0
  })
  expect(at).toBeGreaterThan(0)
  ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, at)))
}

/** Selects from the cell with one text to the cell with another. */
function selectCells(ed: Editor, from: string, to: string): void {
  const posOf = (text: string): number => {
    let at = -1
    ed.state.doc.descendants((n, pos) => {
      if (at < 0 && n.type.name === 'wCell' && n.textContent === text) at = pos + 2
      return at < 0
    })
    return at
  }
  ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, posOf(from), posOf(to))))
}

/** Presses Tab in the editor. */
const tab = (ed: Editor): boolean => !!ed.view.someProp('handleKeyDown', (f) => f(ed.view, new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })))

/** Every row covers the same grid columns as the grid has. */
function gridWhole(ed: Editor): void {
  const g = tableGrid(tableIn(ed))
  for (const row of g.rows) expect(row[row.length - 1].col + row[row.length - 1].span).toBe(g.cols)
  expect(gridWidths(tableModel(tableIn(ed)))).toHaveLength(g.cols)
}

describe('the grid', () => {
  it('maps the grid columns each cell covers and the rows a merge down covers', () => {
    const g = gridOf([
      { before: 0, cells: [{ span: 2, merge: null }, { span: 1, merge: 'restart' }] },
      { before: 1, cells: [{ span: 1, merge: null }, { span: 1, merge: 'continue' }] },
      { before: 0, cells: [{ span: 1, merge: null }, { span: 1, merge: null }, { span: 1, merge: 'continue' }] }
    ])
    expect(g.cols).toBe(3)
    expect(g.rows[1].map((s) => s.col)).toEqual([1, 2])
    expect(g.at(0, 1)).toMatchObject({ index: 0, col: 0, span: 2 })
    expect(g.down(g.rows[0][1])).toBe(3)
    expect(g.top(g.rows[2][2])).toBe(g.rows[0][1])
    // A continue cell under an unmerged cell joins nothing.
    const lone = gridOf([{ before: 0, cells: [{ span: 1, merge: null }] }, { before: 0, cells: [{ span: 1, merge: 'continue' }] }])
    expect(lone.joinsAbove(lone.rows[1][0])).toBe(false)
  })
})

describe('rows and columns beside merged cells', () => {
  it('a row inserted beside a cell merged across gets the same span, and one inside a merge down continues it', () => {
    const ed = editorWith(T([grid(1000, 1000, 1000)], R(C('a', 2), C('b', 1, 'restart')), R(C('c'), C('d'), C('', 1, 'continue'))))
    caretIn(ed, 'a')
    expect(addRow(ed, true)).toBe(true)
    expect(look(ed)).toBe('a[2] bv\n_[2] _^\nc d _^')
    gridWhole(ed)
  })

  it('a row below a cell merged down goes below its last row', () => {
    const ed = editorWith(T([], R(C('a', 1, 'restart'), C('b')), R(C('', 1, 'continue'), C('c')), R(C('x'), C('y'))))
    caretIn(ed, 'a')
    addRow(ed, true)
    expect(look(ed)).toBe('av b\n_^ c\n_ _\nx y')
  })

  it('inserts a column at its grid place: a cell merged across the line widens, the grid gets a column there', () => {
    const ed = editorWith(T([grid(1000, 2000, 3000)], R(C('a'), C('b'), C('c')), R(C('wide', 2), C('z'))))
    caretIn(ed, 'a')
    addColumn(ed, true)
    expect(look(ed)).toBe('a _ b c\nwide[3] z')
    expect(gridWidths(tableModel(tableIn(ed)))).toEqual([1000, 1000, 2000, 3000])
    gridWhole(ed)
    // Its tcW is dropped, so the writer sizes it from the grid.
    caretIn(ed, 'c')
    addColumn(ed, false)
    expect(look(ed)).toBe('a _ b _ c\nwide[3] _ z')
    gridWhole(ed)
  })

  it('deleting a column under a cell merged across narrows the merged cell and keeps the grid valid', () => {
    const ed = editorWith(T([grid(1000, 2000, 3000)], R(C('a'), C('b'), C('c')), R(C('wide', 2), C('z'))))
    caretIn(ed, 'b')
    expect(deleteColumn(ed)).toBe(true)
    expect(look(ed)).toBe('a c\nwide z')
    expect(gridWidths(tableModel(tableIn(ed)))).toEqual([1000, 3000])
    gridWhole(ed)
    // Deleting the merged cell's columns takes the columns it covers from every row.
    const ed2 = editorWith(T([grid(1000, 2000, 3000)], R(C('a'), C('b'), C('c')), R(C('wide', 2), C('z'))))
    caretIn(ed2, 'wide')
    deleteColumn(ed2)
    expect(look(ed2)).toBe('c\nz')
    gridWhole(ed2)
  })

  it('deleting the first row of a merge down moves its text into the row that goes on', () => {
    const ed = editorWith(T([], R(C('a'), C('m', 1, 'restart')), R(C('b'), C('', 1, 'continue')), R(C('c'), C('', 1, 'continue'))))
    caretIn(ed, 'a')
    deleteRow(ed)
    expect(look(ed)).toBe('b mv\nc _^')
    // A cell merged down deletes every row it covers.
    caretIn(ed, 'm')
    deleteRow(ed)
    expect(ed.state.doc.child(0).type.name).toBe('wParagraph')
  })
})

describe('merge and split', () => {
  it('merges a selection across and down, keeping every cell’s text in reading order', () => {
    const ed = editorWith(T([grid(1000, 1000, 1000)], R(C('a'), C('b'), C('c')), R(C('d'), C(''), C('f')), R(C('g'), C('h'), C('i'))))
    selectCells(ed, 'a', '')
    expect(cellRange(ed.state)?.rect).toEqual({ r0: 0, r1: 2, c0: 0, c1: 2 })
    expect(mergeWordCells(ed)).toBe(true)
    expect(look(ed)).toBe('abd[2]v c\n_[2]^ f\ng h i')
    const merged = tableIn(ed).child(0).child(0)
    expect(merged.childCount).toBe(3)
    gridWhole(ed)
    // One cell selected: nothing to merge.
    caretIn(ed, 'f')
    expect(mergeWordCells(ed)).toBe(false)
  })

  it('a selection that cuts a merged cell grows to take all of it', () => {
    const ed = editorWith(T([], R(C('a'), C('m', 1, 'restart')), R(C('b'), C('', 1, 'continue'))))
    selectCells(ed, 'a', 'm')
    expect(cellRange(ed.state)?.rect).toEqual({ r0: 0, r1: 2, c0: 0, c1: 2 })
  })

  it('splits a cell into columns: the cut splits its grid column, the cells above and below widen', () => {
    const ed = editorWith(T([grid(2000, 2000)], R(C('a'), C('b')), R(C('c'), C('d'))))
    caretIn(ed, 'a')
    expect(splitWordCell(ed, 2, 1)).toBe(true)
    expect(look(ed)).toBe('a _ b\nc[2] d')
    expect(gridWidths(tableModel(tableIn(ed)))).toEqual([1000, 1000, 2000])
    gridWhole(ed)
  })

  it('splits a cell into rows: new rows below, the row’s other cells merged down through them', () => {
    const ed = editorWith(T([], R(C('a'), C('b')), R(C('c'), C('d'))))
    caretIn(ed, 'a')
    splitWordCell(ed, 1, 3)
    expect(look(ed)).toBe('a bv\n_ _^\n_ _^\nc d')
  })

  it('splits a cell merged down into groups that divide its rows, and says why another number does not', () => {
    const ed = editorWith(T([], R(C('m', 1, 'restart'), C('a')), R(C('', 1, 'continue'), C('b')), R(C('', 1, 'continue'), C('c')), R(C('', 1, 'continue'), C('d'))))
    caretIn(ed, 'm')
    expect(splitProblem(ed.state, 3)).toMatch(/merged over 4 rows/)
    expect(splitWordCell(ed, 1, 3)).toBe(false)
    expect(splitProblem(ed.state, 2)).toBeNull()
    splitWordCell(ed, 1, 2)
    expect(look(ed)).toBe('mv a\n_^ b\n_v c\n_^ d')
    // Split into its rows: no merge left; then into two columns as well.
    caretIn(ed, 'm')
    splitWordCell(ed, 2, 2)
    expect(look(ed)).toBe('m _ a\n_ _ b\n_[2]v c\n_[2]^ d')
    gridWhole(ed)
  })
})

describe('drawing merges in the editor', () => {
  it('draws a merge down as a rowspan, ends it above a row that starts a sheet, and marks selected cells', () => {
    const ed = new Editor({ extensions: wordExtensions([WordTableGrid, WordPageMarks]), content: { type: 'doc', content: [T([], R(C('a'), C('m', 1, 'restart')), R(C('b'), C('', 1, 'continue')), R(C('c'), C('', 1, 'continue'))), P('after')] } })
    const tds = (): HTMLTableCellElement[] => Array.from(ed.view.dom.querySelectorAll('td'))
    expect(tds()[1].rowSpan).toBe(3)
    expect(tds()[1].dataset.wrows).toBe('3')
    expect(tds()[3].className).toBe('lw-wcont')
    // Print Layout: a sheet starts at the second row.
    setPageMarks(ed.view, [{ wpi: 2, offset: 0, page: 2, row: 1 }], 'print')
    expect(tds()[1].rowSpan).toBe(1)
    expect(tds()[3].className).toBe('lw-wcont lw-wcont-sheet')
    expect(tds()[3].rowSpan).toBe(2)
    expect(tds()[3].getAttribute('contenteditable')).toBe('false')
    expect(tds()[5].className).toBe('lw-wcont')
    selectCells(ed, 'a', 'b')
    expect(tds().filter((td) => td.classList.contains('lw-wcell-sel'))).toHaveLength(2)
  })
})

describe('Tab', () => {
  it('moves over a cell merged down once', () => {
    const ed = editorWith(T([], R(C('a'), C('m', 1, 'restart')), R(C('b'), C('', 1, 'continue'))))
    caretIn(ed, 'm')
    tab(ed)
    expect(ed.state.selection.$from.parent.textContent).toBe('b')
    tab(ed)
    // From the last cell shown, Tab adds a row.
    expect(look(ed)).toBe('a mv\nb _^\n_ _')
  })
})
