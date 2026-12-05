/**
 * What the shell registers itself: the built-in commands and their shortcuts, the toolbar and status-bar items, the top-bar
 * readouts (the focused document's), and Settings › Appearance. Opening and saving documents registers itself in
 * pages/write/fileCommands.tsx.
 */
import { Minus, Plus } from 'lucide-react'
import type { AgentMode } from '@shared/api'
import { ZOOM_MAX, ZOOM_MIN } from '@shared/settings'
import { SELF_APP_ID, WORKS_APPS } from '@shared/works'
import { appInfo } from './appInfo'
import { AppearanceTab } from './features/theme/AppearanceTab'
import { useDocs } from './store/documents'
import { useWords } from './store/words'
import { goToNextIssue } from './store/nav'
import { installPageCommands, setPage, usePages } from './store/pages'
import { StylePopover } from './features/styleList'
import { usePdfs } from './store/pdfs'
import { setUi, usePdfUi } from './store/pdfUi'
import { useSelection } from './store/selection'
import { updateSettings, useSettings } from './store/settings'
import { resetZoom, toggleFocusMode, zoomBy } from './store/view'
import { Chip } from './ui/Chip'
import { AGENT_MODES, AgentsSwitch, setAgentMode } from './ui/AgentsSwitch'
import { modalOpen } from './ui/dialogs'
import { matchKeys, typesText } from './ui/keys'
import { openPalette } from './ui/Palette'
import { CountsPopover, DocsPopover } from './ui/readouts'
import { cycleRegion } from './ui/regions'
import {
  allKeys,
  commandAvailable,
  registerBottomItem,
  registerCommand,
  registerReadout,
  registerSettingsTab,
  runCommand,
  useRegistry
} from './ui/registry'
import { openSettings } from './ui/SettingsPopup'
import { openShortcuts } from './ui/ShortcutsDialog'
import { openWorksApp } from './ui/Spine'

/** The focused document's info, or undefined when none is open. */
const useFocused = () => useDocs((s) => s.docs.find((d) => d.id === s.focused))
/** The Word document in front, when one is. */
const useFocusedWord = () => useWords((s) => s.docs.find((d) => d.id === s.focused))

function Version(): JSX.Element {
  return <span className="ver">{appInfo().version}</span>
}

/** The document zoom: smaller, the percent (click for 100 %), larger. The same as Ctrl+-, Ctrl+0 and Ctrl+=. */
function ZoomControl(): JSX.Element | null {
  const zoom = useSettings((s) => s.settings.view.zoom)
  // The PDF page has its own zoom in the Viewer; this one zooms the Write editor, so it is not shown there.
  const onPdf = usePages((s) => s.page === 'pdf')
  if (onPdf) return null
  return (
    <span className="zoom" role="group" aria-label="Document zoom">
      <button type="button" className="iconbtn" data-command="view.zoomOut" aria-label="Zoom out" disabled={zoom <= ZOOM_MIN} data-why={`The document is already at the smallest zoom, ${ZOOM_MIN} %.`} onClick={() => runCommand('view.zoomOut')}>
        <Minus />
      </button>
      <button type="button" className="zoom-val num" data-command="view.zoomReset" aria-label={`Zoom ${zoom} %. Click for 100 %`} onClick={() => runCommand('view.zoomReset')}>
        {zoom} %
      </button>
      <button type="button" className="iconbtn" data-command="view.zoomIn" aria-label="Zoom in" disabled={zoom >= ZOOM_MAX} data-why={`The document is already at the largest zoom, ${ZOOM_MAX} %.`} onClick={() => runCommand('view.zoomIn')}>
        <Plus />
      </button>
    </span>
  )
}

function isEditable(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false
  if (t.isContentEditable) return true
  if (t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return true
  return t instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'button', 'color'].includes(t.type)
}

/** Runs the command whose shortcut was pressed. Shortcuts pause while a dialog is open. */
function onKeyDown(e: KeyboardEvent): void {
  if (e.defaultPrevented || modalOpen()) return
  const editable = isEditable(e.target)
  for (const c of Object.values(useRegistry.getState().commands)) {
    const hit = allKeys(c).find((k) => matchKeys(k, e))
    if (hit === undefined) continue
    if (editable && typesText(hit)) continue
    if (!commandAvailable(c)) continue
    e.preventDefault()
    runCommand(c.id)
    return
  }
}

const hasDoc = (): boolean => !!useDocs.getState().focused

export function installShell(): void {
  installPageCommands()

  registerCommand({ id: 'palette.open', label: 'Command palette', keys: 'Ctrl+K', altKeys: ['Alt+Q'], group: 'View', run: openPalette })
  registerCommand({ id: 'help.shortcuts', label: 'All shortcuts', keys: '?', group: 'View', run: openShortcuts })
  registerCommand({ id: 'settings.open', label: 'Settings', group: 'View', run: () => openSettings() })
  registerCommand({ id: 'settings.appearance', label: 'Appearance: theme and app colour', group: 'View', run: () => openSettings('appearance') })
  registerCommand({ id: 'settings.general', label: 'General: profile, work folder and start', group: 'View', run: () => openSettings('general') })
  // The spine's switcher, in the palette too: open another Works app (or bring its window forward).
  for (const a of WORKS_APPS) {
    if (a.id !== SELF_APP_ID) registerCommand({ id: `works.open.${a.id}`, label: `Open ${a.name}`, group: 'View', run: () => openWorksApp(a.id) })
  }
  for (const m of AGENT_MODES) {
    registerCommand({ id: `agents.${m.mode}`, label: `Agents: ${m.label.toLowerCase()}`, group: 'View', run: () => setAgentMode(m.mode) })
  }

  // Moving about the window and the document.
  registerCommand({ id: 'view.nextPane', label: 'Next pane or bar', keys: 'F6', group: 'View', run: () => cycleRegion(1) })
  registerCommand({ id: 'view.prevPane', label: 'Previous pane or bar', keys: 'Shift+F6', group: 'View', run: () => cycleRegion(-1) })
  registerCommand({
    id: 'view.focus',
    label: 'Focus: hide the panes and bars',
    keys: 'F11',
    group: 'View',
    // One command for both pages: on the PDF page it hides the Pages and Tools panes and the bars (Esc brings them back).
    when: () => {
      const page = usePages.getState().page
      return page === 'write' || (page === 'pdf' && !!usePdfs.getState().focused)
    },
    why: 'Focus is for the Write page, or the PDF page with a PDF open.',
    run: () => (usePages.getState().page === 'pdf' ? setUi({ focusMode: !usePdfUi.getState().focusMode }) : toggleFocusMode())
  })
  registerCommand({ id: 'view.zoomIn', label: 'Zoom in', keys: 'Ctrl+=', altKeys: ['Ctrl++'], group: 'View', run: () => zoomBy(1) })
  registerCommand({ id: 'view.zoomOut', label: 'Zoom out', keys: 'Ctrl+-', group: 'View', run: () => zoomBy(-1) })
  registerCommand({ id: 'view.zoomReset', label: 'Zoom to 100 %', keys: 'Ctrl+0', group: 'View', run: resetZoom })
  registerCommand({ id: 'issues.next', label: 'Go to the next issue', keys: 'F8', group: 'Proof', when: hasDoc, why: 'Open a document first.', run: goToNextIssue })

  registerSettingsTab({ id: 'appearance', label: 'Appearance', order: 20, Component: AppearanceTab })

  registerBottomItem({ id: 'zoom', side: 'left', order: 50, Component: ZoomControl })
  registerBottomItem({ id: 'agents', side: 'right', order: 10, Component: AgentsSwitch })
  registerBottomItem({ id: 'version', side: 'right', order: 100, Component: Version })

  // Pages comes back with the paged view (brief 04): the Draft view has no pages to count.
  // The DOC readout names the file on screen (a PDF on the PDF page); its popover lists the open documents.
  registerReadout({
    id: 'doc',
    label: 'Doc',
    order: 10,
    scope: 'any',
    action: 'List the open documents',
    Popover: DocsPopover,
    useValue: () => {
      const doc = useFocused()
      const word = useFocusedWord()
      const docs = useDocs((s) => s.docs)
      const words = useWords((s) => s.docs)
      const pdfs = usePdfs((s) => s.docs)
      const pdfFocused = usePdfs((s) => s.focused)
      const page = usePages((s) => s.page)
      const pdfName = pdfs.find((p) => p.id === pdfFocused)?.name
      const all = [...docs.map((d) => d.name), ...words.map((d) => d.name), ...pdfs.map((p) => p.name)]
      // The PDF page names its own file, or nothing: the Write document is not what is on screen there.
      const text = page === 'pdf' ? (pdfName ?? '—') : (doc?.name ?? word?.name ?? (all.length ? all[all.length - 1] : '—'))
      return { text, title: all.length > 1 ? all.join('\n') : undefined }
    }
  })
  // The style the document in front prints in; a click opens the style list to change it.
  registerReadout({
    id: 'style',
    label: 'Style',
    order: 20,
    action: 'Change the style',
    Popover: StylePopover,
    useValue: () => {
      const tg = useFocused()
      const word = useFocusedWord()
      if (tg?.unknownStyle) return { text: tg.style, tone: 'warn', title: `${tg.unknownStyle} isn't a LeafWorks style, so this document prints as ${tg.style}. Click to choose a style.` }
      return tg?.style ?? (word ? 'Word document' : '—')
    }
  })
  registerCommand({
    id: 'style.change',
    label: 'Change the style',
    group: 'Write',
    when: hasDoc,
    why: 'Open a TG document first.',
    run: () => {
      if (usePages.getState().page === 'pdf') setPage('write')
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.topbar [data-readout="style"]')?.click())
    }
  })
  registerReadout({
    id: 'words',
    label: 'Words',
    order: 40,
    mono: true,
    action: 'Show the counts',
    Popover: CountsPopover,
    useValue: () => {
      const tg = useFocused()
      const word = useFocusedWord()
      const selected = useSelection((s) => s.words)
      const d = tg ?? word
      if (!d) return '—'
      const total = d.words.toLocaleString('en-US')
      if (!tg) return total
      return selected > 0 ? `${selected.toLocaleString('en-US')} / ${total}` : total
    }
  })
  registerReadout({
    id: 'issues',
    label: 'Issues',
    order: 50,
    mono: true,
    action: 'Go to the next issue (F8)',
    onClick: () => runCommand('issues.next'),
    useValue: () => {
      const r = useFocused()?.issues
      if (!r) return '—'
      return { text: String(r.errors + r.warnings), tone: r.errors > 0 ? 'error' : r.warnings > 0 ? 'warn' : undefined }
    }
  })

  window.addEventListener('keydown', onKeyDown)
}
