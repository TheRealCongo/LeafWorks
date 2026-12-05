/**
 * The right-click menu of a Word document's page: the spelling suggestions and Add to dictionary for a misspelt word
 * under the pointer, then Cut, Copy and Paste, then Picture size for a selected picture, the table commands with the
 * cursor in a table, or Insert table and Insert picture elsewhere. A suggestion and Cut are recorded while Track changes is on (word/track.ts). It opens from
 * WordHost through openEditorMenu, as the TG menu does from its own host.
 */
import { ClipboardPaste, Copy, Scissors } from 'lucide-react'
import type { EditorView } from '@tiptap/pm/view'
import { useDocs } from '../../store/documents'
import { useWords, wordSession } from '../../store/words'
import { inTable } from '../../word/commands'
import { selectedPicture } from '../../word/pictureSize'
import { isTracking, trackedDelete, trackedReplace } from '../../word/track'
import { useBlockUi } from './blockCommands'
import { spellingItems } from './CommandStrip'
import { PopMenu, type MenuItem } from './PopMenu'
import { findWordCommand, runWordCommand } from './wordCommands'

const IN_TABLE = ['word.rowAbove', 'word.rowBelow', 'word.colLeft', 'word.colRight', 'word.deleteRow', 'word.deleteColumn', 'word.mergeCells', 'word.splitCell']
const ELSEWHERE = ['word.insertTable', 'word.insertPicture']
const PICTURE = ['word.pictureSize']
const NOTHING_SELECTED = 'Select some words first.'

/**
 * Runs the browser's own clipboard command on the page, which the editor answers as it does Ctrl+X, Ctrl+C and Ctrl+V.
 * A page may cut and copy on a click, but not read the clipboard, so Paste is asked of the main process.
 */
function clipboard(view: EditorView, what: 'cut' | 'copy' | 'paste'): void {
  view.focus()
  if (what === 'paste') void window.press.spelling.paste()
  else document.execCommand(what)
}

/** Cut with Track changes on: the words go on the clipboard and stay on the page marked deleted. */
function cut(view: EditorView): void {
  if (!isTracking(view.state)) return clipboard(view, 'cut')
  const { from, to } = view.state.selection
  clipboard(view, 'copy')
  trackedDelete(view, from, to)
}

export function WordMenu(): JSX.Element | null {
  const at = useBlockUi((s) => s.context)
  const tg = useDocs((s) => s.focused)
  const id = useWords((s) => s.focused)
  const s = wordSession(id)
  if (!at || tg || !s) return null
  const view = s.editor.view
  const empty = view.state.selection.empty
  const spelling = at.spell ? spellingItems(view, at.spell, trackedReplace) : []
  const edit: MenuItem[] = [
    { id: 'word.menu.cut', label: 'Cut', hint: 'Ctrl+X', icon: Scissors, blocked: empty ? NOTHING_SELECTED : null, rule: spelling.length > 0, run: () => cut(view) },
    { id: 'word.menu.copy', label: 'Copy', hint: 'Ctrl+C', icon: Copy, blocked: empty ? NOTHING_SELECTED : null, run: () => clipboard(view, 'copy') },
    { id: 'word.menu.paste', label: 'Paste', hint: 'Ctrl+V', icon: ClipboardPaste, run: () => clipboard(view, 'paste') }
  ]
  const here = (selectedPicture(view.state) ? PICTURE : inTable(view.state) ? IN_TABLE : ELSEWHERE).map((cid, k): MenuItem => {
    const c = findWordCommand(cid)!
    return { id: c.id, label: c.label, hint: c.hint, icon: c.icon, title: c.what ? `${c.label}: ${c.what}` : c.label, blocked: c.why?.(s) ?? null, rule: k === 0, run: () => void runWordCommand(c) }
  })
  return (
    <PopMenu
      at={at}
      label="Word document commands"
      items={[...spelling, ...edit, ...here]}
      onClose={(refocus) => {
        useBlockUi.setState({ context: null })
        if (refocus && !view.isDestroyed) view.focus()
      }}
    />
  )
}
