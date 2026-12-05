// Applying redactions. A page with marks keeps its text, pictures and drawing except what lies under the marks,
// which is taken out of the page's drawing and painted over black (contentRedact.ts). A page that can't be cleaned
// that way, or that fails either check afterwards, is replaced by a new page of the same size that holds only a
// picture of the old one with the marked boxes painted black. Either way the text under the boxes is gone from the
// file, not just hidden. Pages without marks are copied over as they are, with their text.
//
// The result is built as a new file. Editing the original in place would leave the removed text in the file as
// unreachable objects, which pdf-lib still writes out. A new file holds only what is copied into it, and the copy
// is cleaned first so that a link, a form field or a bead on a kept page can't drag a marked page along.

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
import type { PDFContext, PDFObject, PDFPage } from 'pdf-lib'
import { readStream } from './content'
import { isUnsupported } from './content/stream'
import { keepDrawnResources, redactPageText, type PageWay } from './contentRedact'
import { PdfError } from './errors'
import { trimFonts } from './fontTrim'
import { annotationDicts, displaySize, loadPdf, subtypeOf } from './load'
import { noSuchPage } from './pageRanges'
import { withPdfJs } from './pdfjs'
import { pruneUnreachable } from './prune'
import type { Rect, RedactionMark } from './types'

export type { PageWay } from './contentRedact'

/** The redacted file, and how each marked page was redacted, in page order. */
export interface Redacted {
  bytes: Uint8Array
  pages: PageWay[]
}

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

function rectArea(rect: PDFArray): number {
  const n = rect.asArray().map((o) => (o instanceof PDFNumber ? o.asNumber() : 0))
  return n.length === 4 ? Math.abs((n[2] - n[0]) * (n[3] - n[1])) : 0
}

/**
 * Empties every annotation of a marked page, on the throwaway copy, before anything is copied: a note that replies
 * to one of them, a popup, a form action or a field on another page can point at it, and the copy would then carry
 * its text, value or look into the file.
 */
function scrubAnnotations(page: PDFPage): void {
  for (const annot of annotationDicts(page)) {
    for (const key of annot.keys()) if (key.decodeText() !== 'Type' && key.decodeText() !== 'Subtype') annot.delete(key)
  }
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
  // A hidden or empty widget shows nothing, so it doesn't get the value another widget of its field shows.
  const flags = widget.lookup(N('F'))
  const rect = widget.lookup(N('Rect'))
  const hidden = (flags instanceof PDFNumber && (flags.asNumber() & (2 | 32)) !== 0) || !(rect instanceof PDFArray) || rectArea(rect) === 0
  const showsItsValue = !hidden && type instanceof PDFName && (type.decodeText() === 'Tx' || type.decodeText() === 'Ch')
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
  const kept = xmp && withoutPdfaClaim(xmp, to.context)
  if (kept) to.catalog.set(N('Metadata'), to.context.register(kept))
}

const PDFAID = 'http://www.aiim.org/pdfa/ns/id/'

/**
 * The XMP without its PDF/A claim (pdfaid:part and pdfaid:conformance): a redacted copy has no OutputIntent, so it
 * must not say it is PDF/A. XMP without a claim is copied as it is; XMP that can't be read is left out.
 */
function withoutPdfaClaim(xmp: PDFStream, ctx: PDFContext): PDFStream | undefined {
  const raw = readStream(xmp)
  if (isUnsupported(raw)) return undefined
  let text = new TextDecoder('utf-8').decode(raw)
  const prefixes = [...text.matchAll(/xmlns:([\w.-]+)\s*=\s*["']([^"']*)["']/g)].filter((m) => m[2] === PDFAID).map((m) => m[1])
  if (prefixes.length === 0) return xmp.clone(ctx)
  for (const p of prefixes) {
    const key = `${p}:(?:part|conformance)`
    text = text
      .replace(new RegExp(`\\s${key}\\s*=\\s*("[^"]*"|'[^']*')`, 'g'), '')
      .replace(new RegExp(`<(${key})\\b[^>]*/>`, 'g'), '')
      .replace(new RegExp(`<(${key})\\b[^>]*>[\\s\\S]*?</\\1>`, 'g'), '')
  }
  return ctx.stream(new TextEncoder().encode(text), { Type: 'Metadata', Subtype: 'XML' })
}

/** A marked page as pdf.js reads it: all its text, and the text under each mark. Whitespace is left out of both. */
export interface MarkedRead {
  text: string
  under: string[]
}

const visible = (s: string): string => s.replace(/\s+/g, '')

/**
 * Reads marked pages (from 0) with pdf.js, independently of the code that removes text. A throwaway copy gets one
 * Highlight per mark in place of the page's own annotations: pdf.js fills each Highlight's overlaidText with the
 * text whose glyph midpoints lie under it, glyph by glyph.
 */
export async function readMarked(bytes: Uint8Array, pages: Map<number, Rect[]>): Promise<Map<number, MarkedRead>> {
  const out = new Map<number, MarkedRead>()
  if (pages.size === 0) return out
  const doc = await PDFDocument.load(bytes, { updateMetadata: false })
  const ctx = doc.context
  for (const [index, rects] of pages) {
    const page = doc.getPage(index)
    page.node.delete(N('Annots'))
    for (const r of rects) {
      const [x0, y0, x1, y1] = [r.x, r.y, r.x + r.w, r.y + r.h]
      page.node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Highlight', Rect: [x0, y0, x1, y1], QuadPoints: [x0, y1, x1, y1, x0, y0, x1, y0] })))
    }
  }
  const probe = await doc.save()
  return withPdfJs(probe, {}, async (pdf) => {
    for (const [index, rects] of pages) {
      const page = await pdf.getPage(index + 1)
      const annots = (await page.getAnnotations()) as { subtype?: string; overlaidText?: string }[]
      const under = annots.filter((a) => a.subtype === 'Highlight').map((a) => visible(a.overlaidText ?? ''))
      // A Highlight pdf.js didn't return can't vouch for its mark: count it as text left under it.
      while (under.length < rects.length) under.push('?')
      const content = await page.getTextContent({ disableNormalization: true })
      out.set(index, { text: visible(content.items.map((it) => ('str' in it ? it.str : '')).join('')), under })
    }
    return out
  })
}

/** The pages (from 0) where pdf.js still finds text under a mark: the second check on a page that kept its text. */
export async function textUnderMarks(bytes: Uint8Array, pages: Map<number, Rect[]>): Promise<number[]> {
  const read = await readMarked(bytes, pages)
  return [...read].filter(([, r]) => r.under.some((t) => t !== '')).map(([i]) => i)
}

/**
 * The third check: true when the copy holds more of some character than the original page had outside its marks,
 * as pdf.js reads both. That is text pdf.js saw under a mark that the rewrite kept but drew somewhere else, which
 * happens when another reader would place the page's text differently.
 */
export function keptFromUnder(before: MarkedRead, after: MarkedRead): boolean {
  const count = (s: string): Map<string, number> => {
    const m = new Map<string, number>()
    for (const c of s) m.set(c, (m.get(c) ?? 0) + 1)
    return m
  }
  const had = count(before.text)
  for (const [c, n] of count(before.under.join(''))) had.set(c, (had.get(c) ?? 0) - n)
  for (const [c, n] of count(after.text)) if (n > (had.get(c) ?? 0)) return true
  return false
}

/**
 * One build of the redacted file. Marked pages keep their text unless they are in `pictures` (page index to the
 * reason) or can't be cleaned; those become pictures from `picture`.
 */
async function build(
  bytes: Uint8Array,
  byPage: Map<number, Rect[]>,
  pictures: Map<number, string>,
  picture: (index: number, rects: Rect[]) => Promise<RenderedPage>,
  opts: RedactOptions
): Promise<Redacted> {
  const src = await loadPdf(bytes) // a throwaway copy: marked pages are rewritten on it before they are copied
  const count = src.getPageCount()
  const srcPages = src.getPages()
  const pageIndexOf = new Map(srcPages.map((p, i) => [p.ref.tag, i] as const))
  const ways: PageWay[] = []
  const kept: number[] = []
  for (const i of byPage.keys()) scrubAnnotations(srcPages[i])
  srcPages.forEach((page, i) => {
    const rects = byPage.get(i)
    if (rects) {
      const forced = pictures.get(i)
      const done = forced === undefined ? redactPageText(page, rects) : { ok: false as const, why: forced }
      ways.push(done.ok ? { page: i + 1, way: 'text' } : { page: i + 1, way: 'picture', why: done.why })
      if (!done.ok) return
    } else {
      prepareKeptPage(page, pageIndexOf)
      keepDrawnResources(page)
    }
    kept.push(i)
  })

  const out = await PDFDocument.create({ updateMetadata: false })
  const copies = new Map<number, PDFPage>()
  const copied = await out.copyPages(src, kept) // one call, so fonts and images shared by pages are copied once
  kept.forEach((index, k) => copies.set(index, copied[k]))

  for (let i = 0; i < count; i++) {
    const copy = copies.get(i)
    if (copy) {
      out.addPage(copy)
      continue
    }
    const { width, height } = displaySize(srcPages[i])
    const rendered = await picture(i, byPage.get(i) as Rect[])
    checkRendered(rendered, i, width, height)
    const image = await out.embedPng(rendered.png)
    out.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height })
  }
  repointLinks(out)
  if (!opts.removeInfo) copyInfo(src, out)
  // Fonts kept for the rest of the text would still list, and draw, the removed characters.
  if (byPage.size > 0) trimFonts(out)
  pruneUnreachable(out)

  // Safety net: a stray copy of a page would carry the marked text into the file.
  let leaves = 0
  for (const [, obj] of out.context.enumerateIndirectObjects()) if (obj instanceof PDFPageLeaf) leaves++
  if (leaves !== count) {
    throw new PdfError(
      'redact',
      'The redaction was stopped because the file would keep a hidden copy of a page; print the PDF to a new PDF and redact that one.'
    )
  }
  return { bytes: await out.save(), pages: ways }
}

/**
 * Burns the marks in. A page with marks keeps everything not under them: the glyphs under a mark are removed from
 * its drawing and the boxes are drawn black. A page that can't be cleaned that way (a picture under a mark, say),
 * or where a check afterwards still finds text under a mark, is replaced by one of the same size that holds only
 * the picture `renderPage` gives, with the boxes already black. A marked page loses its annotations either way.
 * Marks count pages from 1; `renderPage` counts from 0. The input is not changed.
 *
 * The new file carries the pages (as they are for unmarked pages) and, unless `removeInfo` is set, the document
 * information, without any PDF/A claim. It does not carry the outline, the form's field list, named destinations
 * or page labels. `pages` says, for each marked page, which way it went and why.
 */
export async function applyRedactions(
  bytes: Uint8Array,
  marks: RedactionMark[],
  renderPage: RenderPage,
  opts: RedactOptions
): Promise<Redacted> {
  const count = (await loadPdf(bytes)).getPageCount()
  const byPage = new Map<number, Rect[]>()
  for (const m of marks) {
    if (!Number.isInteger(m.page) || m.page < 1 || m.page > count) throw noSuchPage(m.page, count)
    const r = m.rect
    if (![r.x, r.y, r.w, r.h].every(Number.isFinite) || !(r.w > 0 && r.h > 0)) {
      throw new PdfError('input', 'A redaction box must have a width and a height above zero.')
    }
    byPage.set(m.page - 1, [...(byPage.get(m.page - 1) ?? []), r])
  }

  const rendered = new Map<number, RenderedPage>()
  const picture = async (index: number, rects: Rect[]): Promise<RenderedPage> => {
    let r = rendered.get(index)
    if (!r) {
      r = await renderPage(index, rects)
      rendered.set(index, r)
    }
    return r
  }
  const pictures = new Map<number, string>()
  const before = await readMarked(bytes, byPage)
  // Each pass that finds text left under a mark makes those pages pictures, so this ends within one pass per page.
  for (;;) {
    const result = await build(bytes, byPage, pictures, picture, opts)
    const textPages = new Map(result.pages.filter((p) => p.way === 'text').map((p) => [p.page - 1, byPage.get(p.page - 1) as Rect[]] as const))
    const after = await readMarked(result.bytes, textPages)
    let failed = false
    for (const [index, read] of after) {
      if (read.under.some((t) => t !== '')) pictures.set(index, 'the check after removing the text still found text under a mark')
      else if (keptFromUnder(before.get(index) as MarkedRead, read)) pictures.set(index, 'the check found text from under a mark drawn elsewhere on the page')
      else continue
      failed = true
    }
    if (!failed) return result
  }
}
