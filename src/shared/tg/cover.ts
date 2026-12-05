// The cover on the Write page: what each style prints on its cover (typed in place on the Draft) and what the Inspector
// holds (the fields that print elsewhere or not at all), the plain words for each field, the messages for an empty one,
// and the questions a guided form leaves in a field ("[What is the title?]", src/shared/kits/assemble.ts).
//
// Members never see the front matter: these are its keys, named the way the page shows them.

import type { PressDoc } from './model'
import { getMeta } from './model'
import type { StyleManifest } from '../styles/manifest'

/** How a style draws its first page: the Guide's cover, the Training Guide's, the memorandum's first page, or none. */
export type CoverKind = 'guide' | 'tg' | 'memo' | 'strip'

export interface CoverLayout {
  kind: CoverKind
  /** Typed in place on the Draft, in print order. */
  page: string[]
  /** In the Inspector: printed elsewhere (header, footer, signature) or not at all (PDF properties). */
  panel: string[]
}

/** The keys a document carries for LeafWorks itself, never shown as fields. */
export const INTERNAL_KEYS: ReadonlySet<string> = new Set(['style', 'kit', 'template'])

const PDF_FIELDS = ['release', 'pdf_subject', 'author']

const LAYOUTS: Record<CoverKind, Omit<CoverLayout, 'kind'>> = {
  guide: { page: ['cover_title', 'cover_subtitle', 'authority'], panel: ['title', 'date', 'cover_logo', ...PDF_FIELDS] },
  tg: { page: ['unit', 'cover_title', 'cover_subtitle', 'authority'], panel: ['title', 'date', 'distribution_1', 'distribution_2', ...PDF_FIELDS] },
  memo: { page: ['office_symbol', 'date', 'subject'], panel: ['title', 'distribution_1', 'distribution_2', 'signature', 'footer', 'unit', 'contents', ...PDF_FIELDS] },
  strip: { page: ['title'], panel: PDF_FIELDS }
}

/**
 * What a style prints on its first page and what the Inspector holds. Each field the style needs has a place: one the
 * layout doesn't show (a user style's own) goes in the Inspector.
 */
export function coverLayout(style: StyleManifest): CoverLayout {
  const kind: CoverKind = style.publication === 'training-guide' ? 'tg' : style.publication === 'memo' ? 'memo' : style.structure.cover ? 'guide' : 'strip'
  const base = LAYOUTS[kind]
  const page = style.id === 'opord' ? ['title', 'date'] : [...base.page]
  const panel = style.id === 'opord' ? ['banner', ...PDF_FIELDS] : [...base.panel]
  for (const k of style.structure.requiredMeta) if (!INTERNAL_KEYS.has(k) && !page.includes(k) && !panel.includes(k)) panel.push(k)
  return { kind, page, panel }
}

/** Every field a style shows, on the page first, in order. */
export function shownFields(style: StyleManifest): string[] {
  const l = coverLayout(style)
  return [...l.page, ...l.panel.filter((k) => !l.page.includes(k))]
}

/** What the reader selects at the top of the Draft. */
export function coverName(kind: CoverKind): string {
  return kind === 'strip' ? 'Document details' : kind === 'memo' ? 'First page' : 'Cover'
}

// ---------------------------------------------------------------- the fields

export interface FieldDef {
  label: string
  /** The label beside the field in Document details. */
  short?: string
  /** The grey text an empty field shows. */
  hint?: string
  /** What the field does, for the tooltip on the page. */
  what?: string
  /** What the field does, under it in the Inspector. */
  help?: string
  /** The field in a sentence ("the subtitle"). */
  noun: string
  /** What an empty one is missing ("a subtitle"). */
  needs?: string
}

const FIELDS: Record<string, FieldDef> = {
  title: { label: 'Document title', short: 'Title', hint: 'Title', help: 'Kept in the PDF as its title.', noun: 'document title', needs: 'a document title' },
  cover_title: { label: 'Cover title', hint: 'Title on the cover', what: 'Printed large on the cover. Enter starts a second line.', noun: 'cover title', needs: 'a cover title' },
  cover_subtitle: { label: 'Subtitle', hint: 'Subtitle', what: 'Printed under the cover title.', noun: 'subtitle', needs: 'a subtitle' },
  authority: { label: 'Status', hint: 'Who the guide is for, and who stands behind it', what: 'Printed under Status on the cover.', noun: 'status statement', needs: 'a status statement' },
  date: { label: 'Date', short: 'Date', hint: 'Date, as it should read', help: 'Written as it should read, for example 5 December 2026; the PDF is dated with it too.', noun: 'date', needs: 'a date' },
  unit: { label: 'Unit', hint: 'Unit name', what: 'Printed above the title on the cover.', noun: 'unit', needs: 'a unit' },
  office_symbol: { label: 'Office symbol', hint: 'Office symbol', what: 'Printed at the top left of the first page.', noun: 'office symbol', needs: 'an office symbol' },
  subject: { label: 'Subject', hint: 'What the memorandum is about', what: 'Printed after SUBJECT on the first page.', noun: 'subject', needs: 'a subject' },
  distribution_1: { label: 'Distribution line 1', hint: 'Who the document is for', help: 'Printed at the top of every page, under [Unclassified].', noun: 'first distribution line', needs: 'a distribution line' },
  distribution_2: { label: 'Distribution line 2', hint: 'A second line, if one is needed', noun: 'second distribution line' },
  signature: { label: 'Signature', help: 'Printed after the last numbered paragraph, from the middle of the page.', noun: 'signature', needs: 'a signature' },
  footer: { label: 'Footer', help: 'Printed at the bottom left of every page; left empty, it is the unit name and TRAINING USE ONLY.', noun: 'footer' },
  contents: { label: 'Contents', noun: 'contents setting' },
  banner: { label: 'Banner line', hint: 'For example UNCLASSIFIED // FOR TRAINING', help: 'Printed at the top and bottom of every page.', noun: 'banner line', needs: 'a banner line' },
  pdf_subject: { label: 'PDF subject', hint: 'A line about the document', help: "Kept in the PDF's properties.", noun: 'PDF subject', needs: 'a PDF subject' },
  author: { label: 'Author', hint: 'Name', help: "Kept in the PDF's properties; it can stay empty.", noun: 'author', needs: 'an author' },
  release: { label: 'Release', noun: 'release', needs: 'a release' },
  cover_logo: { label: 'Cover logo', noun: 'cover logo', needs: 'a cover logo' }
}

/** Whether LeafWorks knows this field (a user style's own required key is shown by its name). */
export function isKnownField(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(FIELDS, key)
}

/** A field's words in this style. */
export function fieldDef(key: string, style: StyleManifest): FieldDef {
  const d: FieldDef = isKnownField(key) ? { ...FIELDS[key] } : { label: key, noun: key, needs: key }
  const { kind } = coverLayout(style)
  if (key === 'authority' && kind === 'tg') {
    Object.assign(d, { label: 'Authority and status', hint: 'Who owns the guide, and what it does not authorize', what: 'Printed under Authority and status on the cover.', noun: 'authority statement', needs: 'an authority statement' })
  }
  if (key === 'date' && kind === 'memo') d.what = 'Printed at the top right of the first page.'
  if (key === 'title' && kind === 'strip') d.what = "Runs in the footer of every page and is the PDF's title."
  if (key === 'date' && style.id === 'opord') d.what = "Dates the PDF; the order's own date line is in the text."
  if (key === 'unit' && kind === 'memo') d.help = 'Used in the footer when the footer is left empty.'
  return d
}

/** Where to fill a field in, as the end of a sentence ("type it under the cover title"). */
function whereTo(key: string, style: StyleManifest): string {
  const l = coverLayout(style)
  if (key === 'release') return 'pick Public or Unit in the Inspector, under Release'
  if (key === 'cover_logo') return 'choose a picture in the Inspector, under Cover logo'
  if (!l.page.includes(key)) return `type it in the Inspector, under ${fieldDef(key, style).label}`
  if (l.kind === 'strip') return 'type it in Document details at the top of the page'
  if (key === 'cover_subtitle') return 'type it under the cover title'
  if (key === 'subject') return 'type it after SUBJECT on the first page'
  if (key === 'date' && l.kind === 'memo') return 'type it at the top right of the first page'
  return l.kind === 'memo' ? 'type it on the first page' : 'type it on the cover'
}

/** An empty field the style needs: "The Guide style needs a subtitle: type it under the cover title." */
export function missingMessage(key: string, style: StyleManifest): string {
  const d = fieldDef(key, style)
  return `The ${style.name} style needs ${d.needs ?? `a ${d.noun}`}: ${whereTo(key, style)}.`
}

/** A field that still holds a question from the guided form. */
export function askMessage(key: string, style: StyleManifest, question: string): string {
  return `The ${fieldDef(key, style).noun} still asks "${question}": type your answer in its place.`
}

/** The fields with a value that the style doesn't show: they stay in the file and print again in a style that uses them. */
export function keptFields(doc: PressDoc, style: StyleManifest): string[] {
  const shown = new Set(shownFields(style))
  const out: string[] = []
  for (const e of doc.meta) {
    if (INTERNAL_KEYS.has(e.key) || shown.has(e.key) || !isKnownField(e.key) || !e.value.trim() || out.includes(e.key)) continue
    if (getMeta(doc, e.key)?.trim()) out.push(e.key)
  }
  return out
}

/** The memorandum's footer when its field is left empty: the unit name in capitals and TRAINING USE ONLY. */
export function memoFooterDefault(unit: string | undefined): string {
  return [(unit ?? '').replace(/\s+/g, ' ').trim().toUpperCase(), 'TRAINING USE ONLY'].filter(Boolean).join(' ')
}

// ---------------------------------------------------------------- questions from a guided form

/** `[<question>]`: bracketed text of three words or more that ends like a question or a sentence (kitChecks.ts). */
const BRACKETED = /\[([^[\]\n]+)\]/g

export function isQuestion(inner: string): boolean {
  const t = inner.trim()
  return /[?.]$/.test(t) && t.split(/\s+/).length >= 3
}

/** The question a value is made of, alone: such a field shows empty, with the question as its hint. Null otherwise. */
export function wholeQuestion(value: string): string | null {
  const m = /^\s*\[([^[\]\n]+)\]\s*$/.exec(value)
  return m && isQuestion(m[1]) ? m[1].trim() : null
}

export type QuestionPart = { text: string } | { ask: string }

/** A value cut into its text and its questions: each question is a blank to click and type over. */
export function splitQuestions(value: string): QuestionPart[] {
  const out: QuestionPart[] = []
  let last = 0
  for (const m of value.matchAll(BRACKETED)) {
    if (!isQuestion(m[1])) continue
    if (m.index! > last) out.push({ text: value.slice(last, m.index) })
    out.push({ ask: m[1].trim() })
    last = m.index! + m[0].length
  }
  if (last < value.length) out.push({ text: value.slice(last) })
  return out
}

/** The value back from its parts. */
export function joinQuestions(parts: QuestionPart[]): string {
  return parts.map((p) => ('ask' in p ? `[${p.ask}]` : p.text)).join('')
}
