/**
 * The Word bar's commands (WordBar.tsx), for the Word document in front. Each is registered, so it is also in Ctrl K
 * and its button's tooltip names it; `what` is the tooltip's plain-words line, `hint` the editor's own shortcut and
 * `why` the reason it can't run where the caret is. They are in the palette whenever a Word document is in front; one
 * that can't run there says why in a notice.
 */
import {
  AlignCenter, AlignJustify, AlignLeft, AlignRight, BetweenHorizontalEnd, BetweenHorizontalStart, BetweenVerticalEnd, BetweenVerticalStart, Bold, ImagePlus, IndentDecrease, IndentIncrease, Italic, Link, List, ListOrdered, Omega, Redo2, RemoveFormatting, SeparatorHorizontal, Strikethrough, Subscript,
  Superscript, Table, TableOfContents, Trash2, Underline, Undo2, Check, CheckCheck, FilePenLine, ListX, Merge, Scaling, SplitSquareHorizontal, X, type LucideIcon
} from 'lucide-react'
import { selectedPicture } from '../../word/pictureSize'
import { decideChanges, hasTrackedChanges } from '../../word/changes'
import { isTracking } from '../../word/track'
import { redoDepth, undoDepth } from '@tiptap/pm/history'
import { IMAGE_CT } from '../../word/docx'
import {
  addColumn, addRow, canMergeCells, clearWordFormatting, deleteColumn, deleteRow, firstParagraph, inTable, indent, insertWordImage, insertWordPageBreak, mergeWordCells, setAlign, toggleList, toggleWordMark
} from '../../word/commands'
import { focusedWord, isListKind, keepPicture, listFor, newWordDocument, pictureProblem, pictureUrl, tableOfContents, toggleTracking, type WordSession } from '../../store/words'
import { notify } from '../../store/notices'
import { setPage } from '../../store/pages'
import { registerBottomItem, registerCommand, type CommandGroup } from '../../ui/registry'
import { setWordLayout } from '../../store/view'
import { WordViewToggle } from './WordView'
import { useBlockUi } from './blockCommands'

export interface WordCommand {
  id: string
  label: string
  icon: LucideIcon
  /** A shortcut the Word editor knows, for the tooltip. */
  hint?: string
  what?: string
  group?: CommandGroup
  /** Why it can't run on this document right now, or null. */
  why?: (s: WordSession) => string | null
  /** Whether its button shows pressed. */
  on?: (s: WordSession) => boolean
  run: (s: WordSession) => void | Promise<void>
}

const NOT_IN_TABLE = 'Put the cursor in a table first.'
const tableOnly = (s: WordSession): string | null => (inTable(s.editor.state) ? null : NOT_IN_TABLE)
const mark = (id: string, name: string, label: string, icon: LucideIcon, what: string, hint?: string): WordCommand => ({
  id,
  label,
  icon,
  what,
  hint,
  on: (s) => s.editor.isActive(name),
  run: (s) => void toggleWordMark(s.editor, name)
})
const align = (id: string, value: 'left' | 'center' | 'right' | 'both', label: string, icon: LucideIcon, what: string): WordCommand => ({
  id,
  label,
  icon,
  what,
  on: (s) => {
    const a = (firstParagraph(s.editor.state)?.attrs.align as string | null) ?? 'left'
    return (a === 'start' ? 'left' : a === 'end' ? 'right' : a) === value
  },
  run: (s) => void setAlign(s.editor, value)
})

/** The largest a new picture is: the text width of the page, in pixels. */
const textWidth = (s: WordSession): number => Math.max(96, (s.page.width - s.page.left - s.page.right) / 15)

async function insertPicture(s: WordSession): Promise<void> {
  const picked = await window.press.files.pickOpen('image')
  const path = picked?.[0]
  if (!path) return
  const name = path.split(/[\\/]/).pop() ?? path
  const ext = (name.split('.').pop() ?? '').toLowerCase().replace('jpg', 'jpeg')
  if (!IMAGE_CT[ext]) return pictureProblem(name)
  let bytes: Uint8Array
  try {
    bytes = await window.press.files.readBytes(path)
  } catch (e) {
    notify('error', e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    return
  }
  const src = pictureUrl(s, bytes, ext)
  const size = await new Promise<{ w: number; h: number } | null>((resolve) => {
    const img = new Image()
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight })
    img.onerror = () => resolve(null)
    img.src = src
  })
  if (!size || !size.w || !size.h) return pictureProblem(name)
  const scale = Math.min(1, textWidth(s) / size.w)
  insertWordImage(s.editor, { media: keepPicture(s, bytes, ext), src, width: Math.round(size.w * scale), height: Math.round(size.h * scale), alt: name.replace(/\.[^.]+$/, '') })
}

export const WORD_COMMANDS: WordCommand[] = [
  { id: 'word.undo', label: 'Undo', icon: Undo2, hint: 'Ctrl+Z', what: 'Takes back the last change.', why: (s) => (undoDepth(s.editor.state) ? null : 'Nothing to undo yet.'), run: (s) => void s.editor.commands.undo() },
  { id: 'word.redo', label: 'Redo', icon: Redo2, hint: 'Ctrl+Y', what: 'Puts back what Undo took back.', why: (s) => (redoDepth(s.editor.state) ? null : 'Nothing to redo.'), run: (s) => void s.editor.commands.redo() },
  mark('word.bold', 'bold', 'Bold', Bold, 'Makes the selected words bold, or the next words you type.', 'Ctrl+B'),
  mark('word.italic', 'italic', 'Italic', Italic, 'Makes the selected words italic, or the next words you type.', 'Ctrl+I'),
  mark('word.underline', 'underline', 'Underline', Underline, 'Underlines the selected words, or the next words you type.', 'Ctrl+U'),
  mark('word.strike', 'strike', 'Strikethrough', Strikethrough, 'Draws a line through the selected words.'),
  mark('word.superscript', 'superscript', 'Superscript', Superscript, 'Small letters above the line, as in 10².'),
  mark('word.subscript', 'subscript', 'Subscript', Subscript, 'Small letters below the line, as in H₂O.'),
  {
    id: 'word.clearFormatting',
    label: 'Clear formatting',
    icon: RemoveFormatting,
    what: "Takes font, size, colour and the like off the selected words, and gives their paragraphs the document's normal style. A link stays a link.",
    run: (s) => void clearWordFormatting(s.editor, null)
  },
  align('word.alignLeft', 'left', 'Align left', AlignLeft, 'Lines start at the left margin.'),
  align('word.alignCenter', 'center', 'Center', AlignCenter, 'Lines are centred between the margins.'),
  align('word.alignRight', 'right', 'Align right', AlignRight, 'Lines end at the right margin.'),
  align('word.justify', 'both', 'Justify', AlignJustify, 'Lines stretch to both margins.'),
  {
    id: 'word.bullets',
    label: 'Bullets',
    icon: List,
    what: 'Makes the paragraphs a bulleted list, or plain paragraphs again. Tab and Shift+Tab change the level.',
    on: (s) => isListKind(s, (firstParagraph(s.editor.state)?.attrs.numId as string | null) ?? null, 'bullet'),
    run: (s) => void toggleList(s.editor, listFor(s, 'bullet'), (id) => isListKind(s, id, 'bullet'))
  },
  {
    id: 'word.numbering',
    label: 'Numbering',
    icon: ListOrdered,
    what: 'Makes the paragraphs a numbered list (1. a. i.), or plain paragraphs again. Tab and Shift+Tab change the level.',
    on: (s) => isListKind(s, (firstParagraph(s.editor.state)?.attrs.numId as string | null) ?? null, 'number'),
    run: (s) => void toggleList(s.editor, listFor(s, 'number'), (id) => isListKind(s, id, 'number'))
  },
  { id: 'word.indentLess', label: 'Decrease indent', icon: IndentDecrease, hint: 'Shift+Tab', what: 'Moves the paragraph back half an inch, or a list item up a level.', run: (s) => void indent(s.editor, -1) },
  { id: 'word.indentMore', label: 'Increase indent', icon: IndentIncrease, hint: 'Tab', what: 'Moves the paragraph in half an inch, or a list item down a level.', run: (s) => void indent(s.editor, 1) },
  { id: 'word.insertTable', label: 'Insert table', icon: Table, group: 'Insert', what: 'Rows and columns with borders. Tab moves to the next cell and adds a row at the end.', run: () => useBlockUi.setState({ dialog: 'table', context: null }) },
  { id: 'word.insertPicture', label: 'Insert picture', icon: ImagePlus, group: 'Insert', what: 'A PNG, JPEG or GIF at the cursor, stored inside the .docx file.', run: (s) => insertPicture(s) },
  {
    id: 'word.pictureSize',
    label: 'Picture size',
    icon: Scaling,
    what: "The selected picture's width and height in inches, centimetres or percent, or its original size. Its handles resize it too.",
    why: (s) => (selectedPicture(s.editor.state) ? null : 'Click a picture to select it first.'),
    run: () => useBlockUi.setState({ dialog: 'picture', context: null })
  },
  { id: 'word.pageBreak', label: 'Page break', icon: SeparatorHorizontal, group: 'Insert', hint: 'Ctrl+Enter', what: 'What follows starts on a new page.', run: (s) => void insertWordPageBreak(s.editor) },
  { id: 'word.link', label: 'Link', icon: Link, group: 'Insert', what: 'Makes the selected words open a web address. With nothing selected it asks for the words too.', on: (s) => s.editor.isActive('link'), run: () => useBlockUi.setState({ dialog: 'link', context: null }) },
  { id: 'word.insertSymbol', label: 'Insert symbol', icon: Omega, group: 'Insert', what: 'Degrees, plus-minus, arrows, fractions and other characters, found by name.', run: () => useBlockUi.setState({ dialog: 'symbol', context: null }) },
  { id: 'word.toc', label: 'Table of contents', icon: TableOfContents, group: 'Insert', what: 'Lists the headings with their page numbers: inserts one at the cursor, or updates the one the document has.', run: (s) => tableOfContents(s.id) },
  { id: 'word.rowAbove', label: 'Insert row above', icon: BetweenHorizontalStart, what: 'A new row above the one with the cursor.', why: tableOnly, run: (s) => void addRow(s.editor, false) },
  { id: 'word.rowBelow', label: 'Insert row below', icon: BetweenHorizontalEnd, what: 'A new row below the one with the cursor.', why: tableOnly, run: (s) => void addRow(s.editor, true) },
  { id: 'word.colLeft', label: 'Insert column left', icon: BetweenVerticalStart, what: 'A new column left of the one with the cursor.', why: tableOnly, run: (s) => void addColumn(s.editor, false) },
  { id: 'word.colRight', label: 'Insert column right', icon: BetweenVerticalEnd, what: 'A new column right of the one with the cursor.', why: tableOnly, run: (s) => void addColumn(s.editor, true) },
  { id: 'word.deleteRow', label: 'Delete row', icon: Trash2, what: 'Deletes the row with the cursor (the table, when it is the last row).', why: tableOnly, run: (s) => void deleteRow(s.editor) },
  { id: 'word.deleteColumn', label: 'Delete column', icon: Trash2, what: 'Deletes the column with the cursor (the table, when it is the last column).', why: tableOnly, run: (s) => void deleteColumn(s.editor) },
  {
    id: 'word.mergeCells',
    label: 'Merge cells',
    icon: Merge,
    what: 'Makes the selected cells one cell, across and down, keeping the text of each.',
    why: (s) => tableOnly(s) ?? (canMergeCells(s.editor.state) ? null : 'Select two or more cells first: drag across them, or hold Shift and use the arrow keys.'),
    run: (s) => void mergeWordCells(s.editor)
  },
  { id: 'word.splitCell', label: 'Split cell', icon: SplitSquareHorizontal, what: 'Splits the cell with the cursor into the columns and rows you give.', why: tableOnly, run: () => useBlockUi.setState({ dialog: 'splitCell', context: null }) },
  { id: 'word.trackChanges', label: 'Track changes', icon: FilePenLine, what: 'While on, what you type, paste, replace, insert or drag in is marked inserted and what you delete or cut is marked deleted, new paragraphs too, for Accept or Reject. Saved in the file, as in Word. Not tracked: formatting, tables (inserting one, adding or deleting rows and columns, merging or splitting cells) and the table of contents.', on: (s) => isTracking(s.editor.state), run: (s) => toggleTracking(s.id) },
  change('word.acceptChange', 'Accept change', Check, true, false, 'Keeps the inserted words at the cursor, or removes the deleted ones (every change in the selection).'),
  change('word.rejectChange', 'Reject change', X, false, false, 'Removes the inserted words at the cursor, or brings the deleted ones back (every change in the selection).'),
  change('word.acceptAll', 'Accept all changes', CheckCheck, true, true, 'Accepts every tracked insertion, deletion and move in the document.'),
  change('word.rejectAll', 'Reject all changes', ListX, false, true, 'Rejects every tracked insertion, deletion and move in the document.')
]

/** Accept or Reject, here or everywhere: tracked changes from the file (word/changes.ts). */
function change(id: string, label: string, icon: LucideIcon, accept: boolean, all: boolean, what: string): WordCommand {
  return {
    id,
    label,
    icon,
    what,
    why: (s) => (hasTrackedChanges(s.editor.state.doc) ? null : 'This document has no tracked changes.'),
    run: (s) => {
      if (!decideChanges(s.editor, accept, all)) notify('info', 'There is no tracked change at the cursor. Put the cursor in a change, or select the changes to decide.')
    }
  }
}

/** The fields and menus of the bar, registered too so that Ctrl K finds them: they put the focus in the field. */
const FIELDS: { id: string; label: string; hook: string }[] = [
  { id: 'word.style', label: 'Paragraph style', hook: 'style' },
  { id: 'word.font', label: 'Font', hook: 'font' },
  { id: 'word.size', label: 'Font size', hook: 'size' }
]
export const MENUS: { id: string; label: string; what: string }[] = [
  { id: 'word.fontColor', label: 'Font colour', what: 'Colours the selected words in the colour shown. The arrow picks another.' },
  { id: 'word.fontColorMenu', label: 'Choose a font colour', what: 'Automatic, or one of the colours.' },
  { id: 'word.highlight', label: 'Highlight', what: 'Marks the selected words like a highlighter pen, in the colour shown. The arrow picks another.' },
  { id: 'word.highlightMenu', label: 'Choose a highlight colour', what: 'No colour, or one of the highlighter colours.' },
  { id: 'word.lineSpacing', label: 'Line spacing', what: 'The space between the lines of the paragraphs: 1.0, 1.15, 1.5, 2.0, 2.5 or 3.0.' },
  { id: 'word.pageSetup', label: 'Page setup', what: 'Paper size, orientation and margins. Saved into the document; the PDF follows them.' },
  { id: 'word.modifyStyle', label: 'Modify style', what: "Changes the style of the paragraph at the cursor: font, size, colour, spacing and indents. Every paragraph in that style follows." }
]

export const findWordCommand = (id: string): WordCommand | undefined => WORD_COMMANDS.find((c) => c.id === id)

/** Runs a Word command on the document in front, or says why it can't. */
export async function runWordCommand(c: WordCommand): Promise<void> {
  const s = focusedWord()
  if (!s) return
  const why = c.why?.(s) ?? null
  if (why) return void notify('warn', why)
  await c.run(s)
}

/** The bar's buttons open their menus through this; the bar listens. */
export const openWordMenu = (id: string): void => void window.dispatchEvent(new CustomEvent('lw-word-menu', { detail: id }))

let installed = false

export function installWordCommands(): void {
  if (installed) return
  installed = true
  const inFront = (): boolean => !!focusedWord()
  const why = 'Open a Word document first.'
  for (const c of WORD_COMMANDS) registerCommand({ id: c.id, label: c.label, group: c.group ?? 'Write', when: inFront, why, run: () => runWordCommand(c) })
  for (const f of FIELDS) {
    registerCommand({ id: f.id, label: f.label, group: 'Write', when: inFront, why, run: () => (document.querySelector<HTMLElement>(`[data-word-field="${f.hook}"]`))?.focus() })
  }
  for (const m of MENUS) registerCommand({ id: m.id, label: m.label, group: 'Write', when: inFront, why, run: () => openWordMenu(m.id) })
  // Print Layout or the continuous view, for every Word document (settings, never the file).
  registerCommand({ id: 'word.printLayout', label: 'Print layout', group: 'View', when: inFront, why, run: () => setWordLayout('print') })
  registerCommand({ id: 'word.continuousView', label: 'Continuous view', group: 'View', when: inFront, why, run: () => setWordLayout('continuous') })
  registerBottomItem({ id: 'wordView', side: 'left', order: 45, Component: WordViewToggle })
  registerCommand({
    id: 'file.newWord',
    label: 'New Word document',
    group: 'File',
    run: () => {
      newWordDocument()
      setPage('write')
    }
  })
}
