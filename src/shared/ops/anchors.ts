// Anchors: how agents, the command line and the interface name a place in a document (docs/spec/files.md).

import type { Block, PressDoc } from '../tg/model'
import { plainText, serializeInline } from '../tg/inline'
import { blockLabels } from '../tg/numbering'

// ---------------------------------------------------------------- spec

export type Anchor =
  | { id: string }
  | { label: string }                        // "3-12", "Table 2-1", "Figure 3-2", "Chapter 4", "Appendix B", "Preface", "Section 2-III"
  | { heading: string }                      // exact band, subhead or part title, case-insensitive
  | { quote: string; occurrence?: number }   // exact text; occurrence is 1-based and required if the quote appears more than once
  | 'start' | 'end'

export type Resolved = { index: number; id: string } | { error: string }

// ---------------------------------------------------------------- helpers

/** Edit distance, for naming the closest matches. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = new Array<number>(b.length + 1)
  let cur = new Array<number>(b.length + 1)
  for (let j = 0; j <= b.length; j++) prev[j] = j
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    ;[prev, cur] = [cur, prev]
  }
  return prev[b.length]
}

function closest(target: string, candidates: string[], n = 5): string[] {
  const t = target.toLowerCase()
  return [...new Set(candidates)]
    .map((c) => ({ c, d: editDistance(t, c.toLowerCase()) }))
    .sort((x, y) => x.d - y.d)
    .slice(0, n)
    .map((x) => x.c)
}

function list(items: string[]): string {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

const cap = (s: string): string => s[0].toUpperCase() + s.slice(1)

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase()

function ok(doc: PressDoc, index: number): Resolved {
  return { index, id: doc.blocks[index].id }
}

/** The text a heading anchor can name: bands (with and without "Section II - "), subheads, parts, front parts. */
export function headingTexts(b: Block): string[] {
  switch (b.type) {
    case 'front': return [b.which]
    case 'part': return [b.title, `${b.kind === 'chapter' ? 'Chapter' : 'Appendix'} ${b.num} - ${b.title}`]
    case 'band': {
      const title = plainText(b.title)
      return b.section ? [`Section ${b.numeral ?? ''} - ${title}`, title] : [title]
    }
    case 'subhead': return [plainText(b.text)]
    default: return []
  }
}

/** The texts a quote anchor searches in a block (a quote never spans two of them). */
export function quoteTexts(b: Block, markdown = false): string[] {
  const t = markdown ? serializeInline : plainText
  switch (b.type) {
    case 'para': return [b.numbered && b.label ? `${b.label}. ${t(b.text)}` : t(b.text)]
    case 'note':
    case 'bullet':
    case 'subhead': return [t(b.text)]
    case 'band': return [t(b.title)]
    case 'part': return [b.title, b.header]
    case 'front': return [b.which]
    case 'table': {
      const out = b.rows.flatMap((r) => r.map(t))
      if (b.caption) out.push(b.caption.number ? `Table ${b.caption.number}. ${t(b.caption.text)}` : t(b.caption.text))
      return out
    }
    case 'figure': return [b.caption.number ? `Figure ${b.caption.number}. ${t(b.caption.text)}` : t(b.caption.text)]
    case 'comment':
    case 'raw': return [b.text]
    case 'pagebreak': return []
  }
}

function countIn(hay: string, needle: string): number {
  let n = 0
  let at = hay.indexOf(needle)
  while (at >= 0) {
    n++
    at = hay.indexOf(needle, at + needle.length)
  }
  return n
}

// ---------------------------------------------------------------- labels

const SERIES_PART = (s: string): string => (s === 'P' ? 'the Preface' : s === 'I' ? 'the Introduction' : /^\d+$/.test(s) ? `Chapter ${s}` : `Appendix ${s}`)

function partHas(doc: PressDoc, series: string): boolean {
  return doc.blocks.some((b) =>
    (b.type === 'front' && (b.which === 'Preface' ? 'P' : 'I') === series) || (b.type === 'part' && b.num === series))
}

/** Labels in a series, in document order ("Table 2-1", "Table 2-2"... or "2-1", "2-2"...). */
function inSeries(labels: string[], prefix: string, series: string): string[] {
  return labels.filter((l) => l.startsWith(`${prefix}${series}-`))
}

function rangeText(name: string, labels: string[], what: string): string {
  if (!labels.length) return `${name} has no ${what}.`
  return labels.length === 1 ? `${name} has only ${labels[0]}.` : `${name} has ${labels[0]} to ${labels[labels.length - 1]}.`
}

function resolveLabel(doc: PressDoc, raw: string): Resolved {
  const labels = blockLabels(doc)
  const byLabel = new Map<string, number[]>()
  doc.blocks.forEach((b, i) => {
    const l = labels.get(b.id)
    if (!l) return
    const k = l.toLowerCase()
    const at = byLabel.get(k)
    if (at) at.push(i)
    else byLabel.set(k, [i])
  })
  let label = raw.trim().replace(/\s+/g, ' ')
  const para = /^paragraph (.+)$/i.exec(label)
  if (para) label = para[1]
  const kw = /^(chapter|appendix|table|figure|section|preface|introduction)\b ?(.*)$/i.exec(label)
  if (kw) label = kw[1][0].toUpperCase() + kw[1].slice(1).toLowerCase() + (kw[2] ? ` ${kw[2].toUpperCase()}` : '')
  const hits = byLabel.get(label.toLowerCase())
  if (hits && hits.length === 1) return ok(doc, hits[0])
  if (hits && hits.length > 1) {
    return { error: `Label ${label} is on ${hits.length} blocks; renumber the document, or use an id (${hits.slice(0, 5).map((i) => doc.blocks[i].id).join(', ')}).` }
  }
  const all = [...labels.values()]
  const paras = doc.blocks.filter((b) => b.type === 'para' && b.numbered && b.label).map((b) => labels.get(b.id)!)
  let m: RegExpExecArray | null
  if ((m = /^((?:[PI]|\d+|[A-Z]))-(\d+)$/.exec(label))) {
    const s = m[1]
    if (!partHas(doc, s)) {
      const near = closest(label, paras)
      return { error: `No paragraph ${label}. There is no ${SERIES_PART(s)}.${near.length ? ` Closest: ${list(near)}.` : ''}` }
    }
    return { error: `No paragraph ${label}. ${rangeText(cap(SERIES_PART(s)), inSeries(paras, '', s), 'numbered paragraphs')}` }
  }
  if ((m = /^(Table|Figure) ((?:[PI]|\d+|[A-Z]))-(\d+)$/.exec(label))) {
    const [, word, s] = m
    const own = inSeries(all, `${word} `, s)
    if (!partHas(doc, s)) {
      const near = closest(label, all.filter((l) => l.startsWith(word)))
      return { error: `No ${label}. There is no ${SERIES_PART(s)}.${near.length ? ` Closest: ${list(near)}.` : ''}` }
    }
    return { error: `No ${label}. ${rangeText(cap(SERIES_PART(s)), own, word === 'Table' ? 'tables' : 'figures')}` }
  }
  if ((m = /^(Chapter|Appendix) (\S+)$/.exec(label))) {
    const kind = m[1]
    const nums = doc.blocks.filter((b) => b.type === 'part' && (b.kind === 'chapter') === (kind === 'Chapter')).map((b) => (b as { num: string }).num)
    if (!nums.length) return { error: `No ${label}. This document has no ${kind === 'Chapter' ? 'chapters' : 'appendixes'}.` }
    const what = kind === 'Chapter' ? 'chapters' : 'appendixes'
    return { error: `No ${label}. The ${what} are ${nums.length === 1 ? nums[0] : `${nums[0]} to ${nums[nums.length - 1]}`}.` }
  }
  if ((m = /^Section (?:((?:[PI]|\d+|[A-Z]))-)?([IVXLCDM]+)$/.exec(label))) {
    const s = m[1]
    const own = all.filter((l) => l.startsWith(s ? `Section ${s}-` : 'Section ') && (s || !l.includes('-')))
    if (s && !partHas(doc, s)) return { error: `No ${label}. There is no ${SERIES_PART(s)}.` }
    return { error: `No ${label}. ${rangeText(s ? cap(SERIES_PART(s)) : 'The document', own, 'sections')}` }
  }
  if (/^(Preface|Introduction)$/.test(label)) return { error: `This document has no ${label}.` }
  const near = closest(label, all)
  return {
    error: `"${raw}" is not a label in this document. Labels look like 3-12, Table 2-1, Figure 3-2, Chapter 4, Appendix B, Section 2-III or Preface.${near.length ? ` Closest: ${list(near)}.` : ''}`
  }
}

// ---------------------------------------------------------------- headings and quotes

function resolveHeading(doc: PressDoc, heading: string): Resolved {
  const want = norm(heading)
  const hits: number[] = []
  const names: string[] = []
  doc.blocks.forEach((b, i) => {
    const texts = headingTexts(b)
    names.push(...texts)
    if (texts.some((t) => norm(t) === want)) hits.push(i)
  })
  if (hits.length === 1) return ok(doc, hits[0])
  const labels = blockLabels(doc)
  if (hits.length > 1) {
    const where = hits.slice(0, 5).map((i) => labels.get(doc.blocks[i].id) ?? doc.blocks[i].id)
    return { error: `Heading "${heading}" matches ${hits.length} blocks (${where.join(', ')}); use a label or an id.` }
  }
  const near = closest(heading, names)
  return { error: `No heading "${heading}".${near.length ? ` Closest: ${near.map((n) => `"${n}"`).join(', ')}.` : ''}` }
}

function where(doc: PressDoc, i: number, labels: Map<string, string>): string {
  for (let k = i; k >= 0; k--) {
    const l = labels.get(doc.blocks[k].id)
    if (l) return k === i ? l : `after ${l}`
  }
  return 'at the start'
}

function resolveQuote(doc: PressDoc, quote: string, occurrence: number | undefined): Resolved {
  if (!quote) return { error: 'The quote is empty; give some exact text from the document.' }
  for (const markdown of [false, true]) {
    const hits: number[] = []
    doc.blocks.forEach((b, i) => {
      for (const t of quoteTexts(b, markdown)) for (let n = countIn(t, quote); n > 0; n--) hits.push(i)
    })
    if (!hits.length) continue
    if (occurrence === undefined) {
      if (hits.length === 1) return ok(doc, hits[0])
      return { error: `Quote "${quote}" appears ${hits.length} times; add "occurrence" (1-${hits.length}) or use a label.` }
    }
    if (!Number.isInteger(occurrence) || occurrence < 1 || occurrence > hits.length) {
      return { error: `Quote "${quote}" appears ${hits.length === 1 ? 'once' : `${hits.length} times`}; "occurrence" must be 1${hits.length > 1 ? `-${hits.length}` : ''}, not ${occurrence}.` }
    }
    return ok(doc, hits[occurrence - 1])
  }
  // Not found: name blocks with the same text in other case or spacing, else those sharing the most words.
  const labels = blockLabels(doc)
  const want = norm(quote)
  const loose: string[] = []
  doc.blocks.forEach((b, i) => {
    for (const t of quoteTexts(b)) {
      const at = norm(t).indexOf(want)
      if (at >= 0) loose.push(`${where(doc, i, labels)}: "${t.replace(/\s+/g, ' ').trim().slice(at, at + want.length)}"`)
    }
  })
  if (loose.length) return { error: `Quote "${quote}" not found exactly. Closest (case or spacing differs): ${loose.slice(0, 5).join('; ')}.` }
  // Rarer words weigh more, so "autosave" outranks "never".
  const wordsOf = (s: string): Set<string> => new Set(norm(s).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2))
  const words = wordsOf(quote)
  const texts: { i: number; text: string; words: Set<string> }[] = []
  doc.blocks.forEach((b, i) => {
    const own = b.type === 'para' ? [plainText(b.text)] : quoteTexts(b)
    for (const t of own) texts.push({ i, text: t, words: wordsOf(t) })
  })
  const df = new Map<string, number>()
  for (const w of words) df.set(w, texts.filter((t) => t.words.has(w)).length)
  const scored = texts
    .map((t) => ({ ...t, score: [...words].reduce((s, w) => s + (t.words.has(w) ? 1 / df.get(w)! : 0), 0) }))
    .filter((t) => t.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
  const near = scored.slice(0, 5).map((s) => `${where(doc, s.i, labels)}: "${s.text.length > 60 ? `${s.text.slice(0, 57)}...` : s.text}"`)
  return { error: `Quote "${quote}" not found.${near.length ? ` Closest: ${near.join('; ')}.` : ''}` }
}

// ---------------------------------------------------------------- resolve

/** The block an anchor names, or an error that says what went wrong and names the closest matches. */
export function resolve(doc: PressDoc, a: Anchor): { index: number; id: string } | { error: string } {
  if (a === 'start' || a === 'end') {
    if (!doc.blocks.length) return { error: 'The document has no blocks yet.' }
    return ok(doc, a === 'start' ? 0 : doc.blocks.length - 1)
  }
  if (typeof a !== 'object' || a === null) return { error: 'An anchor is {id}, {label}, {heading}, {quote}, "start" or "end".' }
  if ('id' in a && typeof a.id === 'string') {
    const i = doc.blocks.findIndex((b) => b.id === a.id)
    if (i >= 0) return ok(doc, i)
    const near = closest(a.id, doc.blocks.map((b) => b.id))
    return { error: `No block with id "${a.id}".${near.length ? ` Closest: ${list(near)}.` : ''}` }
  }
  if ('label' in a && typeof a.label === 'string') return resolveLabel(doc, a.label)
  if ('heading' in a && typeof a.heading === 'string') return resolveHeading(doc, a.heading)
  if ('quote' in a && typeof a.quote === 'string') return resolveQuote(doc, a.quote, a.occurrence)
  return { error: 'An anchor is {id}, {label}, {heading}, {quote}, "start" or "end".' }
}
