// Document properties (#87): the description and the initial view, which can be changed, and the facts that can't:
// whether the file is tagged, its language, whether it carries a signature, and whether it claims PDF/A or PDF/X.
// Bytes in, bytes out.

import { PDFArray, PDFDict, PDFName, PDFRawStream, PDFRef, PDFString, PDFHexString, decodePDFRawStream } from 'pdf-lib'
import type { PDFDocument } from 'pdf-lib'
import { PdfError } from './errors'
import { loadPdf } from './load'
import { pruneUnreachable } from './prune'

export type Layout = 'single' | 'continuous' | 'two-up' | 'two-up-cover'

export interface PdfProperties {
  title: string
  author: string
  subject: string
  keywords: string
  creator: string
  producer: string
  /** How the file asks to be shown, or null when it doesn't say. */
  layout: Layout | null
  /** The page the file opens at, from 1. */
  openPage: number
  /** Whether the file opens with its outline showing. */
  showOutline: boolean
  /** The document language ("en-US"), or null. */
  lang: string | null
  tagged: boolean
  /** True when the file has a filled signature field or is certified. */
  signed: boolean
  /** "PDF/A" or "PDF/X" when the file's XMP says it is one, else null. */
  standard: string | null
  pageCount: number
}

export interface PropertiesPatch {
  title?: string
  author?: string
  subject?: string
  keywords?: string
  layout?: Layout | null
  openPage?: number
  showOutline?: boolean
}

const N = (key: string): PDFName => PDFName.of(key)
const LAYOUT_NAME: Record<Layout, string> = { single: 'SinglePage', continuous: 'OneColumn', 'two-up': 'TwoColumnLeft', 'two-up-cover': 'TwoColumnRight' }

function layoutOf(name: string | undefined): Layout | null {
  switch (name) {
    case 'SinglePage':
      return 'single'
    case 'OneColumn':
      return 'continuous'
    case 'TwoColumnLeft':
    case 'TwoPageLeft':
      return 'two-up'
    case 'TwoColumnRight':
    case 'TwoPageRight':
      return 'two-up-cover'
    default:
      return null
  }
}

const textOf = (o: unknown): string => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : '')

/** A filled signature field anywhere in the field tree, or a certified file (a DocMDP permission). */
function isSigned(doc: PDFDocument): boolean {
  if (doc.catalog.lookupMaybe(N('Perms'), PDFDict)?.has(N('DocMDP'))) return true
  const fields = doc.catalog.lookupMaybe(N('AcroForm'), PDFDict)?.lookupMaybe(N('Fields'), PDFArray)
  const walk = (list: PDFArray, inherited: string, depth: number): boolean => {
    if (depth > 12) return false
    for (let i = 0; i < list.size(); i++) {
      const f = list.lookupMaybe(i, PDFDict)
      if (!f) continue
      const type = f.lookupMaybe(N('FT'), PDFName)?.decodeText() ?? inherited
      if (type === 'Sig' && f.lookupMaybe(N('V'), PDFDict)) return true
      const kids = f.lookupMaybe(N('Kids'), PDFArray)
      if (kids && walk(kids, type, depth + 1)) return true
    }
    return false
  }
  return fields ? walk(fields, '', 0) : false
}

function xmpText(doc: PDFDocument): string {
  const meta = doc.catalog.lookup(N('Metadata'))
  if (!(meta instanceof PDFRawStream)) return ''
  try {
    return new TextDecoder('utf-8').decode(decodePDFRawStream(meta).decode())
  } catch {
    return ''
  }
}

/** "PDF/A" or "PDF/X" when the XMP says so, with the part when it gives one, and the PDF/A level when it gives one ("PDF/A-2b", "PDF/A-1"). */
function standardOf(xmp: string): string | null {
  const a = /pdfaid:part(?:>|=["'])\s*(\d)/i.exec(xmp)
  const level = /pdfaid:conformance(?:>|=["'])\s*([ABU])/i.exec(xmp)
  if (a) return `PDF/A-${a[1]}${level ? level[1].toLowerCase() : ''}`
  if (/pdfaid:part/i.test(xmp)) return 'PDF/A'
  const x = /pdfx(?:id)?:GTS_PDFXVersion(?:>|=["'])\s*([^<"']+)/i.exec(xmp)
  if (x) return x[1].trim().startsWith('PDF/X') ? x[1].trim() : `PDF/X (${x[1].trim()})`
  return /GTS_PDFXVersion/i.test(xmp) ? 'PDF/X' : null
}

function openPageOf(doc: PDFDocument): number {
  const open = doc.catalog.lookup(N('OpenAction'))
  if (!(open instanceof PDFArray)) return 1
  const first = open.get(0)
  if (!(first instanceof PDFRef)) return 1
  const index = doc.getPages().findIndex((p) => p.ref.tag === first.tag)
  return index >= 0 ? index + 1 : 1
}

/** What the file holds for the Properties dialog: description, initial view, language, tagged and signed flags, and any PDF/A or PDF/X claim. */
export async function readProperties(bytes: Uint8Array): Promise<PdfProperties> {
  const doc = await loadPdf(bytes)
  const mark = doc.catalog.lookupMaybe(N('MarkInfo'), PDFDict)
  return {
    title: doc.getTitle() ?? '',
    author: doc.getAuthor() ?? '',
    subject: doc.getSubject() ?? '',
    keywords: doc.getKeywords() ?? '',
    creator: doc.getCreator() ?? '',
    producer: doc.getProducer() ?? '',
    layout: layoutOf(doc.catalog.lookupMaybe(N('PageLayout'), PDFName)?.decodeText()),
    openPage: openPageOf(doc),
    showOutline: doc.catalog.lookupMaybe(N('PageMode'), PDFName)?.decodeText() === 'UseOutlines',
    lang: textOf(doc.catalog.lookup(N('Lang'))) || null,
    tagged: mark?.get(N('Marked'))?.toString() === 'true',
    signed: isSigned(doc),
    standard: standardOf(xmpText(doc)),
    pageCount: doc.getPageCount()
  }
}

/**
 * Changes the description (title, author, subject, keywords) and the initial view. A field left out stays. The XMP
 * packet is dropped when the description changes, because it would still show the old words in some readers; only
 * a PDF/A claim in it is kept.
 */
export async function writeProperties(bytes: Uint8Array, patch: PropertiesPatch, now: Date = new Date()): Promise<Uint8Array> {
  const doc = await loadPdf(bytes)
  const describing = patch.title !== undefined || patch.author !== undefined || patch.subject !== undefined || patch.keywords !== undefined
  if (patch.title !== undefined) doc.setTitle(patch.title)
  if (patch.author !== undefined) doc.setAuthor(patch.author)
  if (patch.subject !== undefined) doc.setSubject(patch.subject)
  if (patch.keywords !== undefined) doc.setKeywords(patch.keywords.trim() ? [patch.keywords.trim()] : [])
  if (describing) {
    doc.setModificationDate(now)
    // A PDF/A claim stays, in a packet of its own, so saving can make the file PDF/A again (pdfaConvert's keepClaim).
    const xmp = xmpText(doc)
    const part = /pdfaid:part(?:>|=["'])\s*(\d)/i.exec(xmp)?.[1]
    const level = /pdfaid:conformance(?:>|=["'])\s*([ABU])/i.exec(xmp)?.[1]
    doc.catalog.delete(N('Metadata'))
    if (part) {
      const claim = `<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdfaid:part="${part}"${level ? ` pdfaid:conformance="${level.toUpperCase()}"` : ''}/>`
      const packet = `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">${claim}</rdf:RDF></x:xmpmeta><?xpacket end="w"?>`
      doc.catalog.set(N('Metadata'), doc.context.register(doc.context.stream(new TextEncoder().encode(packet), { Type: 'Metadata', Subtype: 'XML' })))
    }
  }
  if (patch.layout !== undefined) {
    if (patch.layout === null) doc.catalog.delete(N('PageLayout'))
    else doc.catalog.set(N('PageLayout'), N(LAYOUT_NAME[patch.layout]))
  }
  if (patch.openPage !== undefined) {
    const n = patch.openPage
    if (!Number.isInteger(n) || n < 1 || n > doc.getPageCount()) {
      throw new PdfError('pages', `Open at page ${n} doesn't exist; the PDF has ${doc.getPageCount()} pages.`)
    }
    if (n === 1) doc.catalog.delete(N('OpenAction'))
    else doc.catalog.set(N('OpenAction'), doc.context.obj([doc.getPage(n - 1).ref, N('Fit')]))
  }
  if (patch.showOutline !== undefined) {
    if (patch.showOutline) doc.catalog.set(N('PageMode'), N('UseOutlines'))
    else if (doc.catalog.get(N('PageMode'))?.toString() === '/UseOutlines') doc.catalog.delete(N('PageMode'))
  }
  pruneUnreachable(doc)
  return doc.save({ updateFieldAppearances: false })
}
