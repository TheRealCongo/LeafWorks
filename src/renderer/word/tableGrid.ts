/**
 * Word tables as a grid. Word keeps a table as rows of cells over one grid of columns (w:tblGrid): a cell merged
 * across covers several grid columns (w:gridSpan), a row may leave columns out at its start (w:gridBefore), and a cell
 * merged down is a chain of cells, one per row, the first marked restart and the others continue (w:vMerge). This file
 * maps which grid columns each cell covers and which cells a merge down joins, and makes the table edits on that map:
 * insert and delete rows and columns, merge and split cells. An edit works on a plain copy of the table (its rows and
 * cells) and the caller puts the rebuilt table back in one transaction, so one undo step. A cell whose columns change
 * loses its kept width (w:tcW): the writer (docx.ts) gives it the width of its grid columns. WordTableGrid draws the
 * merges in the editor (rowspans) and marks the cells a selection runs over.
 */
import { Extension } from '@tiptap/core'
import type { Node as PmNode, ResolvedPos, Schema } from '@tiptap/pm/model'
import { Plugin, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { keepXml, keptElement, wAttr, wChild } from './docx'
import { sheetRows } from './pageMarks'

export type Merge = 'restart' | 'continue' | null

/** A cell on the grid: its row, its index in the row, the first grid column it covers and how many it covers. */
export interface Slot {
  row: number
  index: number
  col: number
  span: number
  merge: Merge
}

export interface Grid {
  rows: Slot[][]
  /** Grid columns: as many as the widest row covers. */
  cols: number
  /** The cell covering grid column `col` in row `row`, or null. */
  at(row: number, col: number): Slot | null
  /** Whether the cell continues the merge down of the cell above it (same columns, the one above merged too). */
  joinsAbove(s: Slot): boolean
  /** The first cell of the merge down `s` is in (`s` itself when it is in none). */
  top(s: Slot): Slot
  /** How many rows the merge down covers from `s` on (1 when the cell below doesn't continue it). */
  down(s: Slot): number
}

export interface GridRow {
  before: number
  cells: { span: number; merge: Merge }[]
}

export function gridOf(rows: GridRow[]): Grid {
  const slots: Slot[][] = rows.map((r, row) => {
    let col = r.before
    return r.cells.map((c, index) => {
      const span = Math.max(1, Math.floor(Number(c.span)) || 1)
      const s = { row, index, col, span, merge: c.merge ?? null }
      col += span
      return s
    })
  })
  const cols = Math.max(1, ...slots.map((r, i) => (r.length ? r[r.length - 1].col + r[r.length - 1].span : rows[i].before)))
  const at = (row: number, col: number): Slot | null => slots[row]?.find((s) => s.col <= col && col < s.col + s.span) ?? null
  const joinsAbove = (s: Slot): boolean => {
    if (s.merge !== 'continue' || s.row === 0) return false
    const a = at(s.row - 1, s.col)
    return !!a && a.merge !== null && a.col === s.col && a.span === s.span
  }
  const top = (s: Slot): Slot => {
    let t = s
    while (joinsAbove(t)) t = at(t.row - 1, t.col)!
    return t
  }
  const down = (s: Slot): number => {
    let n = 1
    for (let r = s.row + 1; r < slots.length; r++) {
      const b = at(r, s.col)
      if (!b || !joinsAbove(b)) break
      n++
    }
    return n
  }
  return { rows: slots, cols, at, joinsAbove, top, down }
}

// ---------------------------------------------------------------- the table as rows and cells

/** `before` and `trail` are kept elements that sit between cells or rows in the file (docx.ts readTable). */
export interface CellModel {
  tcPr: string | null
  span: number
  merge: Merge
  blocks: PmNode[]
  before?: string[]
}
export interface RowModel {
  lead: string[]
  cells: CellModel[]
  before?: string[]
  trail?: string[]
}
export interface TableModel {
  attrs: Record<string, unknown>
  rows: RowModel[]
}

/** The kept element of this name among a table's or row's kept elements (w:tblGrid, w:trPr). */
const leadOf = (lead: string[], local: string): { ref: string; el: Element } | null => {
  for (const ref of lead) {
    const el = keptElement(ref)
    if (el?.localName === local) return { ref, el }
  }
  return null
}

/** The grid columns a row leaves out at its start (w:gridBefore in its w:trPr). */
export function gridBefore(lead: string[] | undefined): number {
  const trPr = leadOf(lead ?? [], 'trPr')?.el
  const n = Number(wAttr(wChild(trPr, 'gridBefore'), 'val'))
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

export function tableModel(table: PmNode): TableModel {
  const rows: RowModel[] = []
  table.forEach((row) => {
    const cells: CellModel[] = []
    row.forEach((cell) => {
      const blocks: PmNode[] = []
      cell.forEach((b) => blocks.push(b))
      cells.push({ tcPr: (cell.attrs.tcPr as string | null) ?? null, span: Number(cell.attrs.span) || 1, merge: (cell.attrs.merge as Merge) ?? null, blocks, before: [...((cell.attrs.before as string[] | undefined) ?? [])] })
    })
    rows.push({ lead: [...((row.attrs.lead as string[] | undefined) ?? [])], cells, before: [...((row.attrs.before as string[] | undefined) ?? [])], trail: [...((row.attrs.trail as string[] | undefined) ?? [])] })
  })
  return { attrs: { ...table.attrs, lead: [...((table.attrs.lead as string[] | undefined) ?? [])], trail: [...((table.attrs.trail as string[] | undefined) ?? [])] }, rows }
}

export function tableNode(schema: Schema, m: TableModel): PmNode {
  const { wTable, wRow, wCell, wParagraph } = schema.nodes
  return wTable.create(
    m.attrs,
    m.rows.map((r) =>
      wRow.create({ lead: r.lead, before: r.before ?? [], trail: r.trail ?? [] }, r.cells.map((c) => wCell.create({ tcPr: c.tcPr, span: c.span, merge: c.merge, before: c.before ?? [] }, c.blocks.length ? c.blocks : [wParagraph.create()])))
    )
  )
}

/**
 * A row or cell that goes hands its kept elements on (they belong to the file, not to it): those before it go
 * before what follows it, or, when nothing does, first among those after the last row or cell. Callers going through
 * several hand them on from the last to the first, so they keep their order.
 */
function handOn(kept: string[] | undefined, next: { before?: string[] } | undefined, end: string[]): void {
  if (!kept?.length) return
  if (next) next.before = [...kept, ...(next.before ?? [])]
  else end.unshift(...kept)
}

export const gridOfModel = (m: TableModel): Grid => gridOf(m.rows.map((r) => ({ before: gridBefore(r.lead), cells: r.cells })))

/** The table's node as a grid (its rows' w:gridBefore read from their kept w:trPr). */
export const tableGrid = (table: PmNode): Grid => {
  const rows: GridRow[] = []
  table.forEach((row) => {
    const cells: GridRow['cells'] = []
    row.forEach((c) => cells.push({ span: Number(c.attrs.span) || 1, merge: (c.attrs.merge as Merge) ?? null }))
    rows.push({ before: gridBefore(row.attrs.lead as string[] | undefined), cells })
  })
  return gridOf(rows)
}

/** Twips of text width a table without a w:tblGrid spreads over (the writer's default). */
const DEFAULT_TABLE_WIDTH = 9360

/** The grid columns' widths in twips, from the table's w:tblGrid (equal shares when it has none). */
export function gridWidths(m: TableModel, cols = gridOfModel(m).cols): number[] {
  const grid = leadOf(m.attrs.lead as string[], 'tblGrid')?.el
  const have = grid ? Array.from(grid.children).filter((e) => e.localName === 'gridCol').map((e) => Number(wAttr(e, 'w')) || 0) : []
  if (!have.length) return Array.from({ length: cols }, () => Math.floor(DEFAULT_TABLE_WIDTH / cols))
  const out = have.slice(0, cols)
  while (out.length < cols) out.push(out[out.length - 1] || 1440)
  return out
}

/** Sets the table's w:tblGrid to these widths (a new one after w:tblPr when it had none). */
export function setGridWidths(m: TableModel, widths: number[]): void {
  const lead = m.attrs.lead as string[]
  const ref = keepXml(`<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${Math.max(1, Math.round(w))}"/>`).join('')}</w:tblGrid>`)
  const had = leadOf(lead, 'tblGrid')
  if (had) lead[lead.indexOf(had.ref)] = ref
  else {
    const tblPr = leadOf(lead, 'tblPr')
    lead.splice(tblPr ? lead.indexOf(tblPr.ref) + 1 : 0, 0, ref)
  }
}

/** A cell's kept w:tcPr without its width, for a cell whose columns changed: the writer sizes it from the grid. */
export function unsized(tcPr: string | null): string | null {
  const el = keptElement(tcPr)
  const w = wChild(el, 'tcW')
  if (!el || !w) return tcPr
  const copy = el.cloneNode(true) as Element
  copy.removeChild(Array.from(copy.children).find((c) => c.localName === 'tcW')!)
  return keepXml(new XMLSerializer().serializeToString(copy))
}

const isEmptyCell = (c: CellModel): boolean => c.blocks.length === 0 || (c.blocks.length === 1 && c.blocks[0].type.name === 'wParagraph' && c.blocks[0].content.size === 0)

/** A new row's kept elements: the row properties of the row it copies (height, header row, w:gridBefore). */
const rowLeadCopy = (lead: string[]): string[] => lead.filter((ref) => ['trPr', 'tblPrEx'].includes(keptElement(ref)?.localName ?? ''))

/**
 * Merges down stay well formed after an edit: a continue cell with nothing above to continue starts the merge, and a
 * merge that covers one row is no merge.
 */
export function normalizeMerges(m: TableModel): void {
  for (let pass = 0; pass < 2; pass++) {
    const g = gridOfModel(m)
    for (const row of g.rows) {
      for (const s of row) {
        const cell = m.rows[s.row].cells[s.index]
        if (cell.merge === 'continue' && !g.joinsAbove(s)) cell.merge = 'restart'
        else if (cell.merge === 'restart' && g.down(s) === 1) cell.merge = null
      }
    }
  }
}

/** Where the caret goes after an edit: the cell covering grid column `col` in row `row`. */
export interface CellTarget {
  row: number
  col: number
}

/** The rows and columns a cell's merge covers: rows `r0` to `r1` and columns `c0` to `c1`, the ends not included. */
export interface CellRect {
  r0: number
  r1: number
  c0: number
  c1: number
}

export function regionOf(g: Grid, s: Slot): CellRect {
  const t = g.top(s)
  return { r0: t.row, r1: t.row + g.down(t), c0: t.col, c1: t.col + t.span }
}

/** The table cell a position is in: the table, the row and the cell's index in it, with the table's position. */
export function cellOf($pos: ResolvedPos): { table: PmNode; tablePos: number; row: number; col: number } | null {
  for (let d = $pos.depth; d > 0; d--) {
    if ($pos.node(d).type.name === 'wCell' && d >= 2) return { table: $pos.node(d - 2), tablePos: $pos.before(d - 2), row: $pos.index(d - 2), col: $pos.index(d - 1) }
  }
  return null
}

/**
 * The cells the selection runs over when it runs from one cell into another of the same table: the rectangle between
 * them, grown so it cuts no merged cell in two. Null when the selection is in one cell.
 */
export function cellRange(state: EditorState): { table: PmNode; tablePos: number; rect: CellRect } | null {
  const a = cellOf(state.selection.$anchor)
  const h = cellOf(state.selection.$head)
  if (!a || !h || a.tablePos !== h.tablePos || (a.row === h.row && a.col === h.col)) return null
  const g = tableGrid(a.table)
  const ra = regionOf(g, g.rows[a.row][a.col])
  const rh = regionOf(g, g.rows[h.row][h.col])
  const rect = expandRect(g, { r0: Math.min(ra.r0, rh.r0), r1: Math.max(ra.r1, rh.r1), c0: Math.min(ra.c0, rh.c0), c1: Math.max(ra.c1, rh.c1) })
  return { table: a.table, tablePos: a.tablePos, rect }
}

/** The smallest rectangle around `rect` that cuts no cell or merge in two. */
export function expandRect(g: Grid, rect: CellRect): CellRect {
  const r = { ...rect }
  for (let grown = true; grown; ) {
    grown = false
    for (let row = r.r0; row < r.r1; row++) {
      for (const s of g.rows[row] ?? []) {
        if (s.col + s.span <= r.c0 || s.col >= r.c1) continue
        const e = regionOf(g, s)
        if (e.r0 < r.r0 || e.r1 > r.r1 || e.c0 < r.c0 || e.c1 > r.c1) {
          r.r0 = Math.min(r.r0, e.r0)
          r.r1 = Math.max(r.r1, e.r1)
          r.c0 = Math.min(r.c0, e.c0)
          r.c1 = Math.max(r.c1, e.c1)
          grown = true
        }
      }
    }
  }
  return r
}

// ---------------------------------------------------------------- edits

/**
 * A row above or below the cell's (below the last row its merge covers), cut as the row it sits next to. A merge
 * down that the new row falls inside goes on through it.
 */
export function insertRow(m: TableModel, s: Slot, below: boolean): CellTarget {
  const g = gridOfModel(m)
  const reg = regionOf(g, s)
  const ref = below ? reg.r1 - 1 : reg.r0
  const cells = g.rows[ref].map((x): CellModel => {
    const next = below ? g.at(ref + 1, x.col) : null
    const through = below ? !!next && next.col === x.col && g.joinsAbove(next) : g.joinsAbove(x)
    const from = m.rows[ref].cells[x.index]
    return { tcPr: from.tcPr, span: x.span, merge: through ? 'continue' : null, blocks: [] }
  })
  const at = below ? ref + 1 : ref
  m.rows.splice(at, 0, { lead: rowLeadCopy(m.rows[ref].lead), cells })
  return { row: at, col: s.col }
}

/** A grid column left or right of the cell's columns, as wide as the column next to it. A cell merged across it widens. */
export function insertColumn(m: TableModel, s: Slot, right: boolean): CellTarget {
  const g = gridOfModel(m)
  const widths = gridWidths(m, g.cols)
  const at = right ? s.col + s.span : s.col
  const width = widths[right ? at - 1 : at] ?? 1440
  g.rows.forEach((slots, row) => {
    const cells = m.rows[row].cells
    const inside = slots.find((x) => x.col < at && at < x.col + x.span)
    if (inside) {
      const c = cells[inside.index]
      c.span += 1
      c.tcPr = unsized(c.tcPr)
      return
    }
    const end = slots.length ? slots[slots.length - 1].col + slots[slots.length - 1].span : 0
    if (end < at) return
    const k = slots.findIndex((x) => x.col >= at)
    const index = k < 0 ? cells.length : k
    // The new cell takes the formatting and the merge down of the cell beside it.
    const beside = slots[right ? index - 1 : index] ?? slots[index - 1] ?? slots[index]
    const near = beside ? cells[beside.index] : null
    cells.splice(index, 0, { tcPr: near ? unsized(near.tcPr) : null, span: 1, merge: near?.merge ?? null, blocks: [] })
  })
  widths.splice(at, 0, width)
  setGridWidths(m, widths)
  return { row: s.row, col: right ? s.col : s.col + 1 }
}

/** Deletes the rows the cell's merge covers. A merge down that starts in them goes on in the row after, with its text. */
export function deleteRows(m: TableModel, s: Slot): CellTarget | 'table' {
  const g = gridOfModel(m)
  const reg = regionOf(g, s)
  if (reg.r1 - reg.r0 >= m.rows.length) return 'table'
  if (reg.r1 < m.rows.length) {
    for (const x of g.rows[reg.r1]) {
      if (!g.joinsAbove(x)) continue
      const t = g.top(x)
      if (t.row < reg.r0) continue
      // Its first cell is deleted: the text moves down into the cell that goes on.
      const from = m.rows[t.row].cells[t.index]
      if (!isEmptyCell(from)) m.rows[reg.r1].cells[x.index].blocks = from.blocks
    }
  }
  // What sat between the deleted rows and the ones before them stays in the table.
  const gone = m.rows.splice(reg.r0, reg.r1 - reg.r0)
  handOn(gone.flatMap((r) => r.before ?? []), m.rows[reg.r0], (m.attrs.trail ??= []) as string[])
  return { row: Math.min(reg.r0, m.rows.length - 1), col: s.col }
}

/** Deletes the grid columns the cell covers. A cell merged across them gets narrower; a row left with no cells goes. */
export function deleteColumns(m: TableModel, s: Slot): CellTarget | 'table' {
  const g = gridOfModel(m)
  const c0 = s.col
  const c1 = s.col + s.span
  if (c0 === 0 && c1 >= g.cols) return 'table'
  g.rows.forEach((slots, row) => {
    const cells = m.rows[row].cells
    for (let k = slots.length - 1; k >= 0; k--) {
      const x = slots[k]
      const overlap = Math.min(c1, x.col + x.span) - Math.max(c0, x.col)
      if (overlap <= 0) continue
      if (overlap === x.span) {
        handOn(cells[x.index].before, cells[x.index + 1], (m.rows[row].trail ??= []))
        cells.splice(x.index, 1)
      } else {
        cells[x.index].span -= overlap
        cells[x.index].tcPr = unsized(cells[x.index].tcPr)
      }
    }
  })
  const keptRows = m.rows.filter((r) => r.cells.length)
  if (!keptRows.length) return 'table'
  // A row left with no cells goes; what it held besides cells stays in the table.
  for (let k = m.rows.length - 1; k >= 0; k--) {
    const r = m.rows[k]
    if (!r.cells.length) handOn([...(r.before ?? []), ...(r.trail ?? [])], m.rows.slice(k + 1).find((x) => x.cells.length), (m.attrs.trail ??= []) as string[])
  }
  const row = Math.min(s.row, keptRows.length - 1)
  m.rows = keptRows
  const widths = gridWidths(m, g.cols)
  widths.splice(c0, c1 - c0)
  setGridWidths(m, widths)
  return { row, col: Math.max(0, Math.min(c0, g.cols - (c1 - c0) - 1)) }
}

/**
 * Merges the cells in `rect` (grown so it cuts no merge in two) into one: across with w:gridSpan, down with w:vMerge.
 * The text of every cell that has any is kept, in reading order, in the merged cell, as Word does. False when the
 * rectangle holds a single cell.
 */
export function mergeCells(m: TableModel, rect: CellRect): CellTarget | false {
  const g = gridOfModel(m)
  const r = expandRect(g, rect)
  const inside = (row: number): Slot[] => g.rows[row].filter((x) => x.col >= r.c0 && x.col + x.span <= r.c1)
  let count = 0
  for (let row = r.r0; row < r.r1; row++) count += inside(row).filter((x) => !g.joinsAbove(x)).length
  if (count < 2) return false
  const blocks: PmNode[] = []
  for (let row = r.r0; row < r.r1; row++) for (const x of inside(row)) if (!isEmptyCell(m.rows[row].cells[x.index])) blocks.push(...m.rows[row].cells[x.index].blocks)
  for (let row = r.r0; row < r.r1; row++) {
    const xs = inside(row)
    if (!xs.length) continue
    const first = m.rows[row].cells[xs[0].index]
    const merged: CellModel = {
      tcPr: unsized(first.tcPr),
      span: r.c1 - r.c0,
      merge: r.r1 - r.r0 > 1 ? (row === r.r0 ? 'restart' : 'continue') : null,
      blocks: row === r.r0 ? blocks : [],
      // What sat between the merged cells stays before the merged one.
      before: xs.flatMap((x) => m.rows[row].cells[x.index].before ?? [])
    }
    m.rows[row].cells.splice(xs[0].index, xs[xs.length - 1].index - xs[0].index + 1, merged)
  }
  return { row: r.r0, col: r.c0 }
}

/**
 * Why a cell can't be split into `rows` rows: a cell merged down over several rows splits into a number of rows that
 * divides them (as in Word). Null when it can.
 */
export function whyNoSplit(g: Grid, s: Slot, rows: number): string | null {
  const n = g.down(g.top(s))
  if (rows > 1 && n > 1 && n % rows !== 0) return `This cell is merged over ${n} rows, so it splits into a number of rows that divides ${n}. Pick another number of rows.`
  return null
}

/**
 * Splits the cell (its whole merge) into `cols` columns and `rows` rows, as Word's Split Cells. Down: a cell merged
 * over several rows is merged again in groups; a cell in one row gets new rows below it, through which the row's other
 * cells are merged down. Across: the cell's width is cut into equal parts; where a cut falls inside a grid column that
 * column is split, and the other rows' cells over it widen to keep their width. The text stays in the first new cell.
 */
export function splitCell(m: TableModel, s: Slot, cols: number, rows: number): CellTarget | false {
  let g = gridOfModel(m)
  const t = g.top(g.rows[s.row][s.index])
  const n = g.down(t)
  if ((cols <= 1 && rows <= 1) || whyNoSplit(g, t, rows)) return false
  let last = t.row + n
  if (rows > 1 && n > 1) {
    const group = n / rows
    for (let k = 0; k < n; k++) {
      const x = g.at(t.row + k, t.col)!
      m.rows[t.row + k].cells[x.index].merge = group === 1 ? null : k % group === 0 ? 'restart' : 'continue'
    }
  } else if (rows > 1) {
    const added: RowModel[] = []
    for (let k = 1; k < rows; k++) {
      added.push({
        lead: rowLeadCopy(m.rows[t.row].lead),
        cells: g.rows[t.row].map((x): CellModel => {
          const from = m.rows[t.row].cells[x.index]
          return { tcPr: from.tcPr, span: x.span, merge: x === t ? null : 'continue', blocks: [] }
        })
      })
    }
    // The row's other cells are merged down through the new rows.
    for (const x of g.rows[t.row]) if (x !== t && m.rows[t.row].cells[x.index].merge === null) m.rows[t.row].cells[x.index].merge = 'restart'
    m.rows.splice(t.row + 1, 0, ...added)
    last = t.row + rows
  }
  if (cols > 1) {
    g = gridOfModel(m)
    const widths = gridWidths(m, g.cols)
    const lines = [0]
    for (const w of widths) lines.push(lines[lines.length - 1] + w)
    const x0 = lines[t.col]
    const x1 = lines[t.col + t.span]
    // The cuts, each on a grid line already there inside the cell when one is within a point of it.
    const cuts: number[] = []
    for (let k = 1; k < cols; k++) {
      const want = x0 + ((x1 - x0) * k) / cols
      cuts.push(lines.find((l) => l > x0 && l < x1 && Math.abs(l - want) <= 20) ?? Math.round(want))
    }
    const all = [...new Set([...lines, ...cuts])].sort((a, b) => a - b)
    const lineIndex = (x: number): number => all.indexOf(x)
    const oldLine = (col: number): number => lineIndex(lines[col])
    g.rows.forEach((slots, row) => {
      const cells = m.rows[row].cells
      const inRegion = row >= t.row && row < last
      for (let k = slots.length - 1; k >= 0; k--) {
        const x = slots[k]
        const c = cells[x.index]
        if (inRegion && x.col === t.col && x.span === t.span) {
          const edges = [x0, ...cuts, x1]
          const parts: CellModel[] = []
          for (let p = 0; p < cols; p++) parts.push({ tcPr: unsized(c.tcPr), span: Math.max(1, lineIndex(edges[p + 1]) - lineIndex(edges[p])), merge: c.merge, blocks: p === 0 ? c.blocks : [], before: p === 0 ? c.before : [] })
          cells.splice(x.index, 1, ...parts)
          continue
        }
        const span = oldLine(x.col + x.span) - oldLine(x.col)
        if (span !== c.span) {
          c.span = span
          c.tcPr = unsized(c.tcPr)
        }
      }
    })
    setGridWidths(m, all.slice(1).map((l, k) => l - all[k]))
  }
  return { row: t.row, col: lineOf(m, t) }
}

/** The grid column the split cell's first part starts at, in the grid after the split. */
function lineOf(m: TableModel, t: Slot): number {
  const g = gridOfModel(m)
  return g.rows[t.row]?.[t.index]?.col ?? 0
}

// ---------------------------------------------------------------- drawing in the editor

/**
 * How the editor draws a table's merges: the first cell of a merge down spans its rows (rowspan, and data-wrows for
 * all the rows it covers); the cells that continue it are hidden (lw-wcont; lw-wcont-end on the last). Where a Print
 * Layout sheet starts inside the merge, the drawing ends above that row and the continuing cell in it is shown, empty
 * and not editable, down to the merge's end or the next sheet, as Word draws a merged cell split by a page break.
 * Print and the page map lay the same rows out as plain rows (store/words.ts pagedWord). Cells a selection runs over
 * are marked (lw-wcell-sel).
 */
function tableDecorations(state: EditorState): DecorationSet {
  const decos: Decoration[] = []
  const sheets = sheetRows(state)
  state.doc.descendants((node, pos) => {
    if (node.type.name === 'wParagraph') return false
    if (node.type.name !== 'wTable') return true
    const g = tableGrid(node)
    const rowAt: number[] = []
    const cellAt: number[][] = []
    let rowPos = pos + 1
    node.forEach((row) => {
      rowAt.push(rowPos)
      const cells: number[] = []
      let cellPos = rowPos + 1
      row.forEach((c) => {
        cells.push(cellPos)
        cellPos += c.nodeSize
      })
      cellAt.push(cells)
      rowPos += row.nodeSize
    })
    // Rows shown from row `row` on, up to `end` or the next row that starts a sheet.
    const shown = (row: number, end: number): number => {
      let n = 1
      while (row + n < end && !sheets.has(rowAt[row + n])) n++
      return n
    }
    for (const s of g.rows.flat()) {
      const from = cellAt[s.row][s.index]
      const to = from + node.child(s.row).child(s.index).nodeSize
      if (!g.joinsAbove(s)) {
        const n = g.down(s)
        if (n > 1) decos.push(Decoration.node(from, to, { rowspan: String(shown(s.row, s.row + n)), 'data-wrows': String(n) }))
      } else {
        // The last cell of the merge is marked for print, which draws the merge's bottom line under it.
        const end = g.down(s) === 1 ? ' lw-wcont-end' : ''
        if (sheets.has(rowAt[s.row])) {
          const t = g.top(s)
          decos.push(Decoration.node(from, to, { class: `lw-wcont lw-wcont-sheet${end}`, rowspan: String(shown(s.row, t.row + g.down(t))), contenteditable: 'false' }))
        } else decos.push(Decoration.node(from, to, { class: `lw-wcont${end}` }))
      }
    }
    return true
  })
  const range = cellRange(state)
  if (range) {
    const g = tableGrid(range.table)
    const { r0, r1, c0, c1 } = range.rect
    let rowPos = range.tablePos + 1
    range.table.forEach((row, _o, r) => {
      let cellPos = rowPos + 1
      row.forEach((c, _p, k) => {
        const s = g.rows[r][k]
        if (r >= r0 && r < r1 && s.col >= c0 && s.col + s.span <= c1) decos.push(Decoration.node(cellPos, cellPos + c.nodeSize, { class: 'lw-wcell-sel' }))
        cellPos += c.nodeSize
      })
      rowPos += row.nodeSize
    })
  }
  return DecorationSet.create(state.doc, decos)
}

/** Draws Word tables' merges and selected cells in the editor (tableDecorations), worked out again when they change. */
export const WordTableGrid = Extension.create({
  name: 'wordTableGrid',
  addProseMirrorPlugins() {
    let last: { doc: PmNode; key: string; set: DecorationSet } | null = null
    return [
      new Plugin({
        props: {
          decorations: (state) => {
            const key = `${state.selection.anchor}:${state.selection.head}:${[...sheetRows(state)].join(',')}`
            if (last?.doc !== state.doc || last.key !== key) last = { doc: state.doc, key, set: tableDecorations(state) }
            return last.set
          }
        }
      })
    ]
  }
})
