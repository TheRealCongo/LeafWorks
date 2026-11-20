// The finishing step of an export: pdf-lib puts Press's metadata, bookmarks and page labels on the PDF the print
// step wrote. Pure: bytes in, bytes out. Rebuilding the same source gives the same metadata, because the dates
// come from the document's own `date`, not from the clock.

import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef } from 'pdf-lib'
import type { PDFObject } from 'pdf-lib'
import { plainText } from '../tg/inline'
import type { PressDoc } from '../tg/model'

/** A bookmark. `page` is 1-based; `children` nest under it. */
export interface OutlineItem { title: string; page: number; children?: OutlineItem[] }

export type PageLabelStyle = 'decimal' | 'roman-lower' | 'roman-upper' | 'alpha-lower' | 'alpha-upper' | 'none'

/** A run of pages that share a numbering style. It lasts until the next range starts. */
export interface PageLabelRange {
  /** The first page of the range, 1-based. */
  page: number
  style: PageLabelStyle
  /** Text before the number, such as "A-". */
  prefix?: string
  /** The number the range starts at. Default 1. */
  start?: number
}

export interface PdfInfo {
  title: string
  subject?: string
  /**
   * The front matter's `author`, as written. This is the only source of Author: an empty or missing one leaves
   * Author empty, and the name of whoever is logged in to the computer is never used.
   */
  author?: string
  /** Press's version; Creator is `LeafWorks <version>`. */
  version: string
  /** Producer. Default `LeafWorks <version>`. */
  producer?: string
  /**
   * The document's `date`, as written ("14 October 2026") or ISO ("2026-10-14"), or a Date. Creation and
   * modification date become that day at 00:00 UTC. With no date, or one that can't be read, both dates are
   * removed, so the file doesn't pick up the time of the export.
   */
  date?: string | Date | null
  /** Bookmarks. Replaces any the PDF has; an empty list removes them. Left out, the PDF's own stay. */
  outline?: OutlineItem[]
  /** Page labels. Left out, the PDF's own stay. */
  pageLabels?: PageLabelRange[]
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

function month(name: string): number {
  const n = name.toLowerCase()
  return MONTHS.findIndex((m) => m === n || (n.length === 3 && m.startsWith(n)) || (n === 'sept' && m === 'september'))
}

function utcDay(y: number, m: number, d: number): Date | null {
  if (m < 0 || m > 11 || d < 1 || d > 31 || y < 1 || y > 9999) return null
  const date = new Date(Date.UTC(y, m, d))
  date.setUTCFullYear(y)
  return date.getUTCMonth() === m && date.getUTCDate() === d ? date : null
}

/**
 * A document date as that day at 00:00 UTC, or null. Reads "14 October 2026" (build_guide.py's form), "14 Oct
 * 2026", "October 14, 2026" and "2026-10-14".
 */
export function parseDocDate(s: string | Date | null | undefined): Date | null {
  if (s instanceof Date) return Number.isNaN(s.getTime()) ? null : s
  if (!s) return null
  const t = s.trim().replace(/\s+/g, ' ')
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t)
  if (m) return utcDay(+m[1], +m[2] - 1, +m[3])
  m = /^(\d{1,2}) ([A-Za-z]+)\.? (\d{4})$/.exec(t)
  if (m) return utcDay(+m[3], month(m[2]), +m[1])
  m = /^([A-Za-z]+)\.? (\d{1,2}),? (\d{4})$/.exec(t)
  if (m) return utcDay(+m[3], month(m[1]), +m[2])
  return null
}

// ---------------------------------------------------------------- outline

function dropOutline(doc: PDFDocument): void {
  const root = doc.catalog.get(PDFName.of('Outlines'))
  const seen = new Set<PDFRef>()
  const walk = (ref: PDFObject | undefined): void => {
    if (!(ref instanceof PDFRef) || seen.has(ref)) return
    seen.add(ref)
    const dict = doc.context.lookupMaybe(ref, PDFDict)
    if (!dict) return
    walk(dict.get(PDFName.of('First')))
    walk(dict.get(PDFName.of('Next')))
  }
  walk(root)
  for (const ref of seen) doc.context.delete(ref)
  doc.catalog.delete(PDFName.of('Outlines'))
}

interface Node { ref: PDFRef; item: OutlineItem; children: Node[] }

type Literal = Parameters<PDFDocument['context']['obj']>[0]

function writeOutline(doc: PDFDocument, items: OutlineItem[]): void {
  dropOutline(doc)
  if (!items.length) return
  const ctx = doc.context
  const pages = doc.getPages()
  if (!pages.length) return
  const grow = (list: OutlineItem[]): Node[] => list.map((item) => ({ ref: ctx.nextRef(), item, children: grow(item.children ?? []) }))
  const tree = grow(items)
  const count = (nodes: Node[]): number => nodes.reduce((n, x) => n + 1 + count(x.children), 0)
  const fill = (nodes: Node[], parent: PDFRef): void => {
    nodes.forEach((n, k) => {
      const index = Math.min(pages.length, Math.max(1, Math.round(n.item.page) || 1)) - 1
      const box = pages[index].getMediaBox()
      const entries: Record<string, unknown> = {
        Title: PDFHexString.fromText(n.item.title),
        Parent: parent,
        Dest: [pages[index].ref, 'XYZ', null, box.y + box.height, null]
      }
      if (k > 0) entries.Prev = nodes[k - 1].ref
      if (k < nodes.length - 1) entries.Next = nodes[k + 1].ref
      if (n.children.length) {
        entries.First = n.children[0].ref
        entries.Last = n.children[n.children.length - 1].ref
        entries.Count = count(n.children)
      }
      ctx.assign(n.ref, ctx.obj(entries as Literal))
      fill(n.children, n.ref)
    })
  }
  const root = ctx.nextRef()
  fill(tree, root)
  ctx.assign(root, ctx.obj({ Type: 'Outlines', First: tree[0].ref, Last: tree[tree.length - 1].ref, Count: count(tree) } as Literal))
  doc.catalog.set(PDFName.of('Outlines'), root)
}

/**
 * Bookmarks from a document: one for each front part and part, with the section bands of a part beneath it.
 * `pageOf` says where a block landed (1-based); a block it knows nothing about, and the bands beneath it, are left
 * out.
 */
export function outlineFromDoc(doc: PressDoc, pageOf: (blockId: string) => number | undefined): OutlineItem[] {
  const out: OutlineItem[] = []
  let current: OutlineItem | null = null
  let skipping = false
  for (const b of doc.blocks) {
    if (b.type === 'front' || b.type === 'part') {
      const page = pageOf(b.id)
      skipping = page === undefined
      current = null
      if (page !== undefined) {
        current = { title: b.type === 'front' ? b.which : `${b.kind === 'chapter' ? 'Chapter' : 'Appendix'} ${b.num} - ${b.title}`, page, children: [] }
        out.push(current)
      }
    } else if (b.type === 'band' && b.section && !skipping) {
      const page = pageOf(b.id)
      if (page === undefined) continue
      const item: OutlineItem = { title: `Section ${b.numeral ?? ''} - ${plainText(b.title)}`.replace(/ {2,}/g, ' '), page }
      if (current) current.children!.push(item)
      else out.push(item)
    }
  }
  return out.map(prune)
}

function prune(i: OutlineItem): OutlineItem {
  if (!i.children?.length) return { title: i.title, page: i.page }
  return { title: i.title, page: i.page, children: i.children.map(prune) }
}

// ---------------------------------------------------------------- page labels

const LABEL_STYLE: Record<Exclude<PageLabelStyle, 'none'>, string> = {
  decimal: 'D',
  'roman-upper': 'R',
  'roman-lower': 'r',
  'alpha-upper': 'A',
  'alpha-lower': 'a'
}

function writePageLabels(doc: PDFDocument, ranges: PageLabelRange[]): void {
  const total = doc.getPageCount()
  const sorted = ranges
    .filter((r) => Number.isInteger(r.page) && r.page >= 1 && r.page <= total)
    .sort((a, b) => a.page - b.page)
    .filter((r, k, all) => k === 0 || r.page !== all[k - 1].page)
  if (!sorted.length) {
    doc.catalog.delete(PDFName.of('PageLabels'))
    return
  }
  // The first range has to start at page 1.
  if (sorted[0].page !== 1) sorted.unshift({ page: 1, style: 'decimal' })
  const ctx = doc.context
  const nums: unknown[] = []
  for (const r of sorted) {
    const entry: Record<string, unknown> = {}
    if (r.style !== 'none') entry.S = LABEL_STYLE[r.style]
    if (r.prefix) entry.P = PDFHexString.fromText(r.prefix)
    if (r.start !== undefined && Number.isInteger(r.start) && r.start > 1) entry.St = PDFNumber.of(r.start)
    nums.push(r.page - 1, ctx.obj(entry as Literal))
  }
  doc.catalog.set(PDFName.of('PageLabels'), ctx.obj({ Nums: nums } as Literal))
}

/** A PDF that has bookmarks opens with the bookmarks panel showing; one that has none doesn't ask for it. */
function showOutlinePanel(doc: PDFDocument): void {
  const root = doc.catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict)
  const mode = PDFName.of('PageMode')
  if (root?.has(PDFName.of('First'))) doc.catalog.set(mode, PDFName.of('UseOutlines'))
  else if (doc.catalog.get(mode)?.toString() === '/UseOutlines') doc.catalog.delete(mode)
}

// ---------------------------------------------------------------- finish

/**
 * Metadata, bookmarks and page labels onto a PDF. Title, Subject, Author, Creator and Producer are set; the dates
 * come from `info.date`. An XMP packet, which would still carry the export's time and the print engine's name, is
 * removed so every viewer shows the values set here. Page content is not touched.
 */
export async function finishPdf(bytes: Uint8Array, info: PdfInfo): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false })
  doc.setTitle(info.title, { showInWindowTitleBar: true })
  doc.setSubject(info.subject ?? '')
  doc.setAuthor((info.author ?? '').trim())
  doc.setCreator(`LeafWorks ${info.version}`)
  doc.setProducer(info.producer ?? `LeafWorks ${info.version}`)
  const date = parseDocDate(info.date)
  if (date) {
    doc.setCreationDate(date)
    doc.setModificationDate(date)
  } else {
    const dict = doc.context.lookupMaybe(doc.context.trailerInfo.Info, PDFDict)
    dict?.delete(PDFName.of('CreationDate'))
    dict?.delete(PDFName.of('ModDate'))
  }
  const xmp = doc.catalog.get(PDFName.of('Metadata'))
  if (xmp instanceof PDFRef) doc.context.delete(xmp)
  doc.catalog.delete(PDFName.of('Metadata'))
  if (info.outline) writeOutline(doc, info.outline)
  showOutlinePanel(doc)
  if (info.pageLabels) writePageLabels(doc, info.pageLabels)
  return doc.save({ updateFieldAppearances: false })
}

/** Puts an outline into a document that is already open, as finishPdf does, and shows the outline panel. */
export function writeOutlineInto(doc: PDFDocument, outline: OutlineItem[]): void {
  writeOutline(doc, outline)
  showOutlinePanel(doc)
}

/** Replaces a PDF's outline and nothing else (an empty list removes it). Used when a reader edits the outline. */
export async function setOutline(bytes: Uint8Array, outline: OutlineItem[]): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false })
  writeOutlineInto(doc, outline)
  return doc.save({ updateFieldAppearances: false })
}
