// What a PDF is: pages and their sizes, title and other metadata, whether it is encrypted, its form fields, how
// many annotations it has, and which pages have a text layer.

import type { PDFDocumentProxy } from 'pdfjs-dist'
import { fieldsOf, type FieldType, type FormFieldInfo } from './forms'
import { annotationDicts, displaySize, loadPdf, subtypeOf } from './load'
import { PdfError } from './errors'
import { withPdfJs, type OpenOptions } from './pdfjs'
import { extractText } from './text'

export interface PageInfo {
  /** From 1. */
  page: number
  /** The size a reader shows, in points: a page turned 90 degrees has its width and height swapped. */
  width: number
  height: number
  /** The page's own rotation: 0, 90, 180 or 270. */
  rotation: number
}

export interface PdfInfo {
  encrypted: boolean
  /** True when the PDF is encrypted and no (or the wrong) password was given, so nothing else could be read. */
  locked: boolean
  pageCount: number
  pages: PageInfo[]
  title?: string
  author?: string
  subject?: string
  keywords?: string
  creator?: string
  producer?: string
  /** ISO dates. */
  created?: string
  modified?: string
  fields: FormFieldInfo[]
  /** Annotations on all pages, not counting the pop-up windows that belong to notes. */
  annotationCount: number
  /** The same count by type: { Link: 12, Highlight: 3 }. */
  annotationTypes: Record<string, number>
  /** One entry per page: true when the page has text that can be selected and searched. False for scans. */
  hasTextLayer: boolean[]
}

export interface InfoOptions extends OpenOptions {
  /** Skip reading the text, which is the slow part on long files. Every page then reports false. */
  skipText?: boolean
}

const locked = (): PdfInfo => ({
  encrypted: true,
  locked: true,
  pageCount: 0,
  pages: [],
  fields: [],
  annotationCount: 0,
  annotationTypes: {},
  hasTextLayer: []
})

async function textLayer(bytes: Uint8Array, count: number, opts: InfoOptions): Promise<boolean[]> {
  const out = new Array<boolean>(count).fill(false)
  if (opts.skipText) return out
  for (const p of await extractText(bytes, { password: opts.password })) out[p.page - 1] = p.text.length > 0
  return out
}

const FIELD_TYPES: Record<string, FieldType> = {
  text: 'text',
  checkbox: 'checkbox',
  radiobutton: 'radio',
  combobox: 'dropdown',
  listbox: 'optionlist',
  pushbutton: 'button',
  signature: 'signature'
}

type FieldObject = {
  type: string
  value?: unknown
  items?: { exportValue?: string; displayValue?: string }[]
}

/** The facts for an encrypted PDF, read through pdf.js, which can decrypt with the password. */
async function viaPdfJs(bytes: Uint8Array, opts: InfoOptions): Promise<PdfInfo> {
  const info = await withPdfJs(bytes, opts, async (doc: PDFDocumentProxy) => {
    const out: PdfInfo = { ...locked(), locked: false, pageCount: doc.numPages }
    const meta = ((await doc.getMetadata().catch(() => null))?.info ?? {}) as Record<string, unknown>
    const text = (k: string): string | undefined => (typeof meta[k] === 'string' && meta[k] ? (meta[k] as string) : undefined)
    out.title = text('Title')
    out.author = text('Author')
    out.subject = text('Subject')
    out.keywords = text('Keywords')
    out.creator = text('Creator')
    out.producer = text('Producer')
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      const [x0, y0, x1, y1] = page.view
      const turned = page.rotate % 180 === 90
      const [width, height] = [x1 - x0, y1 - y0]
      out.pages.push({ page: n, width: turned ? height : width, height: turned ? width : height, rotation: page.rotate })
      for (const a of await page.getAnnotations()) {
        const type = String(a.subtype ?? 'Unknown')
        if (type === 'Popup') continue
        out.annotationCount++
        out.annotationTypes[type] = (out.annotationTypes[type] ?? 0) + 1
      }
      page.cleanup()
    }
    const fields = ((await doc.getFieldObjects().catch(() => null)) ?? {}) as Record<string, FieldObject[]>
    for (const [name, list] of Object.entries(fields)) {
      const type = FIELD_TYPES[list[0]?.type]
      if (!type) continue
      const options = list[0].items?.map((o) => o.exportValue ?? o.displayValue ?? '') ?? []
      const value = (list[0].value as FormFieldInfo['value']) ?? (type === 'checkbox' ? false : null)
      out.fields.push({ name, type, value, ...(options.length ? { options } : {}), readOnly: false, required: false })
    }
    return out
  })
  info.hasTextLayer = await textLayer(bytes, info.pageCount, opts)
  return info
}

/**
 * Reads a PDF's vital facts. An encrypted PDF without its password still answers (`encrypted` and `locked` true);
 * with the password it is read through pdf.js. A damaged PDF throws a PdfError.
 */
export async function pdfInfo(bytes: Uint8Array, opts: InfoOptions = {}): Promise<PdfInfo> {
  let doc
  try {
    doc = await loadPdf(bytes)
  } catch (e) {
    if (!(e instanceof PdfError) || e.code !== 'encrypted') throw e
    if (opts.password === undefined) return locked()
    return viaPdfJs(bytes, opts)
  }
  const info: PdfInfo = {
    ...locked(),
    encrypted: false,
    locked: false,
    pageCount: doc.getPageCount(),
    fields: []
  }
  doc.getPages().forEach((page, i) => {
    const { width, height } = displaySize(page)
    info.pages.push({ page: i + 1, width, height, rotation: (((page.getRotation().angle % 360) + 360) % 360) })
    for (const annot of annotationDicts(page)) {
      const type = subtypeOf(annot) || 'Unknown'
      if (type === 'Popup') continue
      info.annotationCount++
      info.annotationTypes[type] = (info.annotationTypes[type] ?? 0) + 1
    }
  })
  info.title = doc.getTitle() || undefined
  info.author = doc.getAuthor() || undefined
  info.subject = doc.getSubject() || undefined
  info.keywords = doc.getKeywords() || undefined
  info.creator = doc.getCreator() || undefined
  info.producer = doc.getProducer() || undefined
  const created = doc.getCreationDate()
  const modified = doc.getModificationDate()
  if (created && !Number.isNaN(created.getTime())) info.created = created.toISOString()
  if (modified && !Number.isNaN(modified.getTime())) info.modified = modified.toISOString()
  info.fields = fieldsOf(doc)
  info.hasTextLayer = await textLayer(bytes, info.pageCount, opts)
  return info
}
