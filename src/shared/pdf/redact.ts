// Applying redactions. A page with marks is replaced by a new page of the same size that holds only a picture of
// the old one with the marked boxes painted black, so the text under the boxes is gone from the file, not just
// hidden. Pages without marks are copied over as they are, with their text.
//
// The result is built as a new file. Editing the original in place would leave the replaced pages' text in the
// file as unreachable objects, which pdf-lib still writes out. A new file holds only what is copied into it, and
// the copy is cleaned first so that a link, a form field or a bead on a kept page can't drag a marked page along.

import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFPageLeaf,
  PDFRef,
  PDFStream,
  PDFString
} from 'pdf-lib'
import type { PDFObject, PDFPage } from 'pdf-lib'
import { PdfError } from './errors'
import { annotationDicts, displaySize, loadPdf, subtypeOf } from './load'
import { noSuchPage } from './pageRanges'
import type { Rect, RedactionMark } from './types'

/** A page as a picture. The marked boxes are already painted black in it. */
export interface RenderedPage {
  png: Uint8Array
  widthPx: number
  heightPx: number
}

/**
 * Renders page `pageIndex` (from 0) the way a reader shows it, without annotations, at the resolution to keep
 * (300 dpi), paints `marks` black and returns the picture. The marks are in page points like every Rect here.
 */
export type RenderPage = (pageIndex: number, marks: Rect[]) => Promise<RenderedPage>

export interface RedactOptions {
  /** Clear Title, Author, Subject, Keywords, Creator, Producer and the XMP metadata. */
  removeInfo: boolean
}

const N = (key: string): PDFName => PDFName.of(key)

/**
 * Walks every destination an annotation can carry (its Dest and GoTo actions, and what follows them) and hands each
 * array to `fn`.
 */
function eachDest(annot: PDFDict, fn: (dest: PDFArray) => void): void {
  const seen = new Set<PDFObject>()
  const visit = (obj: PDFObject | undefined, depth: number, any: boolean): void => {
    if (!obj || depth > 8) return
    const v = obj instanceof PDFRef ? annot.context.lookup(obj) : obj
    if (!v || seen.has(v)) return
    seen.add(v)
    if (v instanceof PDFArray) {
      if (any) fn(v)
      else for (let i = 0; i < v.size(); i++) visit(v.get(i), depth + 1, false) // a list of actions
    } else if (v instanceof PDFDict) {
      const goto = v.lookupMaybe(N('S'), PDFName)?.decodeText() === 'GoTo'
      if (goto) visit(v.get(N('D')), depth + 1, true)
      visit(v.get(N('Next')), depth + 1, false)
    }
  }
  visit(annot.get(N('Dest')), 0, true)
  visit(annot.get(N('A')), 0, false)
  const aa = annot.lookupMaybe(N('AA'), PDFDict)
  if (aa) for (const [, action] of aa.entries()) visit(action, 0, false)
}

/** What a widget keeps of its field when it is cut loose. Its own look (/AP) already shows whatever it needs to. */
const FIELD_KEEPS = ['FT', 'Ff', 'DA', 'Q', 'MaxLen']

/**
 * A form widget on a kept page is cut loose from its field tree, which lists the widgets on every other page, their
 * option labels and chosen values. It keeps the field's name and type, and the value only when the value is text or
 * a choice the page itself shows. Radio options, which name the other buttons of the group, are not copied.
 */
function cutFromFieldTree(widget: PDFDict): void {
  const parentKey = N('Parent')
  if (!widget.has(parentKey)) return
  const names: string[] = []
  const inherited = new Map<string, PDFObject>()
  let node: PDFDict | undefined = widget
  for (let depth = 0; node && depth < 20; depth++) {
    const t = node.lookupMaybe(N('T'), PDFString, PDFHexString)
    if (t) names.unshift(t.decodeText())
    for (const key of [...FIELD_KEEPS, 'V']) {
      if (!inherited.has(key) && !widget.has(N(key)) && node.has(N(key))) inherited.set(key, node.get(N(key)) as PDFObject)
    }
    node = node.lookupMaybe(parentKey, PDFDict)
  }
  const type = inherited.get('FT') ?? widget.get(N('FT'))
  const showsItsValue = type instanceof PDFName && (type.decodeText() === 'Tx' || type.decodeText() === 'Ch')
  for (const [key, value] of inherited) if (key !== 'V' || showsItsValue) widget.set(N(key), value)
  widget.delete(parentKey)
  if (names.length) widget.set(N('T'), PDFHexString.fromText(names.join('.')))
}

/** Marks every link target on a kept page with its page number, so the copy can point it at the new page later. */
function prepareKeptPage(page: PDFPage, pageIndexOf: Map<string, number>): void {
  page.node.delete(N('B')) // article beads link to the pages of the whole article
  page.node.delete(N('AA'))
  for (const annot of annotationDicts(page)) {
    annot.delete(N('P'))
    if (subtypeOf(annot) === 'Widget') cutFromFieldTree(annot)
    eachDest(annot, (dest) => {
      const first = dest.get(0)
      if (first instanceof PDFRef && pageIndexOf.has(first.tag)) dest.set(0, PDFNumber.of(pageIndexOf.get(first.tag) as number))
    })
  }
}

/** The other half: a marked link target in the copy now names the page in the new file. */
function repointLinks(out: PDFDocument): void {
  const refs = out.getPages().map((p) => p.ref)
  for (const page of out.getPages()) {
    for (const annot of annotationDicts(page)) {
      eachDest(annot, (dest) => {
        const first = dest.get(0)
        if (first instanceof PDFNumber) {
          const target = refs[first.asNumber()]
          if (target) dest.set(0, target)
        }
      })
    }
  }
}

/** Width and height from a PNG's header, or null when the bytes aren't a PNG. */
function pngSize(b: Uint8Array): { w: number; h: number } | null {
  if (b.length < 24 || b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) return null
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  return { w: v.getUint32(16), h: v.getUint32(20) }
}

function checkRendered(rendered: RenderedPage, index: number, width: number, height: number): void {
  const size = pngSize(rendered.png)
  const bad = (why: string): PdfError => new PdfError('redact', `Page ${index + 1} was not redacted: ${why}; render it again.`)
  if (!size) throw bad('the page picture is not a PNG')
  if (size.w !== rendered.widthPx || size.h !== rendered.heightPx) throw bad("the picture isn't the size it says it is")
  const want = width / height
  if (Math.abs(size.w / size.h - want) / want > 0.02) throw bad("the picture isn't the shape of the page")
}

function copyInfo(from: PDFDocument, to: PDFDocument): void {
  const text = (v: string | undefined, set: (s: string) => void): void => {
    if (v) set(v)
  }
  text(from.getTitle(), (s) => to.setTitle(s))
  text(from.getAuthor(), (s) => to.setAuthor(s))
  text(from.getSubject(), (s) => to.setSubject(s))
  text(from.getKeywords(), (s) => to.setKeywords([s]))
  text(from.getCreator(), (s) => to.setCreator(s))
  text(from.getProducer(), (s) => to.setProducer(s))
  const created = from.getCreationDate()
  const changed = from.getModificationDate()
  if (created) to.setCreationDate(created)
  if (changed) to.setModificationDate(changed)
  const xmp = from.catalog.lookupMaybe(N('Metadata'), PDFStream)
  if (xmp) to.catalog.set(N('Metadata'), to.context.register(xmp.clone(to.context)))
}

/**
 * Burns the marks in. For each page with marks, `renderPage` gives the picture of the page with the boxes already
 * black, and the page is replaced by one of the same size that holds only that picture. Its annotations go with
 * it. Marks count pages from 1; `renderPage` counts from 0. The input is not changed.
 *
 * The new file carries the pages (as they are for unmarked pages) and, unless `removeInfo` is set, the document
 * information. It does not carry the outline, the form's field list, named destinations or page labels.
 */
export async function applyRedactions(
  bytes: Uint8Array,
  marks: RedactionMark[],
  renderPage: RenderPage,
  opts: RedactOptions
): Promise<Uint8Array> {
  const src = await loadPdf(bytes)
  const count = src.getPageCount()
  const byPage = new Map<number, Rect[]>()
  for (const m of marks) {
    if (!Number.isInteger(m.page) || m.page < 1 || m.page > count) throw noSuchPage(m.page, count)
    const r = m.rect
    if (![r.x, r.y, r.w, r.h].every(Number.isFinite) || !(r.w > 0 && r.h > 0)) {
      throw new PdfError('input', 'A redaction box must have a width and a height above zero.')
    }
    byPage.set(m.page - 1, [...(byPage.get(m.page - 1) ?? []), r])
  }

  const srcPages = src.getPages()
  const pageIndexOf = new Map(srcPages.map((p, i) => [p.ref.tag, i] as const))
  const kept: number[] = []
  srcPages.forEach((page, i) => {
    if (byPage.has(i)) return
    prepareKeptPage(page, pageIndexOf)
    kept.push(i)
  })

  const out = await PDFDocument.create({ updateMetadata: false })
  const copies = new Map<number, PDFPage>()
  const copied = await out.copyPages(src, kept) // one call, so fonts and images shared by pages are copied once
  kept.forEach((index, k) => copies.set(index, copied[k]))

  for (let i = 0; i < count; i++) {
    const rects = byPage.get(i)
    if (!rects) {
      out.addPage(copies.get(i) as PDFPage)
      continue
    }
    const { width, height } = displaySize(srcPages[i])
    const rendered = await renderPage(i, rects)
    checkRendered(rendered, i, width, height)
    const picture = await out.embedPng(rendered.png)
    out.addPage([width, height]).drawImage(picture, { x: 0, y: 0, width, height })
  }
  repointLinks(out)

  // Safety net: a stray copy of a page would carry the marked text into the file.
  let leaves = 0
  for (const [, obj] of out.context.enumerateIndirectObjects()) if (obj instanceof PDFPageLeaf) leaves++
  if (leaves !== count) {
    throw new PdfError(
      'redact',
      'The redaction was stopped because the file would keep a hidden copy of a page; print the PDF to a new PDF and redact that one.'
    )
  }
  if (!opts.removeInfo) copyInfo(src, out)
  return out.save()
}
