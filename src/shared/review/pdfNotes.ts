// PDF notes as threads. A note is an annotation another
// reader would show: a sticky note, a highlight, a free text box. A reply is a standard /Text annotation with /IRT
// (in reply to) and /RT /R. Resolving a note is a state annotation on it (/StateModel /Review, /State /Completed), the
// way Acrobat marks one done. Other readers therefore show the same thread.
//
// Everything here returns new bytes; the input is never changed.

import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString } from 'pdf-lib'
import type { PDFObject } from 'pdf-lib'
import { PdfError } from '../pdf/errors'
import { loadPdf, subtypeOf } from '../pdf/load'
import { extractItems, span, type TextItem } from '../pdf/text'
import type { Rect } from '../pdf/types'

/** The annotation types that carry a person's note (not links, form fields, popups or redaction marks). */
const NOTE_TYPES = new Set(['Text', 'Highlight', 'Underline', 'StrikeOut', 'Squiggly', 'FreeText', 'Ink', 'Stamp', 'Caret', 'Square', 'Circle', 'Line', 'Polygon', 'PolyLine'])
const QUAD_TYPES = new Set(['Highlight', 'Underline', 'StrikeOut', 'Squiggly'])

export interface PdfNote {
  /** The annotation's object, such as "12 0 R". Stable for one file. */
  id: string
  /** From 1. */
  page: number
  /** The annotation subtype: Text, Highlight, FreeText... */
  kind: string
  author: string
  text: string
  /** ISO date and time, or '' when the file doesn't say. */
  date: string
  /** The words under a highlight, underline or strike-through, or ''. */
  quote: string
  /** The id of the note this answers, or null for a note that starts a thread. */
  replyTo: string | null
  /** The latest review state set on this note ("Completed", "None"...), or null when none was set. */
  state: string | null
  rect: Rect | null
}

/** Whether a state closes the note: any state of the Review model except None. */
export const isResolvedState = (state: string | null): boolean => state !== null && state !== 'None'

export interface NoteThread {
  note: PdfNote
  replies: PdfNote[]
  resolved: boolean
}

/** Groups notes into threads: each note that answers nothing, with the replies to it (and to its replies) in order. */
export function noteThreads(notes: readonly PdfNote[]): NoteThread[] {
  const byId = new Map(notes.map((n) => [n.id, n]))
  const root = (n: PdfNote): PdfNote => {
    let cur = n
    for (let hops = 0; cur.replyTo !== null && hops < 50; hops++) {
      const up = byId.get(cur.replyTo)
      if (!up) break
      cur = up
    }
    return cur
  }
  const replies = new Map<string, PdfNote[]>()
  for (const n of notes) {
    if (n.replyTo === null) continue
    const r = root(n)
    if (r === n || r.replyTo !== null) continue // an answer to a note that is not in the file starts nothing
    replies.set(r.id, [...(replies.get(r.id) ?? []), n])
  }
  return notes
    .filter((n) => n.replyTo === null || !byId.has(n.replyTo))
    .map((note) => ({ note, replies: replies.get(note.id) ?? [], resolved: isResolvedState(note.state) }))
}

// ---------------------------------------------------------------- reading

const NAME = (k: string): PDFName => PDFName.of(k)

function text(d: PDFDict, key: string): string {
  const v = d.lookup(NAME(key))
  return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : ''
}

function numbers(d: PDFDict, key: string): number[] {
  const a = d.lookup(NAME(key))
  if (!(a instanceof PDFArray)) return []
  const out: number[] = []
  for (let i = 0; i < a.size(); i++) {
    const n = a.lookup(i)
    if (n instanceof PDFNumber) out.push(n.asNumber())
  }
  return out
}

function rectOf(d: PDFDict): Rect | null {
  const r = numbers(d, 'Rect')
  if (r.length < 4) return null
  const [x0, y0, x1, y1] = [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])]
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/** The boxes a highlight covers: one for each four points in /QuadPoints. */
function quadRects(d: PDFDict): Rect[] {
  const q = numbers(d, 'QuadPoints')
  const out: Rect[] = []
  for (let i = 0; i + 7 < q.length; i += 8) {
    const xs = [q[i], q[i + 2], q[i + 4], q[i + 6]]
    const ys = [q[i + 1], q[i + 3], q[i + 5], q[i + 7]]
    const x = Math.min(...xs)
    const y = Math.min(...ys)
    out.push({ x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y })
  }
  return out
}

/** "D:20261018143005+02'00'" as an ISO local time "2026-10-18T14:30:05". */
export function pdfDateToIso(s: string): string {
  const m = /D:(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?/.exec(s)
  return m ? `${m[1]}-${m[2] ?? '01'}-${m[3] ?? '01'}T${m[4] ?? '00'}:${m[5] ?? '00'}:${m[6] ?? '00'}` : ''
}

/** An ISO time as a PDF date string. */
export function isoToPdfDate(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`
}

interface Found {
  ref: PDFRef
  dict: PDFDict
  page: number
}

/** Every annotation of every page, with its reference. */
function annotations(doc: PDFDocument): Found[] {
  const out: Found[] = []
  doc.getPages().forEach((p, i) => {
    const annots = p.node.Annots()
    if (!annots) return
    for (let k = 0; k < annots.size(); k++) {
      const ref = annots.get(k)
      if (!(ref instanceof PDFRef)) continue
      const dict = doc.context.lookupMaybe(ref, PDFDict)
      if (dict) out.push({ ref, dict, page: i + 1 })
    }
  })
  return out
}

/** The characters of the page's text that lie inside the boxes, in reading order. */
export function textUnder(items: readonly TextItem[], rects: readonly Rect[]): string {
  const parts: string[] = []
  for (const it of items) {
    if (!it.str) continue
    const cy = it.y + it.size * 0.3
    let got = ''
    for (let i = 0; i < it.str.length; i++) {
      const { x0, x1 } = span(it, i, i)
      const cx = (x0 + x1) / 2
      if (rects.some((r) => cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h)) got += it.str[i]
    }
    if (got.trim()) parts.push(got.trim())
  }
  return parts.join(' ').replace(/\s+/g, ' ')
}

export interface ReadOptions {
  /** Also read the words under highlights (reads the page text with pdf.js; slower). */
  quotes?: boolean
}

/** The notes in a PDF, replies included in file order; state annotations are folded into the note they mark. */
export async function readPdfNotes(bytes: Uint8Array, opts: ReadOptions = {}): Promise<PdfNote[]> {
  const doc = await loadPdf(bytes)
  const found = annotations(doc)
  const idOf = (r: PDFRef): string => r.tag
  const notes: PdfNote[] = []
  const states = new Map<string, { state: string; at: string }>()
  for (const f of found) {
    const sub = subtypeOf(f.dict)
    if (!NOTE_TYPES.has(sub)) continue
    const irt = f.dict.get(NAME('IRT'))
    const replyTo = irt instanceof PDFRef ? idOf(irt) : null
    const date = pdfDateToIso(text(f.dict, 'M') || text(f.dict, 'CreationDate'))
    const state = f.dict.lookup(NAME('State'))
    if (replyTo !== null && state instanceof PDFString) {
      const model = f.dict.lookup(NAME('StateModel'))
      if (model instanceof PDFString && model.decodeText() !== 'Review') continue
      const prev = states.get(replyTo)
      if (!prev || date >= prev.at) states.set(replyTo, { state: state.decodeText(), at: date })
      continue
    }
    notes.push({ id: idOf(f.ref), page: f.page, kind: sub, author: text(f.dict, 'T'), text: text(f.dict, 'Contents'), date, quote: '', replyTo, state: null, rect: rectOf(f.dict) })
  }
  for (const n of notes) n.state = states.get(n.id)?.state ?? null
  if (opts.quotes) {
    const wanted = new Map<number, PdfNote[]>()
    for (const n of notes) if (QUAD_TYPES.has(n.kind)) wanted.set(n.page, [...(wanted.get(n.page) ?? []), n])
    if (wanted.size) {
      const items = await extractItems(bytes, { pages: [...wanted.keys()] })
      const dicts = new Map(found.map((f) => [idOf(f.ref), f.dict]))
      for (const [page, list] of wanted) {
        const here = items.filter((i) => i.page === page)
        for (const n of list) n.quote = textUnder(here, quadRects(dicts.get(n.id) as PDFDict))
      }
    }
  }
  return notes
}

// ---------------------------------------------------------------- reply and resolve

function findAnnot(doc: PDFDocument, id: string): Found {
  const hit = annotations(doc).find((f) => f.ref.tag === id)
  if (!hit) throw new PdfError('input', 'That note is not in this PDF any more; refresh the notes list and try again.')
  return hit
}

function addRecord(doc: PDFDocument, parent: Found, entries: Record<string, unknown>, content: string, author: string, now: Date): void {
  const rect = (parent.dict.get(NAME('Rect')) as PDFArray | undefined)?.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : 0)) ?? [0, 0, 0, 0]
  const dict = doc.context.obj({
    Type: 'Annot',
    Subtype: 'Text',
    Rect: rect,
    F: 28,
    Name: 'Comment',
    IRT: parent.ref,
    RT: 'R',
    ...entries
  })
  dict.set(NAME('T'), PDFHexString.fromText(author))
  dict.set(NAME('M'), PDFString.of(isoToPdfDate(now)))
  dict.set(NAME('CreationDate'), PDFString.of(isoToPdfDate(now)))
  dict.set(NAME('Contents'), PDFHexString.fromText(content))
  doc.getPage(parent.page - 1).node.addAnnot(doc.context.register(dict))
}

/** Adds a reply to a note (a standard /Text annotation in reply to it). */
export async function replyToNote(bytes: Uint8Array, noteId: string, reply: string, author: string, now: Date = new Date()): Promise<Uint8Array> {
  if (!reply.trim()) throw new PdfError('input', 'Write the reply first; an empty reply is not added.')
  const doc = await loadPdf(bytes)
  addRecord(doc, findAnnot(doc, noteId), {}, reply.trim(), author, now)
  return doc.save()
}

/** Marks a note resolved (state Completed) or open again (state None), as a state annotation in reply to it. */
export async function setNoteState(bytes: Uint8Array, noteId: string, resolved: boolean, author: string, now: Date = new Date()): Promise<Uint8Array> {
  const doc = await loadPdf(bytes)
  const parent = findAnnot(doc, noteId)
  const state = resolved ? 'Completed' : 'None'
  addRecord(doc, parent, { StateModel: PDFString.of('Review'), State: PDFString.of(state) }, `${state} set by ${author}`, author, now)
  return doc.save()
}

// ---------------------------------------------------------------- summary

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim()
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 3).trimEnd()}...` : s)
// Markdown the TG grammar would read as something else if it opened a line or a pair: asterisks and a leading hash.
const plain = (s: string): string => oneLine(s).replace(/\*/g, '').replace(/^#+\s*/, '')

/**
 * A TG draft that lists the notes: one bullet for each thread, in page order, with the page, the author, the words
 * it quotes and the note, and the replies and the state under it. Notes with nothing in them (a bare highlight) are
 * listed with their quote only.
 */
export function summarizeNotes(notes: readonly PdfNote[], source: { name: string; date: string }): string {
  const threads = noteThreads(notes).sort((a, b) => a.note.page - b.note.page)
  const title = `Notes on ${source.name.replace(/\.pdf$/i, '')}`
  const lines: string[] = ['---', `title: ${title}`, `date: ${source.date}`, 'style: paper', '---', '', `## ${title}`, '']
  if (!threads.length) {
    lines.push(`${plain(source.name)} has no notes.`, '')
    return lines.join('\n')
  }
  const people = new Set(notes.map((n) => n.author).filter(Boolean))
  lines.push(`${threads.length} ${threads.length === 1 ? 'note' : 'notes'} from ${people.size} ${people.size === 1 ? 'person' : 'people'}, by page.`, '')
  let page = 0
  for (const t of threads) {
    if (t.note.page !== page) {
      page = t.note.page
      lines.push(`### Page ${page}`, '')
    }
    const who = plain(t.note.author) || 'Unknown'
    const said = plain(t.note.text)
    const quote = plain(t.note.quote)
    lines.push(`- **${who}**${quote ? ` on "${clip(quote, 160)}"` : ''}${said ? `: ${said}` : ''}${t.resolved ? ' (resolved)' : ''}`)
    for (const r of t.replies) lines.push(`  - **${plain(r.author) || 'Unknown'}** replied: ${plain(r.text)}`)
    lines.push('')
  }
  return lines.join('\n')
}

// ---------------------------------------------------------------- import from reviewers' copies

/** Keys that tie an annotation to a page or to the copy it came from; they are not copied. */
const SKIP = new Set(['P', 'Popup', 'Parent'])

/** Copies an object from one document into another, with everything it points to. */
function clone(obj: PDFObject, from: PDFDocument, to: PDFDocument, memo: Map<string, PDFRef>, skip: Set<string> = new Set()): PDFObject {
  if (obj instanceof PDFRef) {
    const seen = memo.get(obj.tag)
    if (seen) return seen
    const made = to.context.nextRef()
    memo.set(obj.tag, made)
    const target = from.context.lookup(obj)
    if (target !== undefined) to.context.assign(made, clone(target, from, to, memo))
    return made
  }
  if (obj instanceof PDFStream) {
    const dict = clone(obj.dict, from, to, memo) as PDFDict
    return PDFRawStream.of(dict, (obj as PDFRawStream).getContents())
  }
  if (obj instanceof PDFDict) {
    const out = PDFDict.withContext(to.context)
    for (const [k, v] of obj.entries()) {
      const key = k.decodeText()
      if (skip.has(key)) continue
      // A reply to something that was not brought along is left as a plain note.
      if (skip.size > 0 && key === 'IRT' && !(v instanceof PDFRef && memo.has(v.tag))) continue
      out.set(k, clone(v, from, to, memo))
    }
    return out
  }
  if (obj instanceof PDFArray) {
    const out = PDFArray.withContext(to.context)
    for (let i = 0; i < obj.size(); i++) out.push(clone(obj.get(i), from, to, memo))
    return out
  }
  return obj
}

/** One annotation of the copy, made again in `to`. The reference is remembered so a reply finds its note. */
function cloneAnnot(f: Found, from: PDFDocument, to: PDFDocument, memo: Map<string, PDFRef>): PDFRef {
  const made = to.context.nextRef()
  memo.set(f.ref.tag, made)
  to.context.assign(made, clone(f.dict, from, to, memo, SKIP))
  return made
}

const r1 = (n: number): string => String(Math.round(n * 2) / 2)

/**
 * What makes two annotations the same note: the page, the kind, the author, the words and the place, and for a reply
 * the note it answers. Dates are left out, so a reviewer's copy saved again still matches.
 */
function noteKey(f: Found, byRef: Map<string, Found>, depth = 0): string {
  const rect = rectOf(f.dict)
  const irt = f.dict.get(NAME('IRT'))
  const up = irt instanceof PDFRef ? byRef.get(irt.tag) : undefined
  const parent = up && depth < 8 ? noteKey(up, byRef, depth + 1) : ''
  const state = text(f.dict, 'State')
  return [f.page, subtypeOf(f.dict), oneLine(text(f.dict, 'T')), oneLine(text(f.dict, 'Contents')), rect ? `${r1(rect.x)},${r1(rect.y)},${r1(rect.w)},${r1(rect.h)}` : '', state, parent].join('|')
}

export interface ImportCopy {
  /** The copy's file name, shown in the result and used as the author of a note that has none. */
  name: string
  bytes: Uint8Array
}

export interface ImportResult {
  bytes: Uint8Array
  added: number
  /** Notes that were already in the file (or in an earlier copy) and were left out. */
  skipped: number
  /** Per copy, in the order given. */
  copies: { name: string; added: number; skipped: number }[]
  /** Notes on pages that the file doesn't have. */
  ignored: number
}

/**
 * Brings the notes from reviewers' copies of the same PDF into `base`: each note goes to the same page number,
 * with its author, its date and its replies. A note the file already has is skipped, so importing the same copy twice
 * adds each note once. The copies are only read. Returns the new file; `base` is not changed.
 */
export async function importNotes(base: Uint8Array, copies: readonly ImportCopy[]): Promise<ImportResult> {
  const dst = await loadPdf(base)
  const result: ImportResult = { bytes: base, added: 0, skipped: 0, copies: [], ignored: 0 }
  const present = new Map<string, PDFRef>()
  const index = (): Map<string, Found> => new Map(annotations(dst).map((f) => [f.ref.tag, f]))
  {
    const byRef = index()
    for (const f of byRef.values()) if (NOTE_TYPES.has(subtypeOf(f.dict))) present.set(noteKey(f, byRef), f.ref)
  }
  const pages = dst.getPageCount()
  for (const copy of copies) {
    const src = await loadPdf(copy.bytes, copy.name)
    const srcAll = annotations(src)
    const srcByRef = new Map(srcAll.map((f) => [f.ref.tag, f]))
    const memo = new Map<string, PDFRef>()
    const counts = { name: copy.name, added: 0, skipped: 0 }
    const mine = srcAll.filter((f) => NOTE_TYPES.has(subtypeOf(f.dict)))
    // The notes before the replies, so a reply that stays can find the note it answers.
    mine.sort((a, b) => Number(a.dict.has(NAME('IRT'))) - Number(b.dict.has(NAME('IRT'))))
    for (const f of mine) {
      if (f.page > pages) {
        result.ignored++
        continue
      }
      const key = noteKey(f, srcByRef)
      const have = present.get(key)
      if (have) {
        memo.set(f.ref.tag, have)
        counts.skipped++
        continue
      }
      const ref = cloneAnnot(f, src, dst, memo)
      present.set(key, ref)
      const made = dst.context.lookupMaybe(ref, PDFDict)
      if (made && !text(made, 'T')) made.set(NAME('T'), PDFHexString.fromText(copy.name.replace(/\.pdf$/i, '')))
      dst.getPage(f.page - 1).node.addAnnot(ref)
      counts.added++
    }
    result.copies.push(counts)
    result.added += counts.added
    result.skipped += counts.skipped
  }
  if (result.added > 0) result.bytes = await dst.save()
  return result
}
