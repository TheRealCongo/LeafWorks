// The PDF tools in one list. The Tools pane draws it in five bands and the palette gets each tool as a command in the
// same group ("Organize: Merge PDFs"). A tool that changes the file is off, with the reason, on a PDF Press can't change.
import type { ComponentType } from 'react'
import {
  ClipboardPaste,
  Crop,
  EyeOff,
  FilePlus,
  FileText,
  Files,
  Highlighter,
  ImagePlus,
  Info,
  Layers,
  Merge,
  Pencil,
  PenLine,
  Printer,
  Shrink,
  FileType,
  Archive,
  LockKeyhole,
  LockKeyholeOpen,
  FileKey,
  RotateCcw,
  RotateCw,
  Scissors,
  ShieldCheck,
  Split,
  Stamp,
  StickyNote,
  TextCursorInput,
  Trash,
  Type,
  TextCursor,
  Copy,
  Hash,
  FileDown,
  ListChecks,
  Square,
  Circle,
  Cloud,
  Minus,
  MoveUpRight,
  Link,
  Link2,
  FileUp,
  Volume2,
  ListEnd,
  Square as StopIcon,
  FolderSearch,
  ScanText,
  ListOrdered,
  Accessibility
} from 'lucide-react'
import { fromImages, isImageFile } from '@shared/pdf/pageOps'
import { flattenForm } from '@shared/pdf/forms'
import { CST_RED_COMMENT } from '@shared/pdf/cst'
import { pdfToDrafts } from '@shared/pdf/toDoc'
import { redAnchors } from '@shared/cst/redAnchors'
import { notify } from '../../store/notices'
import { setPage, usePages } from '../../store/pages'
import { focusedWord, printWord } from '../../store/words'
import { reduceSize } from './reduceSize'
import { convertToWord } from './toWordDoc'
import { bakedBytes, focusedPdf, openNewPdf, openPdf, patchPdf, suggestName, transform, usePdfs, type PdfDoc } from '../../store/pdfs'
import { readDigitalId, signPdf } from '@shared/pdf/certSign'
import { claimNote, keepClaim, type ClaimOutcome } from '@shared/pdf/pdfaConvert'
import { promptText } from '../../ui/dialogs'
import { currentDoc, newDocument, newDocumentFromText } from '../../store/documents'
import { addComments } from '../../store/review'
import { setTool, setUi, usePdfUi, type FillKind } from '../../store/pdfUi'
import { Cancelled, runWithProgress } from '../../store/progress'
import { modalOpen } from '../../ui/dialogs'
import { registerCommand } from '../../ui/registry'
import { chooseSignature } from './Viewer'
import { openDialog } from './dialogs/host'
import { deleteSelected, insertBlank, insertFromFile, movePagesPrompt, rotatePages } from './pageActions'
import { pickStamp } from './StampMenu'
import { REVIEW_TOOLS } from './reviewTools'

export type Band = 'Organize' | 'Mark up' | 'Forms and sign' | 'Protect' | 'Convert' | 'Read aloud'
export const BANDS: Band[] = ['Organize', 'Mark up', 'Forms and sign', 'Protect', 'Convert', 'Read aloud']

export interface PdfTool {
  id: string
  band: Band
  label: string
  icon: ComponentType
  /** False for tools that need no open PDF (merge, new PDF from pictures). */
  needsDoc?: boolean
  /** True when the tool changes the PDF, so it is off for a PDF Press can't change. */
  edits?: boolean
  run: (d: PdfDoc | undefined) => void | Promise<void>
}

const fill = (kind: FillKind) => (): void => setUi({ fill: kind, tool: 'fill' })

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/**
 * Converts the PDF to a TG draft and opens it in Write as a new unsaved document. A PDF with CST highlights keeps
 * them: yellow blocks are left out, red blocks get a review comment, and each run of green blocks opens as a draft
 * of its own, with a pointer to it in the main draft. A PDF without them converts as it always did.
 */
export async function convertToDocument(d: PdfDoc): Promise<void> {
  const bytes = await bakedBytes(d.id)
  if (!bytes) return
  try {
    const out = await runWithProgress(
      'Converting to a document',
      async (signal) => {
        const result = await pdfToDrafts(bytes, { password: d.password, title: undefined })
        if (signal.aborted) throw new Cancelled()
        return result
      },
      { cancellable: true }
    )
    if (out.cut > 0 && !out.blocks && !out.drafts.length) {
      notify('warn', 'Every block of text was highlighted yellow (cut), so nothing is left to convert. Take some yellow highlights off and convert again.')
      return
    }
    if (!out.main.trim() && !out.drafts.length) {
      notify('warn', "LeafWorks found no text to convert. This PDF may be scanned pictures; the text can't be read without OCR.")
      return
    }
    // Drafts of their own first, then the main draft, so the main draft is the one in front.
    for (const draft of out.drafts) newDocumentFromText(draft.text)
    const id = out.reds.length ? newDocumentFromText(out.main) : newDocument(out.main)
    let commented = 0
    const doc = out.reds.length ? currentDoc(id) : null
    if (doc) commented = addComments(id, redAnchors(doc, out.reds).map((anchor) => ({ anchor, text: CST_RED_COMMENT })))
    setPage('write')
    const missing = d.noText.length
    const cst = [
      out.cut ? ` Left out ${plural(out.cut, 'yellow block')}.` : '',
      commented ? ` Commented ${plural(commented, 'red block')} "${CST_RED_COMMENT}".` : '',
      out.drafts.length ? ` Moved ${plural(out.drafts.length, 'green part')} to ${out.drafts.length === 1 ? 'a draft' : 'drafts'} of ${out.drafts.length === 1 ? 'its' : 'their'} own: ${out.drafts.map((x) => x.title).join(', ')}.` : ''
    ].join('')
    notify('ok', `Converted ${d.name} to a draft.${cst} Check the places marked "check" before you rely on it.${missing ? ` ${missing} page${missing === 1 ? ' has' : 's have'} no text and ${missing === 1 ? 'was' : 'were'} left out.` : ''}`)
  } catch (e) {
    if (e instanceof Cancelled) notify('info', 'Convert cancelled.')
    else notify('error', `LeafWorks couldn't convert ${d.name}: ${e instanceof Error ? e.message : String(e)}`)
  }
}

/**
 * Add a picture: a PNG or JPG placed where the page is clicked, then moved or resized like a signature, and drawn into
 * the page itself when the PDF is saved.
 */
async function addPicture(): Promise<void> {
  const paths = await window.press.pdf.pick('image')
  if (!paths?.[0]) return
  try {
    const { bytes } = await window.press.pdf.read(paths[0])
    if (!isImageFile(bytes)) throw new Error("That file isn't a PNG or JPG picture.")
    setUi({ tool: 'signature', signature: bytes })
    notify('info', 'Click the page where the picture goes. Drag it to move it, or its corner to resize it.')
  } catch (e) {
    notify('error', e instanceof Error ? e.message : String(e))
  }
}

async function newFromPictures(): Promise<void> {
  const paths = await window.press.pdf.pick('image')
  if (!paths?.length) return
  try {
    const images = await Promise.all(paths.map(async (p) => (await window.press.pdf.read(p)).bytes))
    const bytes = await fromImages(images)
    await openNewPdf('Pictures.pdf', bytes)
    setPage('pdf')
  } catch (e) {
    notify('error', e instanceof Error ? e.message : String(e))
  }
}

async function newFromClipboard(): Promise<void> {
  const png = await window.press.pdf.clipboardImage()
  if (!png) {
    notify('info', 'There is no picture on the clipboard.')
    return
  }
  try {
    await openNewPdf('Clipboard.pdf', await fromImages([png]))
    setPage('pdf')
  } catch (e) {
    notify('error', e instanceof Error ? e.message : String(e))
  }
}

export const TOOLS: PdfTool[] = [
  { id: 'rotate-left', band: 'Organize', label: 'Rotate pages left', icon: RotateCcw, edits: true, run: (d) => void (d && rotatePages(d.id, -90)) },
  { id: 'rotate-right', band: 'Organize', label: 'Rotate pages right', icon: RotateCw, edits: true, run: (d) => void (d && rotatePages(d.id, 90)) },
  { id: 'delete-pages', band: 'Organize', label: 'Delete pages', icon: Trash, edits: true, run: (d) => void (d && deleteSelected(d.id)) },
  { id: 'insert-blank', band: 'Organize', label: 'Insert a blank page', icon: FilePlus, edits: true, run: (d) => void (d && insertBlank(d.id)) },
  { id: 'insert-from', band: 'Organize', label: 'Insert pages from a PDF', icon: Files, edits: true, run: (d) => void (d && insertFromFile(d.id)) },
  { id: 'move-pages', band: 'Organize', label: 'Move pages', icon: Layers, edits: true, run: (d) => void (d && movePagesPrompt(d.id)) },
  { id: 'extract', band: 'Organize', label: 'Extract pages', icon: Scissors, run: (d) => d && openDialog({ kind: 'extract', docId: d.id }) },
  { id: 'replace', band: 'Organize', label: 'Replace pages', icon: Copy, edits: true, run: (d) => d && openDialog({ kind: 'replace', docId: d.id }) },
  { id: 'crop', band: 'Organize', label: 'Crop pages', icon: Crop, edits: true, run: (d) => d && openDialog({ kind: 'crop', docId: d.id }) },
  { id: 'merge', band: 'Organize', label: 'Merge PDFs', icon: Merge, needsDoc: false, run: (d) => openDialog({ kind: 'merge', docId: d?.id }) },
  { id: 'split', band: 'Organize', label: 'Split PDF', icon: Split, run: (d) => d && openDialog({ kind: 'split', docId: d.id }) },
  { id: 'search-files', band: 'Organize', label: 'Search PDFs in a folder', icon: FolderSearch, needsDoc: false, run: () => openDialog({ kind: 'searchfiles' }) },
  { id: 'actions', band: 'Organize', label: 'Actions (run steps on many PDFs)', icon: ListOrdered, needsDoc: false, run: () => openDialog({ kind: 'actions' }) },
  { id: 'from-pictures', band: 'Organize', label: 'New PDF from pictures', icon: ImagePlus, needsDoc: false, run: () => newFromPictures() },
  { id: 'from-clipboard', band: 'Organize', label: 'New PDF from the clipboard', icon: ClipboardPaste, needsDoc: false, run: () => newFromClipboard() },

  { id: 'highlight', band: 'Mark up', label: 'Highlight', icon: Highlighter, edits: true, run: () => setTool('highlight') },
  { id: 'note', band: 'Mark up', label: 'Note', icon: StickyNote, edits: true, run: () => setTool('note') },
  { id: 'free-text', band: 'Mark up', label: 'Free text', icon: Type, edits: true, run: () => setTool('text') },
  { id: 'edit-text', band: 'Mark up', label: 'Edit text', icon: TextCursor, edits: true, run: () => setTool('edittext') },
  { id: 'ink', band: 'Mark up', label: 'Ink', icon: Pencil, edits: true, run: () => setTool('ink') },
  { id: 'shape-rectangle', band: 'Mark up', label: 'Rectangle', icon: Square, edits: true, run: () => setUi({ tool: 'shape', shape: 'square' }) },
  { id: 'shape-oval', band: 'Mark up', label: 'Oval', icon: Circle, edits: true, run: () => setUi({ tool: 'shape', shape: 'circle' }) },
  { id: 'shape-cloud', band: 'Mark up', label: 'Cloud', icon: Cloud, edits: true, run: () => setUi({ tool: 'shape', shape: 'cloud' }) },
  { id: 'shape-line', band: 'Mark up', label: 'Line', icon: Minus, edits: true, run: () => setUi({ tool: 'shape', shape: 'line' }) },
  { id: 'shape-arrow', band: 'Mark up', label: 'Arrow', icon: MoveUpRight, edits: true, run: () => setUi({ tool: 'shape', shape: 'arrow' }) },
  { id: 'stamp', band: 'Mark up', label: 'Stamp', icon: Stamp, edits: true, run: () => void pickStamp() },
  { id: 'add-link', band: 'Mark up', label: 'Add a link', icon: Link, edits: true, run: () => { setUi({ tool: 'link' }); notify('info', 'Drag a box over the page where the link goes.') } },
  { id: 'edit-links', band: 'Mark up', label: 'Edit links', icon: Link2, run: (d) => d && openDialog({ kind: 'links', docId: d.id }) },
  { id: 'notes-list', band: 'Mark up', label: 'Notes list', icon: ListChecks, run: () => setUi({ toolsTab: 'notes' }) },
  { id: 'accessibility', band: 'Protect', label: 'Accessibility check', icon: Accessibility, run: (d) => d && openDialog({ kind: 'access', docId: d.id }) },
  { id: 'read-page', band: 'Read aloud', label: 'Read this page aloud', icon: Volume2, run: (d) => void (d && import('./readAloud').then((m) => m.readAloud(d, false))) },
  { id: 'read-to-end', band: 'Read aloud', label: 'Read to the end aloud', icon: ListEnd, run: (d) => void (d && import('./readAloud').then((m) => m.readAloud(d, true))) },
  { id: 'stop-reading', band: 'Read aloud', label: 'Stop reading', icon: StopIcon, needsDoc: false, run: () => void import('./readAloud').then((m) => m.stopReading()) },
  { id: 'summarize-comments', band: 'Mark up', label: 'Summarize comments in a PDF', icon: FileText, run: (d) => void (d && import('./commentFiles').then((m) => m.summarize(d))) },
  { id: 'export-comments', band: 'Mark up', label: 'Export comments (FDF, XFDF)', icon: FileDown, run: (d) => void (d && import('./commentFiles').then((m) => m.exportFile(d))) },
  { id: 'import-comments', band: 'Mark up', label: 'Import comments (FDF, XFDF)', icon: FileUp, edits: true, run: (d) => void (d && import('./commentFiles').then((m) => m.importFile(d))) },

  { id: 'forms', band: 'Forms and sign', label: 'Form fields', icon: TextCursorInput, run: () => setUi({ toolsTab: 'forms' }) },
  { id: 'signature', band: 'Forms and sign', label: 'Sign with a picture of your signature', icon: PenLine, edits: true, run: () => void chooseSignature() },
  { id: 'add-picture', band: 'Mark up', label: 'Add a picture', icon: ImagePlus, edits: true, run: () => void addPicture() },
  { id: 'check-signatures', band: 'Forms and sign', label: 'Check signatures', icon: ShieldCheck, run: (d) => d && openDialog({ kind: 'signatures', docId: d.id }) },
  { id: 'sign-certificate', band: 'Forms and sign', label: 'Sign with a digital ID (.pfx)', icon: FileKey, edits: true, run: (d) => void (d && signWithCertificate(d)) },
  { id: 'add-text', band: 'Forms and sign', label: 'Add text', icon: Type, edits: true, run: fill('text') },
  { id: 'add-check', band: 'Forms and sign', label: 'Add a check mark', icon: Hash, edits: true, run: fill('check') },
  { id: 'add-cross', band: 'Forms and sign', label: 'Add a cross mark', icon: Hash, edits: true, run: fill('cross') },
  { id: 'add-date', band: 'Forms and sign', label: 'Add the date', icon: Hash, edits: true, run: fill('date') },
  {
    id: 'flatten',
    band: 'Forms and sign',
    label: 'Flatten the form',
    icon: Layers,
    edits: true,
    run: (d) => void (d && transform(d.id, 'Flatten the form', (b) => flattenForm(b), { cancellable: false }))
  },

  { id: 'mark-redaction', band: 'Protect', label: 'Mark for redaction', icon: EyeOff, edits: true, run: () => (setUi({ toolsTab: 'redact' }), setTool('redact')) },
  { id: 'apply-redactions', band: 'Protect', label: 'Apply redactions', icon: ShieldCheck, edits: true, run: (d) => d && openDialog({ kind: 'redact', docId: d.id }) },
  { id: 'sanitize', band: 'Protect', label: 'Remove hidden information', icon: ShieldCheck, edits: true, run: (d) => d && openDialog({ kind: 'sanitize', docId: d.id }) },
  { id: 'protect-password', band: 'Protect', label: 'Protect with a password', icon: LockKeyhole, edits: true, run: (d) => void (d && protectWithPassword(d)) },
  { id: 'remove-password', band: 'Protect', label: 'Remove the password', icon: LockKeyholeOpen, edits: true, run: (d) => d && removePassword(d) },
  { id: 'page-marks', band: 'Protect', label: 'Header, footer, watermark and numbers', icon: FileText, edits: true, run: (d) => d && openDialog({ kind: 'marks', docId: d.id }) },
  { id: 'properties', band: 'Protect', label: 'Properties', icon: Info, run: (d) => d && openDialog({ kind: 'properties', docId: d.id }) },

  { id: 'convert', band: 'Convert', label: 'Convert to a document', icon: FileText, run: (d) => void (d && convertToDocument(d)) },
  { id: 'convert-word', band: 'Convert', label: 'Convert to a Word document', icon: FileType, run: (d) => void (d && convertToWord(d)) },
  { id: 'pdfa', band: 'Convert', label: 'Save as PDF/A (archive)', icon: Archive, run: (d) => d && openDialog({ kind: 'pdfa', docId: d.id }) },
  { id: 'export', band: 'Convert', label: 'Export pages as pictures or text', icon: FileDown, run: (d) => d && openDialog({ kind: 'export', docId: d.id }) },
  { id: 'print', band: 'Convert', label: 'Print', icon: Printer, run: (d) => d && openDialog({ kind: 'print', docId: d.id }) },
  { id: 'reduce-size', band: 'Convert', label: 'Reduce file size', icon: Shrink, edits: true, run: (d) => void (d && reduceSize(d)) },
  { id: 'ocr', band: 'Convert', label: 'Recognize text (OCR)', icon: ScanText, edits: true, run: (d) => d && openDialog({ kind: 'ocr', docId: d.id }) },
  ...REVIEW_TOOLS
]

/**
 * Sign with a digital ID: a .pfx / .p12 file and its password. The document as it stands (marks drawn in) is signed and
 * saved as a new copy, which opens; the copy is not changed afterwards, since any change would break the signature.
 */
async function signWithCertificate(d: PdfDoc): Promise<void> {
  if (d.protect) {
    notify('warn', 'Remove the password first (Protect › Remove the password): LeafWorks signs files that are not password-protected.')
    return
  }
  const bytes = await bakedBytes(d.id)
  if (!bytes) return
  const picked = await window.press.files.pickOpen('any')
  if (!picked?.[0]) return
  const file = picked[0].split(/[\\/]/).pop() ?? 'the digital ID'
  let p12: Uint8Array
  try {
    p12 = await window.press.files.readBytes(picked[0])
  } catch (e) {
    notify('error', e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    return
  }
  const password = await promptText('Sign with a digital ID', `The password of ${file}`, '', { password: true, confirmLabel: 'Sign' })
  if (password === null) return
  let who: string
  try {
    who = readDigitalId(p12, password).name
  } catch (e) {
    notify('error', e instanceof Error ? e.message : String(e))
    return
  }
  const target = await window.press.pdf.pickSave(await suggestName(d, 'signed'))
  if (!target) return
  let pdfa: ClaimOutcome | null
  try {
    const done = await runWithProgress(
      'Signing',
      async () => {
        // An edited PDF/A file is made PDF/A again before it is signed: any change after signing breaks the signature.
        // An unchanged one is signed as it is, so it isn't rewritten (which would also break an earlier signature).
        const archive = bytes !== d.saved ? await keepClaim(bytes, d.archive) : { bytes, outcome: null }
        return { signed: await signPdf(archive.bytes, { p12, password, reason: `Signed by ${who}` }), pdfa: archive.outcome }
      },
      { cancellable: false }
    )
    await window.press.pdf.save(target, done.signed)
    pdfa = done.pdfa
  } catch (e) {
    notify('error', `LeafWorks couldn't sign ${d.name}: ${e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)}`)
    return
  }
  notify('ok', `Signed by ${who} and saved as ${target.split(/[\\/]/).pop()}.${pdfa ? ` ${claimNote(pdfa)}` : ''} Any change to that copy would break the signature, so save changes as a new file.`)
  await openPdf(target)
}

/**
 * Protect with a password: asked twice, then the PDF is encrypted with it (AES-256) when it is saved. The password
 * both opens the file and gives full rights.
 */
async function protectWithPassword(d: PdfDoc): Promise<void> {
  const first = await promptText('Protect with a password', 'The password that will open this PDF', '', { password: true, confirmLabel: 'Next' })
  if (!first) return
  const again = await promptText('Protect with a password', 'Type the password again', '', { password: true, confirmLabel: 'Protect' })
  if (again === null) return
  if (again !== first) {
    notify('error', "The two passwords weren't the same, so nothing was changed. Try again.")
    return
  }
  patchPdf(d.id, { protect: first })
  notify('ok', `${d.name} will be protected with this password when you save it. Keep the password safe: without it the file can't be opened.`)
}

function removePassword(d: PdfDoc): void {
  if (!d.protect) {
    notify('info', `${d.name} has no password.`)
    return
  }
  patchPdf(d.id, { protect: null })
  notify('ok', `${d.name} will be saved without a password.`)
}

/** Why a tool can't run on this PDF, or null. */
export function whyNot(t: PdfTool, d: PdfDoc | undefined): string | null {
  if (t.needsDoc !== false && !d) return 'Open a PDF first.'
  if (t.edits && d?.locked) return d.locked
  return null
}

/** Runs a tool by id on the focused PDF, after the same checks the button makes. */
export function runTool(id: string): void {
  const t = TOOLS.find((x) => x.id === id)
  const d = focusedPdf()
  if (!t) return
  const why = whyNot(t, d)
  if (why) {
    notify('warn', why)
    return
  }
  if (usePages.getState().page !== 'pdf') setPage('pdf')
  void t.run(d)
}

export function installPdfCommands(): void {
  // F11 (the shell's view.focus command) hides the panes and bars on this page; Esc brings them back.
  usePdfUi.subscribe((s) => {
    if (s.focusMode) document.documentElement.dataset.pdfFocus = '1'
    else delete document.documentElement.dataset.pdfFocus
  })
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && usePdfUi.getState().focusMode && !modalOpen()) setUi({ focusMode: false })
  })

  for (const t of TOOLS) {
    registerCommand({
      id: `pdf.${t.id}`,
      label: `${t.band}: ${t.label}`,
      when: () => (t.needsDoc === false ? true : !!usePdfs.getState().focused) && !whyNot(t, focusedPdf()),
      run: () => runTool(t.id)
    })
  }
  // One Print key for what is in front: the PDF on the PDF page, else the Word document on the Write page.
  const pdfInFront = (): boolean => usePages.getState().page === 'pdf' && !!usePdfs.getState().focused
  registerCommand({
    id: 'pdf.print.key',
    label: 'Print',
    keys: 'Ctrl+P',
    when: () => pdfInFront() || (usePages.getState().page === 'write' && !!focusedWord()),
    why: 'Open a PDF or a Word document first.',
    run: () => (pdfInFront() ? runTool('print') : void printWord())
  })
}
