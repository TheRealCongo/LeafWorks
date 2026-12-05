// The PDF page's open files. Each PDF is `bytes` (what the viewer shows: page changes and written marks applied)
// plus `pending` marks (drawn over the page, not yet written). Every change to `bytes` goes through
// src/shared/pdf; marks are written by `bake` before any byte-level tool and before saving. Undo and redo keep
// snapshots of both, so page operations and marks share one undo list until the file is saved.
import { create } from 'zustand'
import { newId } from '@shared/ids'
import { addAnnotations, markRedactions, type AnnotationItem, type RedactionItem, type ShapeKind } from '@shared/pdf/annotate'
import { PdfError } from '@shared/pdf/errors'
import { flattenForm } from '@shared/pdf/forms'
import { pdfInfo } from '@shared/pdf/info'
import { keepClaim, PASSWORD_OUTCOME } from '@shared/pdf/pdfaConvert'
import { applyPageOps, type PageOp } from '@shared/pdf/pageOps'
import { outputPath } from '@shared/pdf/outName'
import { readProperties } from '@shared/pdf/properties'
import { permissionsOf, protectPdf, unlockPdf } from '@shared/pdf/security'
import { burnIn, type BurnItem } from '@shared/pdf/sign'
import type { Rect } from '@shared/pdf/types'
import { chooseDialog, promptText } from '../ui/dialogs'
import { notify } from './notices'
import { Cancelled, runWithProgress } from './progress'
import { useSettings } from './settings'
import { bridgeDoc } from '../pages/pdf/viewerBridge'

// ---------------------------------------------------------------- marks

interface MarkBase {
  id: string
  /** From 1. */
  page: number
  author: string
  /** ISO time it was made. */
  made: string
}

export interface HighlightMark extends MarkBase {
  kind: 'highlight' | 'underline' | 'strike'
  rects: Rect[]
  color: string
  text?: string
}
export interface NoteMark extends MarkBase {
  kind: 'note'
  at: { x: number; y: number }
  text: string
  color: string
}
export interface TextBoxMark extends MarkBase {
  kind: 'text'
  rect: Rect
  text: string
  color: string
}
export interface InkMark extends MarkBase {
  kind: 'ink'
  strokes: { x: number; y: number }[][]
  color: string
  width: number
}
export interface StampMark extends MarkBase {
  kind: 'stamp'
  rect: Rect
  label?: string
  image?: Uint8Array
}
export interface SignatureMark extends MarkBase {
  kind: 'signature'
  rect: Rect
  png: Uint8Array
}
/** Text, a check mark, a cross mark or the date, drawn into the page on save. */
export interface BurnMark extends MarkBase {
  kind: 'burn'
  rect: Rect
  burn: 'text' | 'check' | 'cross' | 'date'
  text?: string
}
/** A rectangle, oval or cloud between two corners, or a line or arrow from `from` to `to` (the arrow points at `to`). */
export interface ShapeMark extends MarkBase {
  kind: 'shape'
  shape: ShapeKind
  from: { x: number; y: number }
  to: { x: number; y: number }
  color: string
  width: number
}
export interface RedactMark extends MarkBase {
  kind: 'redact'
  rects: Rect[]
  reason: string
}

export type Mark = HighlightMark | NoteMark | TextBoxMark | InkMark | StampMark | SignatureMark | BurnMark | RedactMark | ShapeMark

/** Marks drawn as a box that can be moved and resized until the file is saved. */
export type BoxMark = TextBoxMark | StampMark | SignatureMark | BurnMark

export const isHighlight = (m: Mark): m is HighlightMark => m.kind === 'highlight' || m.kind === 'underline' || m.kind === 'strike'
export const isBox = (m: Mark): m is BoxMark => m.kind === 'text' || m.kind === 'stamp' || m.kind === 'signature' || m.kind === 'burn'

/** What a caller gives to add a mark: the rest is filled in. */
export type NewMark = Mark extends infer M ? (M extends Mark ? Omit<M, 'id' | 'author' | 'made'> : never) : never

export interface Snap {
  bytes: Uint8Array
  pending: Mark[]
  label: string
}

export interface PdfDoc {
  id: string
  /** Null for a new PDF that has not been saved. */
  path: string | null
  name: string
  password?: string
  /** Why Press can't change this file (password, damage), or null. */
  locked: string | null
  /**
   * The password the file is encrypted with when it is saved (AES-256), or null to save it plain. A protected file
   * opened with its password is held decrypted in `bytes`, in memory only.
   */
  protect: string | null
  /** The protection the file on disk has (as `protect`), so a password added or removed counts as a change. */
  protectSaved: string | null
  bytes: Uint8Array
  /** The bytes as on disk, or null for a new PDF. */
  saved: Uint8Array | null
  pending: Mark[]
  /** Values typed into form fields in the viewer, not yet written. */
  formEdits: boolean
  /** Draw the form fields into the page and remove them in the saved file (the open copy keeps its fields). */
  flatten: boolean
  /** Changes when `bytes` change: the viewer loads the file again. */
  version: number
  page: number
  pages: number
  /** Pages with no text layer (scans), from 1. */
  noText: number[]
  fields: number
  signed: boolean
  standard: string | null
  /** The PDF/A claim as read when the file was opened ('PDF/A-1'), or null. Kept after Enable editing; never re-read. */
  archive: string | null
  undo: Snap[]
  redo: Snap[]
}

interface PdfState {
  docs: PdfDoc[]
  focused: string | null
}

export const usePdfs = create<PdfState>(() => ({ docs: [], focused: null }))

const MAX_UNDO = 30

export const pdfDoc = (id: string | null | undefined): PdfDoc | undefined => (id ? usePdfs.getState().docs.find((d) => d.id === id) : undefined)
export const focusedPdf = (): PdfDoc | undefined => pdfDoc(usePdfs.getState().focused)

export function isDirty(d: PdfDoc): boolean {
  return d.saved === null || d.bytes !== d.saved || d.pending.length > 0 || d.formEdits || d.protect !== d.protectSaved
}

export function patchPdf(id: string, p: Partial<PdfDoc>): void {
  usePdfs.setState((s) => ({ docs: s.docs.map((d) => (d.id === id ? { ...d, ...p } : d)) }))
}

const nameOf = (path: string | null): string => (path ? path.split(/[\\/]/).pop() || path : 'Untitled.pdf')

/** The name shown on notes, stamps and highlights. */
export function authorName(): string {
  return useSettings.getState().settings.profile.name.trim() || 'LeafWorks user'
}

/** Says why a change can't be made, as a notice, and returns false. */
function refuseIfLocked(d: PdfDoc | undefined): d is PdfDoc {
  if (!d) return false
  if (d.locked) {
    notify('warn', d.locked)
    return false
  }
  return true
}

// ---------------------------------------------------------------- undo

function snapshot(d: PdfDoc, label: string): Pick<PdfDoc, 'undo' | 'redo'> {
  return { undo: [...d.undo, { bytes: d.bytes, pending: d.pending, label }].slice(-MAX_UNDO), redo: [] }
}

export function undoPdf(id: string | null = usePdfs.getState().focused): void {
  const d = pdfDoc(id)
  const s = d?.undo[d.undo.length - 1]
  if (!d || !s) return
  const redo = [...d.redo, { bytes: d.bytes, pending: d.pending, label: s.label }]
  const bytesChanged = s.bytes !== d.bytes
  patchPdf(d.id, { undo: d.undo.slice(0, -1), redo, bytes: s.bytes, pending: s.pending, version: bytesChanged ? d.version + 1 : d.version })
  if (bytesChanged) void refresh(d.id)
}

export function redoPdf(id: string | null = usePdfs.getState().focused): void {
  const d = pdfDoc(id)
  const s = d?.redo[d.redo.length - 1]
  if (!d || !s) return
  const undo = [...d.undo, { bytes: d.bytes, pending: d.pending, label: s.label }]
  const bytesChanged = s.bytes !== d.bytes
  patchPdf(d.id, { redo: d.redo.slice(0, -1), undo, bytes: s.bytes, pending: s.pending, version: bytesChanged ? d.version + 1 : d.version })
  if (bytesChanged) void refresh(d.id)
}

// ---------------------------------------------------------------- marks

export function addMark(id: string, m: NewMark): string | null {
  const d = pdfDoc(id)
  if (!refuseIfLocked(d)) return null
  const mark = { ...m, id: newId('mk_'), author: authorName(), made: new Date().toISOString() } as Mark
  patchPdf(id, { ...snapshot(d, 'Add a mark'), pending: [...d.pending, mark] })
  return mark.id
}

export function updateMark(id: string, markId: string, change: Partial<Mark>): void {
  const d = pdfDoc(id)
  if (!d) return
  patchPdf(id, { ...snapshot(d, 'Change a mark'), pending: d.pending.map((m) => (m.id === markId ? ({ ...m, ...change } as Mark) : m)) })
}

export function removeMarks(id: string, ids: string[]): void {
  const d = pdfDoc(id)
  if (!d || ids.length === 0) return
  const drop = new Set(ids)
  patchPdf(id, { ...snapshot(d, 'Remove marks'), pending: d.pending.filter((m) => !drop.has(m.id)) })
}

/** Writes the pending marks, and form values typed in the viewer, into the bytes. */
async function writeMarks(bytes: Uint8Array, marks: Mark[]): Promise<Uint8Array> {
  let out = bytes
  const annots: AnnotationItem[] = []
  const reds: RedactionItem[] = []
  const burns: BurnItem[] = []
  let author = authorName()
  for (const m of marks) {
    author = m.author
    switch (m.kind) {
      case 'highlight':
      case 'underline':
      case 'strike':
        annots.push({ kind: m.kind, page: m.page, rects: m.rects, color: m.color, text: m.text })
        break
      case 'note':
        // The writer puts a note's icon 22 points left of the box it is given, with its top-left on the box's top.
        annots.push({ kind: 'note', page: m.page, rect: { x: m.at.x + 22, y: m.at.y - 1, w: 1, h: 1 }, text: m.text, color: m.color })
        break
      case 'text':
        annots.push({ kind: 'free_text', page: m.page, rect: m.rect, text: m.text, color: m.color })
        break
      case 'ink':
        annots.push({ kind: 'ink', page: m.page, strokes: m.strokes, width: m.width, color: m.color })
        break
      case 'shape':
        if (m.shape === 'line' || m.shape === 'arrow') annots.push({ kind: 'shape', shape: m.shape, page: m.page, from: m.from, to: m.to, width: m.width, color: m.color })
        else annots.push({ kind: 'shape', shape: m.shape, page: m.page, rect: { x: Math.min(m.from.x, m.to.x), y: Math.min(m.from.y, m.to.y), w: Math.abs(m.to.x - m.from.x), h: Math.abs(m.to.y - m.from.y) }, width: m.width, color: m.color })
        break
      case 'stamp':
        annots.push({ kind: 'stamp', page: m.page, rect: m.rect, label: m.label, image: m.image })
        break
      case 'redact':
        reds.push({ page: m.page, rects: m.rects, reason: m.reason })
        break
      case 'signature':
        burns.push({ kind: 'image', page: m.page, rect: m.rect, image: m.png })
        break
      case 'burn':
        burns.push(m.burn === 'text' ? { kind: 'text', page: m.page, rect: m.rect, text: m.text ?? '' } : m.burn === 'date' ? { kind: 'date', page: m.page, rect: m.rect, text: m.text } : { kind: m.burn, page: m.page, rect: m.rect })
        break
    }
  }
  if (annots.length) out = await addAnnotations(out, annots, { author })
  if (reds.length) out = await markRedactions(out, reds, { author })
  if (burns.length) out = await burnIn(out, burns)
  return out
}

/**
 * Writes pending marks and typed form values into the bytes so a byte-level tool can see them. The viewer loads the
 * file again afterwards, unless `quiet` says another change to the bytes follows at once.
 */
export async function bake(id: string, opts: { quiet?: boolean } = {}): Promise<boolean> {
  const d = pdfDoc(id)
  if (!d) return false
  let bytes = d.bytes
  if (d.formEdits) {
    const doc = d.locked ? null : bridgeDoc(id) // a view-only file never takes values typed into it
    if (doc) bytes = new Uint8Array(await doc.saveDocument())
    if (doc) bytes = await (await import('@shared/pdf/forms')).refreshAppearances(bytes) // values pdf.js saved without a look
  }
  try {
    if (d.pending.length) bytes = await writeMarks(bytes, d.pending)
  } catch (e) {
    notify('error', e instanceof PdfError ? e.message : `LeafWorks couldn't write the marks: ${e instanceof Error ? e.message : String(e)}`)
    return false
  }
  if (bytes !== d.bytes || d.pending.length) {
    patchPdf(id, { bytes, pending: [], formEdits: false, version: opts.quiet ? d.version : d.version + 1 })
    // Snapshots from before still hold the marks as pending, so undo can take them back.
  }
  return true
}

/** The PDF's bytes with pending marks and typed form values written in, for a tool that makes something else from them. */
export async function bakedBytes(id: string): Promise<Uint8Array | null> {
  if (!(await bake(id))) return null
  return pdfDoc(id)?.bytes ?? null
}

// ---------------------------------------------------------------- changing the bytes

/** Reads the page count, form fields and text layer again after the bytes changed. */
export async function refresh(id: string, opts: { text?: boolean } = {}): Promise<void> {
  const d = pdfDoc(id)
  if (!d || d.locked) return
  try {
    const info = await pdfInfo(d.bytes, { skipText: true })
    const props = await readProperties(d.bytes).catch(() => null)
    patchPdf(id, { pages: info.pageCount, fields: info.fields.length, signed: props?.signed ?? d.signed, standard: props?.standard ?? d.standard })
  } catch {
    // The viewer reports a file that can't be shown; the counts keep their last values.
  }
  if (opts.text !== false) scanText(id)
}

const scans = new Map<string, number>()

/** Finds the pages with no text layer, without blocking the first screen of a big file. */
export function scanText(id: string, delayMs?: number): void {
  const d = pdfDoc(id)
  if (!d || (d.locked && !d.password)) return
  window.clearTimeout(scans.get(id))
  const run = async (): Promise<void> => {
    const cur = pdfDoc(id)
    if (!cur) return
    try {
      const info = await pdfInfo(cur.bytes, { password: cur.password })
      patchPdf(id, { noText: info.hasTextLayer.flatMap((has, i) => (has ? [] : [i + 1])) })
    } catch {
      // Leave the list as it was.
    }
  }
  scans.set(id, window.setTimeout(() => void run(), delayMs ?? (d.pages > 30 ? 3000 : 0)))
}

/**
 * Runs a byte-level tool on the document: writes pending marks first, runs `fn`, and puts the result in as one undo
 * step. It shows the progress chip when slow, and a cancel leaves the document as it was.
 */
export async function transform(
  id: string,
  label: string,
  fn: (bytes: Uint8Array, signal: AbortSignal, relabel: (text: string) => void) => Promise<Uint8Array>,
  opts: { cancellable?: boolean } = {}
): Promise<boolean> {
  const before = pdfDoc(id)
  if (!refuseIfLocked(before)) return false
  if (!(await bake(id, { quiet: true }))) return false
  const d = pdfDoc(id)
  if (!before || !d) return false
  try {
    const out = await runWithProgress(
      label,
      async (signal, relabel) => {
        const result = await fn(d.bytes, signal, relabel)
        if (signal.aborted) throw new Cancelled()
        return result
      },
      { cancellable: opts.cancellable ?? true }
    )
    const cur = pdfDoc(id)
    if (!cur) return false
    // Undo goes back to before the marks were written, so they are movable boxes again.
    patchPdf(id, { ...snapshot({ ...cur, bytes: before.bytes, pending: before.pending }, label), bytes: out, version: cur.version + 1 })
    void refresh(id)
    return true
  } catch (e) {
    // The marks written for the tool go back to being marks, so the PDF is as it was.
    if (pdfDoc(id)) patchPdf(id, { bytes: before.bytes, pending: before.pending, formEdits: before.formEdits })
    if (e instanceof Cancelled) notify('info', `${label} cancelled. The PDF is as it was.`)
    else notify('error', e instanceof PdfError ? e.message : `${label} didn't finish: ${e instanceof Error ? e.message : String(e)}`)
    return false
  }
}

/** Runs page operations (rotate, delete, move, insert) as one undo step. */
export const pageOp = (id: string, ops: PageOp[], label: string): Promise<boolean> => transform(id, label, (bytes) => applyPageOps(bytes, ops))

// ---------------------------------------------------------------- opening and closing

export interface OpenedPdf {
  name: string
  path: string | null
  bytes: Uint8Array
}

async function askPassword(name: string, again: boolean): Promise<string | null> {
  return promptText(`${name} is password protected`, again ? "That password didn't work. Type it again." : 'Type the password to open it.', '', { password: true, confirmLabel: 'Open' })
}

/** Adds a PDF to the open list (after reading it) and focuses it. Returns its id, or null when it can't be opened. */
export async function addPdf(file: OpenedPdf, opts: { saved: boolean; page?: number }): Promise<string | null> {
  let { bytes } = file
  let password: string | undefined
  let protect: string | null = null
  let info: Awaited<ReturnType<typeof pdfInfo>>
  let pageCount = 0
  let fieldCount = 0
  let locked: string | null = null
  try {
    info = await pdfInfo(bytes, { skipText: true })
    for (let attempt = 0; info.locked; attempt++) {
      const pw = await askPassword(file.name, attempt > 0)
      if (pw === null) return null
      try {
        info = await pdfInfo(bytes, { skipText: true, password: pw })
        password = pw
      } catch (e) {
        if (!(e instanceof PdfError) || e.code !== 'encrypted') throw e
      }
    }
    if (info.encrypted) {
      // Opened with its password and its owner allows everything: edited decrypted in memory, encrypted again on save.
      // A file whose owner set limits is only read: LeafWorks has no right to drop them by saving it again.
      if ((await permissionsOf(bytes)).full) {
        try {
          bytes = await unlockPdf(bytes, password ?? '')
          protect = password || null
        } catch {
          locked = "This PDF is protected and LeafWorks couldn't unlock it to change it. It can read it, search it and convert it to a document."
        }
      } else {
        locked = "Its owner limited what may be done with this PDF (for example no changes, printing or copying). LeafWorks keeps to that: it can read it, search it and convert it to a document, but not change it."
      }
    }
    pageCount = info.pageCount
    fieldCount = info.fields.length
  } catch (e) {
    if (!(e instanceof PdfError) || e.code !== 'broken') {
      notify('error', e instanceof Error ? e.message : String(e))
      return null
    }
    // pdf-lib can't read it. pdf.js sometimes can, by rebuilding what is missing.
    const recovered = await tryRecover(bytes)
    if (!recovered) {
      notify('error', `LeafWorks can't open ${file.name}: it may be damaged or cut short. Try another copy of the file.`)
      return null
    }
    const pick = await chooseDialog({
      title: 'This PDF is damaged',
      message: `${file.name} is damaged or cut short. LeafWorks can show ${recovered} page${recovered === 1 ? '' : 's'} of it, but can't change it. Open it anyway?`,
      choices: [
        { id: 'cancel', label: 'Cancel' },
        { id: 'open', label: 'Open anyway', primary: true }
      ]
    })
    if (pick !== 'open') return null
    locked = "This PDF is damaged, so LeafWorks can show it but can't change it. Open a better copy to use the tools."
    pageCount = recovered
  }
  const props = locked ? null : await readProperties(bytes).catch(() => null)
  const archive = props?.standard?.startsWith('PDF/A') ? props.standard : null
  if (archive) locked = ARCHIVE_LOCK
  const id = newId('pdf_')
  const d: PdfDoc = {
    id,
    path: file.path,
    name: file.name,
    password,
    locked,
    protect,
    protectSaved: opts.saved ? protect : null,
    bytes,
    saved: opts.saved ? bytes : null,
    pending: [],
    formEdits: false,
    flatten: false,
    version: 0,
    page: Math.min(Math.max(1, opts.page ?? 1), Math.max(1, pageCount)),
    pages: pageCount,
    noText: [],
    fields: fieldCount,
    signed: props?.signed ?? false,
    standard: props?.standard ?? null,
    archive,
    undo: [],
    redo: []
  }
  usePdfs.setState((s) => ({ docs: [...s.docs, d], focused: id }))
  scanText(id)
  return id
}

/** Why a PDF/A file opens view-only, as the banner says it. */
const ARCHIVE_LOCK = 'This file is an archive (PDF/A), so it opens view-only. Click Enable editing to change it.'

/** True while a PDF/A file is view-only and Enable editing can open it up. */
export const archiveLocked = (d: PdfDoc): boolean => d.archive !== null && d.locked === ARCHIVE_LOCK

/**
 * Enable editing (the PDF/A banner): the file can be changed from now on. The claim stays in `archive`. The viewer
 * loads the file again, so nothing typed into a field while it was view-only survives, then the counts and the
 * no-text scan run as they do for any other file (refresh starts the scan).
 */
export function enableEditing(id: string): void {
  const d = pdfDoc(id)
  if (!d || !archiveLocked(d)) return
  patchPdf(id, { locked: null, formEdits: false, version: d.version + 1 })
  void refresh(id)
}

async function tryRecover(bytes: Uint8Array): Promise<number> {
  try {
    const { openWithPdfJs } = await import('@shared/pdf/pdfjs')
    const doc = await openWithPdfJs(bytes)
    const n = doc.numPages
    await doc.loadingTask.destroy().catch(() => undefined)
    return n
  } catch {
    return 0
  }
}

/** Opens a PDF from disk, or focuses it when it is open already. Reopens at the page it was closed on. */
export async function openPdf(path: string): Promise<string | null> {
  const open = usePdfs.getState().docs.find((d) => d.path && d.path.toLowerCase() === path.toLowerCase())
  if (open) {
    focusPdf(open.id)
    return open.id
  }
  let file
  try {
    file = await window.press.pdf.read(path)
  } catch (e) {
    notify('error', e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    return null
  }
  const page = useSettings.getState().settings.recent.find((r) => r.kind === 'pdf' && r.path.toLowerCase() === path.toLowerCase())?.page
  const id = await addPdf({ name: nameOf(path), path, bytes: file.bytes }, { saved: true, page })
  if (id) await window.press.files.addRecent(path, 'pdf').then((recent) => useSettings.setState((st) => ({ settings: { ...st.settings, recent } }))).catch(() => {})
  return id
}

/** A new PDF made by a tool (merge, extract, pictures): open and unsaved. */
export function openNewPdf(name: string, bytes: Uint8Array): Promise<string | null> {
  return addPdf({ name, path: null, bytes }, { saved: false })
}

export function focusPdf(id: string): void {
  if (pdfDoc(id)) usePdfs.setState({ focused: id })
}

export function setPdfPage(id: string, page: number): void {
  const d = pdfDoc(id)
  if (d && d.page !== page) patchPdf(id, { page })
}

/** Closes a PDF, asking first when it has unsaved changes. Resolves false when the user cancels. */
export async function closePdf(id: string): Promise<boolean> {
  const d = pdfDoc(id)
  if (!d) return true
  if (isDirty(d)) {
    const pick = await chooseDialog({
      title: 'Unsaved changes',
      message: `${d.name} has changes that aren't saved. Save them before closing?`,
      choices: [
        { id: 'cancel', label: 'Cancel' },
        { id: 'discard', label: "Don't save", danger: true },
        { id: 'save', label: 'Save', primary: true }
      ]
    })
    if (pick === null || pick === 'cancel') return false
    if (pick === 'save' && !(await savePdf(id))) return false
  }
  if (d.path) await window.press.pdf.rememberPage(d.path, d.page).then((recent) => useSettings.setState((st) => ({ settings: { ...st.settings, recent } }))).catch(() => {})
  window.clearTimeout(scans.get(id))
  usePdfs.setState((s) => {
    const docs = s.docs.filter((x) => x.id !== id)
    return { docs, focused: s.focused === id ? (docs[docs.length - 1]?.id ?? null) : s.focused }
  })
  return true
}

/** Before the window closes: every PDF with unsaved changes asks. False keeps the window open. */
export async function closeAllPdfs(): Promise<boolean> {
  for (const d of [...usePdfs.getState().docs]) if (!(await closePdf(d.id))) return false
  return true
}

// ---------------------------------------------------------------- saving

const exists = (p: string): Promise<boolean> => window.press.files.exists(p)

/**
 * Save (Ctrl+S) and Save as (Ctrl+Shift+S). A PDF Press changed asks "Save over the original?" with Save as as the
 * default. A signed PDF can only be saved as a copy. A file that claimed PDF/A is saved as PDF/A again when it can be,
 * and the notice says when it can't; a PDF/X claim warns. The original is kept in history (by main) before anything
 * is written over it.
 */
export async function savePdf(id: string | null = usePdfs.getState().focused, opts: { as?: boolean; path?: string } = {}): Promise<boolean> {
  const d0 = pdfDoc(id)
  if (!d0) return false
  if (d0.locked && (d0.pending.length > 0 || d0.bytes !== d0.saved || d0.formEdits)) {
    notify('warn', d0.locked)
    return false
  }
  if (!(await bake(d0.id))) return false
  const d = pdfDoc(d0.id)
  if (!d) return false
  let as = opts.as === true || d.path === null
  if (!as && d.signed) {
    const pick = await chooseDialog({
      title: 'This PDF is signed',
      message: 'Any change to a signed PDF breaks its signature in the saved copy, so LeafWorks only saves a copy and never writes over the original.',
      choices: [
        { id: 'cancel', label: 'Cancel' },
        { id: 'as', label: 'Save a copy', primary: true }
      ]
    })
    if (pick !== 'as') return false
    as = true
  }
  if (!as && d.path) {
    const pick = await chooseDialog({
      title: 'Save over the original?',
      message: `Save over ${d.name}? A copy of the original is kept in history.`,
      choices: [
        { id: 'cancel', label: 'Cancel' },
        { id: 'over', label: 'Save over the original', danger: true },
        { id: 'as', label: 'Save as', primary: true }
      ]
    })
    if (pick === null || pick === 'cancel') return false
    as = pick === 'as'
  }
  // A PDF/A claim is kept by converting again on the way to the disk (below); any other standard (PDF/X) still warns.
  if (as && d.standard && !d.archive) {
    const pick = await chooseDialog({
      title: `This PDF says it is ${d.standard}`,
      message: `The saved copy may no longer meet ${d.standard}, because LeafWorks doesn't check or keep that standard.`,
      choices: [
        { id: 'cancel', label: 'Cancel' },
        { id: 'go', label: 'Save anyway', primary: true }
      ]
    })
    if (pick !== 'go') return false
  }
  let target = d.path
  if (as) {
    target = opts.path ?? (await window.press.pdf.pickSave(await suggestName(d)))
    if (!target) return false
  }
  if (!target) return false
  try {
    const r = await runWithProgress(
      `Saving ${nameOf(target)}`,
      async () => {
        const flatten = d.flatten && d.fields > 0
        let plain = flatten ? await flattenForm(d.bytes) : d.bytes
        // An edited file that claimed PDF/A when it was opened is made PDF/A again, or loses its claim when something
        // stops that. An unchanged one is written as it is: converting would rewrite it (and break a signature). A
        // password wins over the claim: protectPdf takes it out, as PDF/A files can't be encrypted.
        const changed = flatten || d.bytes !== d.saved
        const archive = d.archive && !d.protect && changed ? await keepClaim(plain, d.archive) : null
        if (archive) plain = archive.bytes
        // A protected file is encrypted again with its password (AES-256) on the way to the disk.
        const saved = await window.press.pdf.save(target as string, d.protect ? await protectPdf(plain, d.protect) : plain)
        return { ...saved, outcome: archive ? archive.outcome : d.archive && d.protect ? PASSWORD_OUTCOME : null }
      },
      { cancellable: false }
    )
    patchPdf(d.id, { path: target, name: nameOf(target), saved: d.bytes, protectSaved: d.protect })
    await window.press.files.addRecent(target, 'pdf').then((recent) => useSettings.setState((st) => ({ settings: { ...st.settings, recent } }))).catch(() => {})
    const name = nameOf(target)
    const history = r.copy ? ' The version it replaced is in history.' : ''
    const o = r.outcome
    if (o?.kept) notify('ok', `Saved ${name} as PDF/A-${o.level}.${history}`)
    else if (o) notify('warn', `Saved ${name}, but it is no longer PDF/A: ${o.why.replace(/^./, (c) => c.toLowerCase())}${history}`)
    else notify('ok', `Saved ${name}.${history}`)
    return true
  } catch (e) {
    notify('error', `LeafWorks couldn't save ${nameOf(target)}: ${e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)}`)
    return false
  }
}

/** "<name> (edited).pdf" beside the file, or in Documents for a new PDF, numbered when taken. */
export async function suggestName(d: PdfDoc, label = 'edited'): Promise<string> {
  return d.path ? outputPath(d.path, exists, label) : d.name
}
