/**
 * The commands that follow the block at the caret. Each one is a registered command (so it is also in the palette)
 * whose `when` checks the block the caret is in; the command strip and the right-click menu list the same ones. The
 * formatting bar above the text (FormatBar.tsx) runs these too, and its own (FORMAT_COMMANDS) live here with them.
 *
 * Every change goes through an op in src/shared/ops and `apply`, so it is one undo step.
 */
import {
  BetweenHorizontalEnd, BetweenHorizontalStart, BetweenVerticalEnd, BetweenVerticalStart, Bold, BookMarked, BookOpen, BookPlus, CornerDownLeft, Heading,
  ImagePlus, ImageUp, IndentDecrease, IndentIncrease, Italic, Link, Link2, List, ListOrdered, Omega, RemoveFormatting, Replace, Ruler, SeparatorHorizontal,
  Table, Trash2, type LucideIcon
} from 'lucide-react'
import { create } from 'zustand'
import type { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import type { Block, BlockOf } from '@shared/tg/model'
import {
  TEXT_BLOCK_TYPES, deleteBlocks, deleteTableColumn, deleteTableRow, insertFigure, insertTable, insertTableColumn, insertTableRow, setBlockType, type TextBlockType
} from '@shared/ops/docOps'
import { newId } from '@shared/ids'
import { styleForDoc } from '@shared/styles/manifest'
import { editorDoc } from '../../editor/docState'
import { hexToChar, insertPageBreak, newParagraphAfter } from '../../editor/extensions'
import { clearFormatting, hasFormatting, hasFront, insertFront, marksAllowed, numberedBlocked, toggleFormat, toggleNumbered } from '../../editor/format'
import { NODE } from '../../editor/schema'
import { apply, COVER, focusedSession, useDocs, type Session } from '../../store/documents'
import { paneVisible, setPage, togglePane, usePages } from '../../store/pages'
import { notify } from '../../store/notices'
import { promptText } from '../../ui/dialogs'
import { panesOf, registerCommand } from '../../ui/registry'
import { commit } from './Inspector'

// ---------------------------------------------------------------- what is under the caret

export interface Caret {
  /** The top-level block's id. */
  id: string
  type: Block['type']
  /** In a table cell: its row and column (0 is the header and the first column) and the table's size. -1 when the caret is in the caption or the table is selected. */
  table?: { row: number; col: number; rows: number; cols: number }
  /** In a table's or figure's caption. */
  inCaption: boolean
  level?: 1 | 2
  /** In a paragraph: whether it is numbered. */
  numbered?: boolean
}

const TYPE_OF: Record<string, Block['type']> = {
  [NODE.front]: 'front', [NODE.part]: 'part', [NODE.band]: 'band', [NODE.subhead]: 'subhead', [NODE.para]: 'para', [NODE.note]: 'note',
  [NODE.bullet]: 'bullet', [NODE.table]: 'table', [NODE.figure]: 'figure', [NODE.pagebreak]: 'pagebreak', [NODE.comment]: 'comment', [NODE.raw]: 'raw'
}

export const KIND_NAME: Record<Block['type'], string> = {
  front: 'Front part', part: 'Part', band: 'Band', subhead: 'Subhead', para: 'Paragraph', note: 'Note', bullet: 'Bullet', table: 'Table',
  figure: 'Figure', pagebreak: 'Page break', comment: 'Comment', raw: 'Raw block'
}

/** The block the caret is in, and where in it. Null when the editor has no block there. */
export function readCaret(editor: Editor): Caret | null {
  const { selection, doc } = editor.state
  const $from = selection.$from
  const top = $from.depth >= 1 ? $from.node(1) : doc.nodeAt($from.pos)
  const type = top && TYPE_OF[top.type.name]
  if (!top || !type) return null
  const caret: Caret = { id: String(top.attrs.id), type, inCaption: false }
  if (type === 'bullet') caret.level = top.attrs.level === 2 ? 2 : 1
  if (type === 'para') caret.numbered = !!top.attrs.numbered
  if (type === 'table') {
    let rows = 0
    top.forEach((child) => {
      if (child.type.name === 'tgRow') rows++
    })
    const cols = top.firstChild?.childCount ?? 0
    const inCell = $from.depth >= 3 && $from.node(3).type.name === 'tgCell'
    caret.inCaption = $from.depth >= 2 && $from.node(2).type.name === 'tgTableCaption'
    caret.table = { row: inCell ? $from.index(1) : -1, col: inCell ? $from.index(2) : -1, rows, cols }
  } else if (type === 'figure') {
    caret.inCaption = $from.depth >= 2
  }
  return caret
}

function topPos(editor: Editor, id: string): number {
  let at = -1
  editor.state.doc.forEach((node, pos) => {
    if (at < 0 && node.attrs.id === id) at = pos
  })
  return at
}

/** Puts the caret back in a block after an op replaced it: `offset` characters in, or the start of its caption. */
function placeCaret(s: Session, id: string, where: number | 'caption'): void {
  const { editor } = s
  const at = topPos(editor, id)
  if (at < 0) return
  const node = editor.state.doc.nodeAt(at)!
  let pos: number
  if (where === 'caption') {
    let off = 0
    for (let k = 0; k < node.childCount - 1; k++) off += node.child(k).nodeSize
    pos = at + 1 + off + 1
  } else {
    pos = at + 1 + Math.min(where, node.content.size)
  }
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(pos))).scrollIntoView())
  editor.view.focus()
}

/** Puts the caret in a table cell. */
function placeInCell(s: Session, id: string, row: number, col: number): void {
  const { editor } = s
  const at = topPos(editor, id)
  if (at < 0) return
  const table = editor.state.doc.nodeAt(at)!
  let pos = at + 1
  for (let r = 0; r < row && r < table.childCount; r++) pos += table.child(r).nodeSize
  const line = table.child(Math.min(row, table.childCount - 1))
  pos += 1
  for (let c = 0; c < col && c < line.childCount; c++) pos += line.child(c).nodeSize
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(pos + 1))).scrollIntoView())
  editor.view.focus()
}

function caretOffset(s: Session): number {
  const { $from } = s.editor.state.selection
  return $from.parent.isTextblock ? $from.parentOffset : 0
}

// ---------------------------------------------------------------- interface state shared by the strip, the menu and the dialogs

/** A misspelt word under the pointer when the right-click menu opened: its range in the editor and the suggestions. */
export interface SpellHit {
  word: string
  from: number
  to: number
  suggestions: string[]
}

export interface BlockUi {
  /** The dialog the Write page shows, if any. */
  dialog: null | 'reference' | 'symbol' | 'table' | 'link' | 'chapter' | 'appendix' | 'picture' | 'splitCell'
  /** Whether the formatting bar's paragraph style menu (Turn into) is open. */
  turnInto: boolean
  /** Whether the formatting bar's Chapter menu is open. */
  parts: boolean
  /** Where the right-click menu is open. */
  context: { x: number; y: number; spell?: SpellHit } | null
}

export const useBlockUi = create<BlockUi>(() => ({ dialog: null, turnInto: false, parts: false, context: null }))

// ---------------------------------------------------------------- commands

export type StripGroup = 'text' | 'bullet' | 'table' | 'figure' | 'part'

export interface BlockCommand {
  id: string
  label: string
  /** Registered as the command's shortcut, which works anywhere in the app. */
  keys?: string
  /** A shortcut that works in the editor only, for the tooltip. */
  hint?: string
  icon: LucideIcon
  /** A few words on the button beside the icon. */
  short?: string
  /** What it does, in plain words: the second line of its tooltip in the formatting bar. */
  what?: string
  /** Why it can't run when the caret is somewhere it doesn't apply (the formatting bar shows every button). */
  elsewhere?: (c: Caret | null) => string
  /** Whether the command is for the block at the caret. Without a caret: only the global commands. */
  appliesTo: (c: Caret | null) => boolean
  /** Why it can't run right now, or null. */
  blocked?: (c: Caret | null, s: Session) => string | null
  run: (c: Caret | null, s: Session) => void | Promise<void>
}

const isText = (c: Caret | null): boolean => !!c && (TEXT_BLOCK_TYPES as readonly string[]).includes(c.type)
/** Where a reference can be typed: the text of a paragraph, note or bullet, a table cell or caption, a figure's caption. */
const holdsReference = (c: Caret | null): boolean =>
  !!c && (c.type === 'para' || c.type === 'note' || c.type === 'bullet' || (c.type === 'table' && ((c.table?.row ?? -1) >= 0 || c.inCaption)) || (c.type === 'figure' && c.inCaption))
const inTable = (c: Caret | null): boolean => c?.type === 'table'
const NO_CELL = 'Put the cursor in a table cell first.'
const CLICK_TEXT = 'Click in the text first.'
const TEXT_ONLY = 'Put the cursor in a paragraph, heading, bullet or note first.'
const cell = (c: Caret | null): NonNullable<Caret['table']> => c!.table!

/** Brings the Write page and its Editor pane on screen, for the dialogs and menus that live there. */
function showEditor(): void {
  setPage('write')
  const def = panesOf('write').find((p) => p.id === 'editor')
  if (def && !paneVisible(def, usePages.getState().panes)) togglePane('write', 'editor')
}

function openDialog(dialog: NonNullable<BlockUi['dialog']>): void {
  showEditor()
  useBlockUi.setState({ dialog, context: null, turnInto: false, parts: false })
}

/** Runs an op that changes the table, then puts the caret in the cell it names. */
function tableEdit(c: Caret, s: Session, op: Parameters<typeof apply>[1], to: { row: number; col: number }): void {
  if (apply(s.id, op)) placeInCell(s, c.id, to.row, to.col)
}

function figureOf(s: Session, id: string): BlockOf<'figure'> | undefined {
  return editorDoc(s.editor.state).blocks.find((b): b is BlockOf<'figure'> => b.id === id && b.type === 'figure')
}

const TURN_LABEL: Record<TextBlockType, string> = { para: 'paragraph', bullet: 'bullet', note: 'note', subhead: 'subhead', band: 'band' }

/** Turns the text block at the caret into another type, keeping the caret where it was in the text. */
function turnBlock(c: Caret, s: Session, to: TextBlockType): void {
  const at = caretOffset(s)
  if (apply(s.id, (d) => setBlockType(d, { id: c.id }, to))) placeCaret(s, c.id, at)
}

/** The five "Turn into" choices. */
export const TURN_INTO: BlockCommand[] = TEXT_BLOCK_TYPES.map((to) => ({
  id: `write.turnInto.${to}`,
  label: `Turn into ${TURN_LABEL[to]}`,
  icon: Replace,
  appliesTo: (c) => isText(c) && c!.type !== to,
  run: (c, s) => turnBlock(c!, s, to)
}))

export const BLOCK_COMMANDS: BlockCommand[] = [
  {
    id: 'write.newParagraph',
    label: 'New paragraph after',
    keys: 'Ctrl+Enter',
    icon: CornerDownLeft,
    appliesTo: (c) => isText(c),
    run: (_c, s) => {
      s.editor.view.focus()
      newParagraphAfter(s.editor)
    }
  },
  {
    id: 'write.turnInto',
    label: 'Turn into',
    icon: Replace,
    short: 'Turn into',
    what: 'What this block is: paragraph, section band, subhead, bullet or note.',
    appliesTo: (c) => isText(c),
    elsewhere: (c) => (c ? `A ${KIND_NAME[c.type].toLowerCase()} can't be turned into a paragraph, heading, bullet or note.` : CLICK_TEXT),
    run: () => {
      showEditor()
      useBlockUi.setState({ turnInto: true, context: null })
    }
  },
  {
    id: 'write.insertReference',
    label: 'Insert reference',
    icon: Link2,
    appliesTo: holdsReference,
    run: () => openDialog('reference')
  },

  {
    id: 'write.table.rowAbove',
    label: 'Insert row above',
    icon: BetweenHorizontalStart,
    appliesTo: inTable,
    blocked: (c) => (cell(c).row < 0 ? NO_CELL : cell(c).row === 0 ? "A row can't go above the header. Use Insert row below." : null),
    run: (c, s) => tableEdit(c!, s, (d) => insertTableRow(d, { id: c!.id }, cell(c).row), { row: cell(c).row, col: cell(c).col })
  },
  {
    id: 'write.table.rowBelow',
    label: 'Insert row below',
    icon: BetweenHorizontalEnd,
    appliesTo: inTable,
    blocked: (c) => (cell(c).row < 0 ? NO_CELL : null),
    run: (c, s) => tableEdit(c!, s, (d) => insertTableRow(d, { id: c!.id }, cell(c).row + 1), { row: cell(c).row + 1, col: cell(c).col })
  },
  {
    id: 'write.table.columnLeft',
    label: 'Insert column left',
    icon: BetweenVerticalStart,
    appliesTo: inTable,
    blocked: (c) => (cell(c).col < 0 ? NO_CELL : null),
    run: (c, s) => tableEdit(c!, s, (d) => insertTableColumn(d, { id: c!.id }, cell(c).col), { row: cell(c).row, col: cell(c).col })
  },
  {
    id: 'write.table.columnRight',
    label: 'Insert column right',
    icon: BetweenVerticalEnd,
    appliesTo: inTable,
    blocked: (c) => (cell(c).col < 0 ? NO_CELL : null),
    run: (c, s) => tableEdit(c!, s, (d) => insertTableColumn(d, { id: c!.id }, cell(c).col + 1), { row: cell(c).row, col: cell(c).col + 1 })
  },
  {
    id: 'write.table.deleteRow',
    label: 'Delete row',
    icon: Trash2,
    short: 'Row',
    appliesTo: inTable,
    blocked: (c) => (cell(c).row < 0 ? NO_CELL : cell(c).row === 0 ? "The first row is the table's header, so it stays." : null),
    run: (c, s) => tableEdit(c!, s, (d) => deleteTableRow(d, { id: c!.id }, cell(c).row), { row: Math.min(cell(c).row, cell(c).rows - 2), col: cell(c).col })
  },
  {
    id: 'write.table.deleteColumn',
    label: 'Delete column',
    icon: Trash2,
    short: 'Column',
    appliesTo: inTable,
    blocked: (c) => (cell(c).col < 0 ? NO_CELL : cell(c).cols <= 1 ? 'A table needs at least one column.' : null),
    run: (c, s) => tableEdit(c!, s, (d) => deleteTableColumn(d, { id: c!.id }, cell(c).col), { row: cell(c).row, col: Math.min(cell(c).col, cell(c).cols - 2) })
  },

  {
    id: 'write.figure.replaceImage',
    label: 'Replace image',
    icon: ImageUp,
    short: 'Replace image',
    appliesTo: (c) => c?.type === 'figure',
    blocked: (_c, s) => (s.path ? null : 'Save the document first, so the picture can be copied next to it.'),
    run: async (c, s) => {
      const fig = figureOf(s, c!.id)
      const picked = await window.press.files.pickOpen('any')
      if (!fig || !s.path || !picked?.[0]) return
      try {
        commit(s.id, { ...fig, path: await window.press.files.importFigure(s.path, picked[0]) })
      } catch (e) {
        notify('error', e instanceof Error ? e.message : String(e))
      }
    }
  },
  {
    id: 'write.figure.width',
    label: 'Figure width',
    icon: Ruler,
    short: 'Width',
    appliesTo: (c) => c?.type === 'figure',
    run: async (c, s) => {
      const fig = figureOf(s, c!.id)
      if (!fig) return
      const text = await promptText('Figure width', 'Width as a percentage of the text width, 1 to 100', String(fig.width))
      if (text === null) return
      const n = Number(text.replace('%', ''))
      if (!Number.isInteger(n) || n < 1 || n > 100) {
        notify('warn', 'Give a whole number from 1 to 100 (percent of the text width).')
        return
      }
      if (n !== fig.width) commit(s.id, { ...fig, width: n })
    }
  },

  {
    id: 'write.part.headerWords',
    label: 'Header words',
    icon: Heading,
    short: 'Header words',
    appliesTo: (c) => c?.type === 'part',
    run: async (c, s) => {
      const part = editorDoc(s.editor.state).blocks.find((b): b is BlockOf<'part'> => b.id === c!.id && b.type === 'part')
      if (!part) return
      const text = await promptText('Header words', '1 to 3 words, shown big above the chapter band', part.header)
      if (text === null) return
      const words = text.split(/\s+/).filter(Boolean)
      if (words.length < 1 || words.length > 3) {
        notify('warn', 'The header needs 1 to 3 words.')
        return
      }
      if (words.join(' ') !== part.header) commit(s.id, { ...part, header: words.join(' ') })
    }
  },

  {
    id: 'write.bullet.levelUp',
    label: 'Bullet level up',
    hint: 'Shift+Tab',
    icon: IndentDecrease,
    what: 'Moves a sub-point back out to the first level.',
    appliesTo: (c) => c?.type === 'bullet',
    elsewhere: () => 'Put the cursor in a bullet first.',
    blocked: (c) => (c!.level === 1 ? 'This bullet is already at level 1.' : null),
    run: (c, s) => setLevel(c!, s, 1)
  },
  {
    id: 'write.bullet.levelDown',
    label: 'Bullet level down',
    hint: 'Tab',
    icon: IndentIncrease,
    what: 'Makes this bullet a sub-point of the one above.',
    appliesTo: (c) => c?.type === 'bullet',
    elsewhere: () => 'Put the cursor in a bullet first.',
    blocked: (c) => (c!.level === 2 ? 'Bullets go two levels deep.' : null),
    run: (c, s) => setLevel(c!, s, 2)
  }
]

function setLevel(c: Caret, s: Session, level: 1 | 2): void {
  const b = editorDoc(s.editor.state).blocks.find((x): x is BlockOf<'bullet'> => x.id === c.id && x.type === 'bullet')
  if (!b) return
  const at = caretOffset(s)
  commit(s.id, { ...b, level })
  placeCaret(s, c.id, at)
}

/** A text block with nothing typed in it. */
function isBlank(b: Block | undefined): boolean {
  if (!b) return false
  if (b.type === 'band') return b.title.length === 0
  return (b.type === 'para' || b.type === 'bullet' || b.type === 'note' || b.type === 'subhead') && b.text.length === 0
}

/** Where an inserted table or figure goes: after the block with the caret, and in place of it when that block is an empty text block. */
function insertionPoint(s: Session): { id: string; replace: boolean } {
  const doc = editorDoc(s.editor.state)
  const caret = readCaret(s.editor)
  const id = caret?.id ?? doc.blocks[doc.blocks.length - 1]?.id
  const b = doc.blocks.find((x) => x.id === id)
  return { id, replace: isBlank(b) }
}

/** Insert table: the table with an empty caption, the caret in the caption. */
export function insertTableAt(s: Session, rows: number, cols: number): void {
  const at = insertionPoint(s)
  const group = newId('g_')
  const cells = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ''))
  const r = apply(s.id, (d) => insertTable(d, { id: at.id }, 'after', { rows: cells, caption: '' }, { emptyCaption: true }), { group })
  if (!r) return
  if (at.replace) apply(s.id, (d) => deleteBlocks(d, { id: at.id }, null), { group })
  placeCaret(s, r.added[0], 'caption')
}

async function insertFigureAt(s: Session): Promise<void> {
  if (!s.path) return
  const picked = await window.press.files.pickOpen('any')
  if (!picked?.[0]) return
  let path: string
  try {
    path = await window.press.files.importFigure(s.path, picked[0])
  } catch (e) {
    notify('error', e instanceof Error ? e.message : String(e))
    return
  }
  const at = insertionPoint(s)
  const group = newId('g_')
  const r = apply(s.id, (d) => insertFigure(d, { id: at.id }, 'after', { path, caption: '' }, { emptyCaption: true }), { group })
  if (!r) return
  if (at.replace) apply(s.id, (d) => deleteBlocks(d, { id: at.id }, null), { group })
  placeCaret(s, r.added[0], 'caption')
}

/** Types the reference text at the caret, with a space first when the text before it needs one. */
export function insertReferenceText(s: Session, text: string): void {
  const { state } = s.editor
  const { $from } = state.selection
  const before = $from.parent.isTextblock && $from.parentOffset > 0 ? $from.parent.textBetween($from.parentOffset - 1, $from.parentOffset) : ''
  const lead = before && !/[\s([]/.test(before) ? ' ' : ''
  s.editor.view.focus()
  s.editor.view.dispatch(s.editor.state.tr.insertText(lead + text).scrollIntoView())
}

/** Commands for the editor as a whole: they need a document, not a block. */
export const GLOBAL_COMMANDS: BlockCommand[] = [
  {
    id: 'write.insertTable',
    label: 'Insert table',
    icon: Table,
    what: 'Rows and columns with a header row and a numbered caption. Tab moves to the next cell.',
    appliesTo: () => true,
    run: () => openDialog('table')
  },
  {
    id: 'write.insertFigure',
    label: 'Insert figure',
    icon: ImagePlus,
    what: 'A picture with a numbered caption. The file is copied next to the document.',
    appliesTo: () => true,
    blocked: (_c, s) => (s.path ? null : 'Save the document first, so the picture can be copied next to it.'),
    run: (_c, s) => insertFigureAt(s)
  },
  { id: 'write.insertSymbol', label: 'Insert symbol', icon: Omega, what: 'Degrees, plus-minus, arrows, fractions and other characters, found by name.', appliesTo: () => true, run: () => openDialog('symbol') },
  {
    id: 'write.insertPageBreak',
    label: 'Insert page break',
    keys: 'Ctrl+Shift+Enter',
    icon: SeparatorHorizontal,
    what: 'What follows starts on a new page in the PDF.',
    appliesTo: () => true,
    run: (_c, s) => {
      s.editor.view.focus()
      insertPageBreak(s.editor)
    }
  },
  {
    id: 'write.hexToCharacter',
    label: 'Turn a hex code into its character',
    keys: 'Alt+X',
    icon: Omega,
    appliesTo: () => true,
    run: (_c, s) => {
      s.editor.view.focus()
      hexToChar(s.editor)
    }
  }
]

// ---------------------------------------------------------------- the formatting bar's own commands

/** Why the text at the caret can't take bold, italic or a link, or null when it can. */
function plainOnly(c: Caret | null, s: Session): string | null {
  if (!c) return CLICK_TEXT
  if (marksAllowed(s.editor.state)) return null
  if (c.type === 'part') return 'A chapter or appendix title is plain text: it takes no bold, italic or link.'
  if (c.type === 'comment') return 'An editorial comment is plain text. It is never published.'
  if (c.type === 'raw') return 'A raw block is kept exactly as typed, so it takes no formatting.'
  return CLICK_TEXT
}

/** Why the document's style can't have parts, or null. */
function noParts(s: Session): string | null {
  const style = styleForDoc(editorDoc(s.editor.state))
  return style.structure.parts === 'none' ? `The ${style.name} style has no chapters or appendixes.` : null
}

/** Commands for the formatting bar above the text. The palette lists them too; the right-click menu doesn't. */
export const FORMAT_COMMANDS: BlockCommand[] = [
  {
    id: 'write.bold',
    label: 'Bold',
    hint: 'Ctrl+B',
    icon: Bold,
    what: 'Makes the selected words bold, or the next words you type. Typing **words** does the same.',
    appliesTo: () => true,
    blocked: plainOnly,
    run: (_c, s) => void toggleFormat(s.editor, 'bold')
  },
  {
    id: 'write.italic',
    label: 'Italic',
    hint: 'Ctrl+I',
    icon: Italic,
    what: 'Makes the selected words italic, or the next words you type. Typing *words* does the same.',
    appliesTo: () => true,
    blocked: plainOnly,
    run: (_c, s) => void toggleFormat(s.editor, 'italic')
  },
  {
    id: 'write.link',
    label: 'Link',
    icon: Link,
    what: 'Makes the selected words open a web address. With nothing selected it asks for the words too; in a link it changes or removes it.',
    appliesTo: () => true,
    blocked: plainOnly,
    run: () => openDialog('link')
  },
  {
    id: 'write.clearFormatting',
    label: 'Clear formatting',
    icon: RemoveFormatting,
    what: 'Takes bold, italic and links off the selected words, or off the formatted words the cursor is in.',
    appliesTo: () => true,
    blocked: (c, s) => plainOnly(c, s) ?? (hasFormatting(s.editor.state) ? null : 'Nothing to clear here. Select bold, italic or linked words, or put the cursor in them.'),
    run: (_c, s) => void clearFormatting(s.editor)
  },
  {
    id: 'write.bulletList',
    label: 'Bullet list',
    icon: List,
    what: 'Turns this paragraph into a bullet, or a bullet back into a paragraph. Typing - and a space at the start does the same.',
    appliesTo: () => true,
    blocked: (c) => (isText(c) ? null : TEXT_ONLY),
    run: (c, s) => turnBlock(c!, s, c!.type === 'bullet' ? 'para' : 'bullet')
  },
  {
    id: 'write.numbered',
    label: 'Numbered paragraph',
    icon: ListOrdered,
    what: 'Numbers this paragraph (1-4.) or takes its number off. LeafWorks works out the numbers and keeps references to them right.',
    appliesTo: () => true,
    blocked: (_c, s) => numberedBlocked(s.editor.state, s.link.numbering()),
    run: (_c, s) => void toggleNumbered(s.editor, s.link.numbering())
  },
  {
    id: 'write.insertPart',
    label: 'Insert chapter or appendix',
    icon: BookPlus,
    short: 'Chapter',
    what: 'A new chapter or appendix with its own title band and paragraph numbers, or a Preface or Introduction.',
    appliesTo: () => true,
    blocked: (_c, s) => noParts(s),
    run: () => {
      showEditor()
      useBlockUi.setState({ parts: true, turnInto: false, context: null })
    }
  },
  {
    id: 'write.insertChapter',
    label: 'Insert chapter',
    icon: BookPlus,
    what: 'Chapters are numbered 1, 2, 3, and their paragraphs 1-1, 1-2.',
    appliesTo: () => true,
    blocked: (_c, s) => noParts(s),
    run: () => openDialog('chapter')
  },
  {
    id: 'write.insertAppendix',
    label: 'Insert appendix',
    icon: BookMarked,
    what: 'Appendixes are lettered A, B, C, and their paragraphs A-1, A-2.',
    appliesTo: () => true,
    blocked: (_c, s) => noParts(s),
    run: () => openDialog('appendix')
  },
  {
    id: 'write.insertPreface',
    label: 'Insert preface',
    icon: BookOpen,
    what: 'Goes at the top of the document. Its paragraphs are numbered P-1, P-2.',
    appliesTo: () => true,
    blocked: (_c, s) => noParts(s) ?? (hasFront(s.editor.state.doc, 'Preface') ? 'This document has a Preface already.' : null),
    run: (_c, s) => void insertFront(s.editor, 'Preface')
  },
  {
    id: 'write.insertIntroduction',
    label: 'Insert introduction',
    icon: BookOpen,
    what: 'Goes before the first chapter. Its paragraphs are numbered I-1, I-2.',
    appliesTo: () => true,
    blocked: (_c, s) => noParts(s) ?? (hasFront(s.editor.state.doc, 'Introduction') ? 'This document has an Introduction already.' : null),
    run: (_c, s) => void insertFront(s.editor, 'Introduction')
  }
]

// ---------------------------------------------------------------- availability and running

const ALL: BlockCommand[] = [...BLOCK_COMMANDS, ...TURN_INTO, ...GLOBAL_COMMANDS, ...FORMAT_COMMANDS]

export function findBlockCommand(id: string): BlockCommand | undefined {
  return ALL.find((c) => c.id === id)
}

/** Why a command can't run on this caret, or null. */
export function blockedReason(c: BlockCommand, caret: Caret | null, s: Session): string | null {
  return c.blocked?.(caret, s) ?? null
}

/** Why the text's commands wait while the cover is selected (Cover.tsx): its lines are fields, not text. */
export const COVER_WHY = "The cover's lines are plain text; formatting is for the text below it."
const onCover = (): boolean => useDocs.getState().selected === COVER

/** Why a command can't run here at all: the caret is somewhere it doesn't apply, or it is blocked. Null when it can run. */
export function whyNot(c: BlockCommand, caret: Caret | null, s: Session): string | null {
  if (onCover()) return COVER_WHY
  if (!c.appliesTo(caret)) return c.elsewhere?.(caret) ?? CLICK_TEXT
  return blockedReason(c, caret, s)
}

/** Whether a command is for the block under the focused document's caret. */
function available(c: BlockCommand): boolean {
  const s = focusedSession()
  if (!s || onCover()) return false
  const caret = readCaret(s.editor)
  if (!c.appliesTo(caret)) return false
  return !blockedReason(c, caret, s)
}

/** Runs a command on the focused document's caret. A command that can't run says why in a notice. */
export async function runBlockCommand(c: BlockCommand): Promise<void> {
  const s = focusedSession()
  if (!s) return
  if (onCover()) {
    notify('warn', COVER_WHY)
    return
  }
  const caret = readCaret(s.editor)
  if (!c.appliesTo(caret)) return
  const why = blockedReason(c, caret, s)
  if (why) {
    notify('warn', why)
    return
  }
  await c.run(caret, s)
}

let installed = false

/** Commands the palette lists under Insert; the rest are under Write. */
const INSERT = new Set([
  'write.insertReference', 'write.insertTable', 'write.insertFigure', 'write.insertSymbol', 'write.insertPageBreak', 'write.hexToCharacter',
  'write.link', 'write.insertPart', 'write.insertChapter', 'write.insertAppendix', 'write.insertPreface', 'write.insertIntroduction'
])

/** Registers every block command with the registry, once. */
export function installBlockCommands(): void {
  if (installed) return
  installed = true
  for (const c of ALL) {
    registerCommand({ id: c.id, label: c.label, keys: c.keys, group: INSERT.has(c.id) ? 'Insert' : 'Write', when: () => available(c), run: () => runBlockCommand(c) })
  }
}
