/**
 * Opening, saving and closing documents: the commands and their shortcuts, the bottom bar's NEW and OPEN, files
 * given at start or by a second launch, drag and drop, changes made on disk, and closing the window.
 */
import { FilePlus, FolderOpen } from 'lucide-react'
import { openPath, openRequests } from '../../features/open/openPath'
import { importPackage } from '../../features/packages'
import { closeAll, closeDocument, focusedSession, newDocument, onDiskChange, redo, saveDocument, saveDocumentAs, undo, useDocs } from '../../store/documents'
import { cycleDocument } from '../../store/nav'
import { closeAllPdfs, closePdf, focusedPdf, redoPdf, savePdf, undoPdf, usePdfs } from '../../store/pdfs'
import { setUi } from '../../store/pdfUi'
import { setPage, usePages } from '../../store/pages'
import { registerBottomItem, registerCommand } from '../../ui/registry'
import { openFind } from './EditorPane'
import { openHistory } from './HistoryDialog'

/** Opens files by path, each by its extension (src/renderer/features/open/openPath.ts). */
export async function openPaths(paths: string[]): Promise<void> {
  for (const p of paths) await openPath(p)
}

/** Import a package: pick a .leafworks (or .press) file, confirm the folder, unpack it and open its document. */
export async function pickAndImport(): Promise<void> {
  const doc = await importPackage()
  if (doc) await openPaths([doc])
}

/** The PDF page is showing a PDF: file commands act on it rather than on the focused document. */
const onPdf = (): boolean => usePages.getState().page === 'pdf' && !!focusedPdf()

export async function pickAndOpen(): Promise<void> {
  const paths = await window.press.files.pickOpen('any')
  if (paths?.length) await openPaths(paths)
}

function newDoc(): void {
  newDocument()
  setPage('write')
}

const hasDoc = (): boolean => !!useDocs.getState().focused || onPdf()

function NewButton(): JSX.Element {
  return (
    <button type="button" className="btn" data-file-action="new" title="New document (Ctrl+N)" onClick={newDoc}>
      <FilePlus />
      <span className="lbl">New</span>
    </button>
  )
}

function OpenButton(): JSX.Element {
  return (
    <button type="button" className="btn" data-file-action="open" title="Open a document or PDF (Ctrl+O)" onClick={() => void pickAndOpen()}>
      <FolderOpen />
      <span className="lbl">Open</span>
    </button>
  )
}

export function installFileCommands(): void {
  registerCommand({ id: 'file.new', label: 'New document', keys: 'Ctrl+N', group: 'File', run: newDoc })
  registerCommand({ id: 'file.open', label: 'Open a document or PDF', keys: 'Ctrl+O', group: 'File', run: pickAndOpen })
  registerCommand({ id: 'file.importPackage', label: 'Import a package', group: 'File', run: pickAndImport })
  registerCommand({ id: 'file.save', label: 'Save', keys: 'Ctrl+S', group: 'File', when: hasDoc, why: 'Open a document first.', run: async () => void (await (onPdf() ? savePdf() : saveDocument())) })
  registerCommand({ id: 'file.saveAs', label: 'Save as', keys: 'Ctrl+Shift+S', group: 'File', when: hasDoc, why: 'Open a document first.', run: async () => void (await (onPdf() ? savePdf(undefined, { as: true }) : saveDocumentAs())) })
  registerCommand({
    id: 'file.close',
    label: 'Close the document',
    keys: 'Ctrl+W',
    group: 'File',
    when: hasDoc,
    why: 'Open a document first.',
    run: async () => void (await (onPdf() ? closePdf(usePdfs.getState().focused!) : closeDocument(useDocs.getState().focused!)))
  })
  registerCommand({ id: 'doc.next', label: 'Next document', keys: 'Ctrl+Tab', altKeys: ['Ctrl+F6'], group: 'File', when: () => useDocs.getState().docs.length > 1, why: 'Only one document is open.', run: () => cycleDocument(1) })
  registerCommand({ id: 'doc.prev', label: 'Previous document', keys: 'Ctrl+Shift+Tab', altKeys: ['Ctrl+Shift+F6'], group: 'File', when: () => useDocs.getState().docs.length > 1, why: 'Only one document is open.', run: () => cycleDocument(-1) })
  registerCommand({
    id: 'edit.find',
    label: 'Find',
    keys: 'Ctrl+F',
    group: 'Write',
    when: hasDoc,
    why: 'Open a document first.',
    run: () => {
      if (usePages.getState().page === 'pdf' && usePdfs.getState().focused) setUi({ findOpen: true })
      else (setPage('write'), openFind(false))
    }
  })
  registerCommand({ id: 'edit.replace', label: 'Find and replace', keys: 'Ctrl+H', group: 'Write', when: () => !!useDocs.getState().focused, why: 'Open a document first.', run: () => (setPage('write'), openFind(true)) })
  registerCommand({ id: 'edit.undo', label: 'Undo', group: 'Write', when: hasDoc, why: 'Open a document first.', run: () => (onPdf() ? undoPdf() : undo()) })
  registerCommand({ id: 'edit.redo', label: 'Redo', group: 'Write', when: hasDoc, why: 'Open a document first.', run: () => (onPdf() ? redoPdf() : redo()) })
  registerCommand({ id: 'doc.history', label: 'Document history: snapshots', group: 'File', when: () => !!focusedSession()?.path, why: 'Save the document first: history is kept for saved files.', run: () => openHistory(useDocs.getState().focused!) })

  registerBottomItem({ id: 'new', side: 'left', order: 10, Component: NewButton })
  registerBottomItem({ id: 'open', side: 'left', order: 20, Component: OpenButton })

  window.press.app.onOpenFiles((requests) => void openRequests(requests))
  window.press.files.onChanged((c) => void onDiskChange(c.path, c.text))
  window.press.app.onCloseRequested(() => {
    void closeAll().then((ok) => (ok ? closeAllPdfs() : false)).then((ok) => window.press.app.allowClose(ok))
  })

  // Drop .md and .pdf files on the window to open them.
  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
  })
  window.addEventListener('drop', (e) => {
    const files = [...(e.dataTransfer?.files ?? [])]
    if (!files.length) return
    e.preventDefault()
    void openPaths(files.map((f) => window.press.files.pathFor(f)).filter(Boolean))
  })

  void window.press.app.startFiles().then((requests) => (requests.length ? openRequests(requests) : undefined))
}
