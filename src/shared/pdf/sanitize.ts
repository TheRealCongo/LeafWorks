// Removing hidden information (#81): document information and XMP, attachments, scripts and actions, and
// optionally annotations, form data and the outline. The objects are deleted, not only unlinked, so the data is not
// left in the bytes (see prune.ts).

import { PDFArray, PDFCheckBox, PDFDict, PDFDocument, PDFDropdown, PDFName, PDFNumber, PDFOptionList, PDFRadioGroup, PDFRef, PDFStream, PDFTextField } from 'pdf-lib'
import { fieldsOf } from './forms'
import { annotationDicts, loadPdf, subtypeOf } from './load'
import { pruneUnreachable } from './prune'

export interface SanitizeOptions {
  /** Title, Author, Subject, Keywords, Creator, Producer, dates, and the XMP packet. Default on. */
  info?: boolean
  /** Embedded files and file attachment notes. Default on. */
  attachments?: boolean
  /** JavaScript, launch and submit actions, and the open action when it runs code. Default on. */
  scripts?: boolean
  /** Every note, highlight and other markup. Links and form fields stay. Default off. */
  annotations?: boolean
  /** The values typed into form fields. Default off. */
  forms?: boolean
  /** The bookmarks. Default off. */
  outline?: boolean
}

/** What the checklist starts with: the first three on, the rest off. */
export const SANITIZE_DEFAULTS: Required<SanitizeOptions> = {
  info: true,
  attachments: true,
  scripts: true,
  annotations: false,
  forms: false,
  outline: false
}

/** What a file holds that the checklist can remove. */
export interface HiddenInfo {
  info: boolean
  xmp: boolean
  attachments: number
  scripts: number
  /** Markup that is not a link or a form field. */
  annotations: number
  /** Form fields that have a value. */
  formValues: number
  outline: number
}

const N = (key: string): PDFName => PDFName.of(key)
const RISKY = new Set(['JavaScript', 'Launch', 'ImportData', 'SubmitForm', 'Rendition', 'Movie', 'Sound'])
const KEEP_ANNOTS = new Set(['Link', 'Widget'])

function dictOf(obj: unknown): PDFDict | null {
  if (obj instanceof PDFDict) return obj
  if (obj instanceof PDFStream) return obj.dict
  return null
}

/** The names in a name tree (embedded files, JavaScript), counting pairs through every level. */
export function countNames(node: PDFDict | undefined, depth = 0): number {
  if (!node || depth > 20) return 0
  let n = 0
  const names = node.lookupMaybe(N('Names'), PDFArray)
  if (names) n += Math.floor(names.size() / 2)
  const kids = node.lookupMaybe(N('Kids'), PDFArray)
  for (let i = 0; kids && i < kids.size(); i++) n += countNames(kids.lookupMaybe(i, PDFDict), depth + 1)
  return n
}

export function actionName(action: PDFDict): string {
  return action.lookupMaybe(N('S'), PDFName)?.decodeText() ?? ''
}

/** Whether an action, or any action chained after it, runs code, launches a program or sends data. */
export function isRisky(action: PDFDict | undefined, depth = 0): boolean {
  if (!action || depth > 10) return false
  if (RISKY.has(actionName(action))) return true
  const next = action.lookup(N('Next'))
  if (next instanceof PDFArray) {
    for (let i = 0; i < next.size(); i++) if (isRisky(next.lookupMaybe(i, PDFDict), depth + 1)) return true
    return false
  }
  return isRisky(next instanceof PDFDict ? next : undefined, depth + 1)
}

/** Every dictionary in the file, indirect or inside a stream. */
export function* dictionaries(doc: PDFDocument): Generator<PDFDict> {
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    const d = dictOf(obj)
    if (d) yield d
  }
}

function openActionRuns(doc: PDFDocument): boolean {
  const open = doc.catalog.lookup(N('OpenAction'))
  return open instanceof PDFDict && isRisky(open)
}

/** What hidden information the file holds, for the checklist counts: information, XMP, attachments, scripts, markup, form values, outline. Changes nothing. */
export async function inspectHidden(bytes: Uint8Array): Promise<HiddenInfo> {
  const doc = await loadPdf(bytes)
  const trailer = doc.context.trailerInfo as { Info?: unknown }
  const names = doc.catalog.lookupMaybe(N('Names'), PDFDict)
  let scripts = countNames(names?.lookupMaybe(N('JavaScript'), PDFDict))
  if (openActionRuns(doc)) scripts++
  if (doc.catalog.has(N('AA'))) scripts++
  for (const d of dictionaries(doc)) {
    if (d === doc.catalog) continue
    if (d.has(N('AA'))) scripts++
    const a = d.lookup(N('A'))
    if (a instanceof PDFDict && isRisky(a)) scripts++
  }
  let attachments = countNames(names?.lookupMaybe(N('EmbeddedFiles'), PDFDict))
  let annotations = 0
  for (const page of doc.getPages()) {
    for (const annot of annotationDicts(page)) {
      const type = subtypeOf(annot)
      if (type === 'FileAttachment') attachments++
      else if (!KEEP_ANNOTS.has(type) && type !== 'Popup') annotations++
    }
  }
  const outlines = doc.catalog.lookupMaybe(N('Outlines'), PDFDict)
  const outlineCount = Math.abs(outlines?.lookupMaybe(N('Count'), PDFNumber)?.asNumber() ?? 0)
  const hasValue = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : typeof v === 'string' ? v !== '' : v === true)
  return {
    info: !!trailer.Info,
    xmp: doc.catalog.has(N('Metadata')),
    attachments,
    scripts,
    annotations,
    formValues: fieldsOf(doc).filter((f) => hasValue(f.value)).length,
    outline: outlines?.has(N('First')) ? Math.max(1, outlineCount) : 0
  }
}

function clearFormValues(doc: PDFDocument): void {
  const form = doc.getForm()
  for (const field of form.getFields()) {
    try {
      if (field instanceof PDFTextField) field.setText(undefined)
      else if (field instanceof PDFCheckBox) field.uncheck()
      else if (field instanceof PDFRadioGroup || field instanceof PDFDropdown || field instanceof PDFOptionList) field.clear()
    } catch {
      // A field pdf-lib can't change keeps its value; the report says what was found, not what was possible.
    }
  }
  try {
    form.updateFieldAppearances()
  } catch {
    // Appearances that can't be redrawn stay as they are.
  }
}

/**
 * Removes what `opts` asks for (the defaults: information, attachments, scripts) and writes a new file. The pages,
 * their text and everything not listed stay. The input is not changed.
 */
export async function sanitize(bytes: Uint8Array, opts: SanitizeOptions = {}): Promise<Uint8Array> {
  const on = { ...SANITIZE_DEFAULTS, ...opts }
  const doc = await loadPdf(bytes)
  const ctx = doc.context
  const catalog = doc.catalog

  if (on.forms) clearFormValues(doc)

  if (on.info) {
    delete (ctx.trailerInfo as { Info?: PDFRef }).Info
    catalog.delete(N('Metadata'))
    catalog.delete(N('PieceInfo'))
    for (const page of doc.getPages()) for (const key of ['Metadata', 'PieceInfo', 'LastModified']) page.node.delete(N(key))
  }

  const names = catalog.lookupMaybe(N('Names'), PDFDict)
  if (on.attachments) {
    names?.delete(N('EmbeddedFiles'))
    catalog.delete(N('AF'))
    catalog.delete(N('Collection'))
  }
  if (on.scripts) {
    names?.delete(N('JavaScript'))
    catalog.delete(N('AA'))
    if (openActionRuns(doc)) catalog.delete(N('OpenAction'))
    catalog.lookupMaybe(N('AcroForm'), PDFDict)?.delete(N('XFA'))
    for (const d of dictionaries(doc)) {
      d.delete(N('AA'))
      const a = d.lookup(N('A'))
      if (a instanceof PDFDict && isRisky(a)) d.delete(N('A'))
    }
  }

  for (const page of doc.getPages()) {
    if (on.attachments) page.node.delete(N('AF'))
    const annots = page.node.Annots()
    if (!annots) continue
    const keep: PDFRef[] = []
    for (let i = 0; i < annots.size(); i++) {
      const ref = annots.get(i)
      const dict = annots.lookupMaybe(i, PDFDict)
      const type = dict ? subtypeOf(dict) : ''
      const drop = (on.attachments && type === 'FileAttachment') || (on.annotations && !KEEP_ANNOTS.has(type))
      if (!drop && ref instanceof PDFRef) keep.push(ref)
      else if (!drop && dict) keep.push(ctx.register(dict))
    }
    if (keep.length !== annots.size()) page.node.set(N('Annots'), ctx.obj(keep))
  }

  if (on.outline) {
    catalog.delete(N('Outlines'))
    if (catalog.get(N('PageMode'))?.toString() === '/UseOutlines') catalog.delete(N('PageMode'))
  }

  pruneUnreachable(doc)
  return doc.save({ updateFieldAppearances: false })
}
