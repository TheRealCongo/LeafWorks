// Links in a PDF: reading where each one goes, and adding, changing and removing them (Acrobat's Link tool).
// A link is a /Link annotation: a box on the page with a web address (/A /URI) or a page of the same file (/Dest).
// New links have no border, so they don't draw a box over the page; the text under them shows what they are.
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString, type PDFDocument, type PDFObject } from 'pdf-lib'
import { PdfError } from './errors'
import { loadPdf } from './load'
import type { Rect } from './types'

export type LinkTarget = { kind: 'url'; url: string } | { kind: 'page'; page: number } | { kind: 'other'; label: string }

export interface LinkInfo {
  /** From 1. */
  page: number
  /** Its place in the page's annotation list, which `editLinks` names it by. */
  index: number
  rect: Rect
  target: LinkTarget
}

export type LinkEdit =
  | { op: 'add'; page: number; rect: Rect; target: LinkTarget }
  | { op: 'set'; page: number; index: number; target: LinkTarget }
  | { op: 'remove'; page: number; index: number }

const text = (o: PDFObject | undefined): string | null => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : o instanceof PDFName ? o.decodeText() : null)

/** Reads what a typed link target means: a page number, or a web or mail address. Null when it is neither. */
export function parseTarget(input: string, pageCount: number): LinkTarget | null {
  const s = input.trim()
  const n = /^(?:page\s*)?(\d+)$/i.exec(s)
  if (n) {
    const page = Number(n[1])
    return page >= 1 && page <= pageCount ? { kind: 'page', page } : null
  }
  if (/^(https?:\/\/|mailto:)\S+$/i.test(s)) return { kind: 'url', url: s }
  if (/^www\.\S+\.\S+$/i.test(s)) return { kind: 'url', url: `https://${s}` }
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return { kind: 'url', url: `mailto:${s}` }
  return null
}

export function targetLabel(t: LinkTarget): string {
  return t.kind === 'url' ? t.url.replace(/^mailto:/i, '') : t.kind === 'page' ? `Page ${t.page}` : t.label
}

/** A named destination from the catalog's /Dests or the /Names /Dests tree. */
function namedDest(doc: PDFDocument, name: string): PDFObject | undefined {
  const old = doc.catalog.lookupMaybe(PDFName.of('Dests'), PDFDict)
  const direct = old?.lookup(PDFName.of(name))
  if (direct) return direct
  const names = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict)?.lookupMaybe(PDFName.of('Dests'), PDFDict)
  const seen = new Set<PDFDict>()
  const walk = (node: PDFDict | undefined): PDFObject | undefined => {
    if (!node || seen.has(node)) return undefined
    seen.add(node)
    const list = node.lookupMaybe(PDFName.of('Names'), PDFArray)
    for (let i = 0; list && i + 1 < list.size(); i += 2) if (text(list.lookup(i)) === name) return list.lookup(i + 1)
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray)
    for (let i = 0; kids && i < kids.size(); i++) {
      const found = walk(kids.lookupMaybe(i, PDFDict))
      if (found) return found
    }
    return undefined
  }
  return walk(names)
}

function destPage(doc: PDFDocument, dest: PDFObject | undefined, refs: PDFRef[]): number | null {
  let d = dest
  const name = text(d)
  if (name !== null) d = namedDest(doc, name)
  if (d instanceof PDFDict) d = d.lookup(PDFName.of('D'))
  if (!(d instanceof PDFArray) || d.size() === 0) return null
  const first = d.get(0)
  if (first instanceof PDFRef) {
    const i = refs.indexOf(first)
    return i >= 0 ? i + 1 : null
  }
  // Some writers give a page number (from 0) instead of a page object.
  return first instanceof PDFNumber && refs[first.asNumber()] ? first.asNumber() + 1 : null
}

function targetOf(doc: PDFDocument, a: PDFDict, refs: PDFRef[]): LinkTarget {
  const action = a.lookup(PDFName.of('A'))
  if (action instanceof PDFDict) {
    const s = text(action.get(PDFName.of('S')))
    if (s === 'URI') {
      const uri = text(action.lookup(PDFName.of('URI')))
      if (uri) return { kind: 'url', url: uri }
    }
    if (s === 'GoTo') {
      const p = destPage(doc, action.lookup(PDFName.of('D')), refs)
      if (p) return { kind: 'page', page: p }
    }
    const f = action.lookup(PDFName.of('F'))
    const file = text(f instanceof PDFDict ? (f.lookup(PDFName.of('UF')) ?? f.lookup(PDFName.of('F'))) : f)
    return { kind: 'other', label: s === 'GoToR' || s === 'Launch' ? `Opens a file${file ? `: ${file}` : ''}` : `A ${s ?? 'link'} action` }
  }
  const p = destPage(doc, a.lookup(PDFName.of('Dest')), refs)
  return p ? { kind: 'page', page: p } : { kind: 'other', label: 'A link with no target' }
}

function rectOf(a: PDFDict): Rect {
  const r = a.lookupMaybe(PDFName.of('Rect'), PDFArray)
  const n = r ? r.asArray().map((x) => (x instanceof PDFNumber ? x.asNumber() : 0)) : [0, 0, 0, 0]
  return { x: Math.min(n[0], n[2]), y: Math.min(n[1], n[3]), w: Math.abs(n[2] - n[0]), h: Math.abs(n[3] - n[1]) }
}

function linksOf(doc: PDFDocument): LinkInfo[] {
  const pages = doc.getPages()
  const refs = pages.map((p) => p.ref)
  const out: LinkInfo[] = []
  pages.forEach((p, pi) => {
    const annots = p.node.Annots()
    for (let i = 0; annots && i < annots.size(); i++) {
      const a = annots.lookupMaybe(i, PDFDict)
      if (a && text(a.get(PDFName.of('Subtype'))) === 'Link') out.push({ page: pi + 1, index: i, rect: rectOf(a), target: targetOf(doc, a, refs) })
    }
  })
  return out
}

export async function listLinks(bytes: Uint8Array): Promise<LinkInfo[]> {
  return linksOf(await loadPdf(bytes))
}

function writeTarget(doc: PDFDocument, a: PDFDict, t: LinkTarget): void {
  a.delete(PDFName.of('A'))
  a.delete(PDFName.of('Dest'))
  if (t.kind === 'url') {
    if (!/^(https?:|mailto:)/i.test(t.url)) throw new PdfError('input', 'A link can go to a web address (https://...), a mail address or a page of this file.')
    a.set(PDFName.of('A'), doc.context.obj({ S: 'URI', URI: PDFString.of(t.url) }))
  } else if (t.kind === 'page') {
    const page = doc.getPages()[t.page - 1]
    if (!page) throw new PdfError('input', `Page ${t.page} doesn't exist; this file has ${doc.getPageCount()} pages.`)
    a.set(PDFName.of('Dest'), doc.context.obj([page.ref, PDFName.of('Fit')]))
  } else throw new PdfError('input', 'Pick a web address or a page for the link.')
}

/** Adds, changes and removes links in one go. Pages and indexes are as `listLinks` gave them before any change. */
export async function editLinks(bytes: Uint8Array, edits: LinkEdit[]): Promise<Uint8Array> {
  const doc = await loadPdf(bytes)
  const pages = doc.getPages()
  const gone = new Map<number, Set<number>>()
  const linkAt = (page: number, index: number): PDFDict => {
    const a = pages[page - 1]?.node.Annots()?.lookupMaybe(index, PDFDict)
    if (!a || text(a.get(PDFName.of('Subtype'))) !== 'Link') throw new PdfError('input', `There is no link ${index} on page ${page}.`)
    return a
  }
  for (const e of edits) {
    if (e.op === 'set') writeTarget(doc, linkAt(e.page, e.index), e.target)
    else if (e.op === 'remove') {
      linkAt(e.page, e.index)
      if (!gone.has(e.page)) gone.set(e.page, new Set())
      gone.get(e.page)!.add(e.index)
    }
  }
  for (const [page, indexes] of gone) {
    const annots = pages[page - 1].node.Annots()!
    for (const i of [...indexes].sort((x, y) => y - x)) annots.remove(i)
  }
  for (const e of edits) {
    if (e.op !== 'add') continue
    const page = pages[e.page - 1]
    if (!page) throw new PdfError('input', `Page ${e.page} doesn't exist; this file has ${pages.length} pages.`)
    if (!(e.rect.w > 0 && e.rect.h > 0)) throw new PdfError('input', 'A link needs a box with some width and height.')
    const a = doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [e.rect.x, e.rect.y, e.rect.x + e.rect.w, e.rect.y + e.rect.h], Border: [0, 0, 0], P: page.ref }) as PDFDict
    writeTarget(doc, a, e.target)
    page.node.addAnnot(doc.context.register(a))
  }
  return doc.save()
}
