// References: text in a paragraph, note, bullet, table cell or caption that names a numbered target
// (docs/spec/tg-markdown.md, References).

import type { Block, Inline, PressDoc, Run } from './model'
import { normalizeInline, plainText } from './inline'
import { PY_WORD, PY_WS, lstripIndex } from './pytext'

export type RefKind = 'paragraph' | 'chapter' | 'appendix' | 'figure' | 'table'
/** Where in a block the reference sits: its text, its caption, or a table cell. */
export type RefField = 'text' | 'caption' | { row: number; col: number }

/** One referenced label. A list ("paragraphs 1-21 and 1-22") gives one Ref per label, sharing `phrase`. */
export interface Ref {
  /** The block that contains the reference. */
  id: string
  field: RefField
  kind: RefKind
  /** The label's span in the field's plain text. */
  start: number
  end: number
  /** The whole reference, keyword included ("paragraphs 1-21 and 1-22"). */
  phrase: { start: number; end: number }
  /** The label as written: "1-23", "10", "B", "I-1". */
  label: string
  /** The label in renumber-map form: "1-23", "Chapter 10", "Appendix B", "Table I-1", "Figure 2-1". */
  key: string
  /** The id of the block the label names, or null when no block has it. */
  target: string | null
}

export type BlockRef = Omit<Ref, 'id' | 'target'>

const S = `[${PY_WS}]`
const LBL = '(?:[PI]|\\d+|[A-Z])-\\d+'
const NOT_WORD_AFTER = `(?![${PY_WORD}])`
const KEYWORD = /\b(paragraphs?|Paragraphs?|Chapters?|Appendix|Figure|Table)\b/g
const LABEL_AT = new RegExp(`${S}+(${LBL})${NOT_WORD_AFTER}`, 'uy')
const LIST_SEP_AT = new RegExp(`(?:${S}*,${S}*|,?${S}+(?:and|or|through|to)${S}+)(${LBL})${NOT_WORD_AFTER}`, 'uy')
const CHAPTER_AT = new RegExp(`${S}+(\\d+)${NOT_WORD_AFTER}`, 'uy')
const CHAPTERS_AT = new RegExp(`${S}+(\\d+)${S}+(?:and|through|to)${S}+(\\d+)${NOT_WORD_AFTER}`, 'uy')
const APPENDIX_AT = new RegExp(`${S}+([A-Z])${NOT_WORD_AFTER}`, 'uy')
const SENTENCE_END = new RegExp(`\\.${S}`, 'g')
// check_guide.py: EXTERNAL = re.compile(r"\b(ATP|TC|FM|ADP|AR|GTA)\s?\d")
const EXTERNAL = new RegExp(`\\b(ATP|TC|FM|ADP|AR|GTA)[${PY_WS}]?\\p{Nd}`, 'u')

export function refKey(kind: RefKind, label: string): string {
  switch (kind) {
    case 'paragraph': return label
    case 'chapter': return `Chapter ${label}`
    case 'appendix': return `Appendix ${label}`
    case 'figure': return `Figure ${label}`
    case 'table': return `Table ${label}`
  }
}

/** The label part of a map key: "Chapter 4" -> "4", "Table 2-1" -> "2-1", "1-23" -> "1-23". */
export function keyLabel(key: string): string {
  const m = /^(?:Chapter|Appendix|Figure|Table|Section) (.+)$/.exec(key)
  return m ? m[1] : key
}

/** True when the sentence around [start, end) also cites an outside publication (check_guide.py's EXTERNAL). */
function isExternal(text: string, start: number, end: number): boolean {
  let from = 0
  let to = text.length
  SENTENCE_END.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = SENTENCE_END.exec(text)) !== null) {
    if (m.index + 2 <= start) from = m.index + 2
    else if (m.index >= end) { to = m.index + 1; break }
  }
  return EXTERNAL.test(text.slice(from, to))
}

function matchAt(re: RegExp, text: string, at: number): RegExpExecArray | null {
  re.lastIndex = at
  return re.exec(text)
}

/** Every reference in a plain-text string, in order. External citations are left out. */
export function refsInText(text: string, field: RefField): BlockRef[] {
  const out: BlockRef[] = []
  if (!/(?:aragraph|Chapter|Appendix|Figure|Table)/.test(text)) return out
  KEYWORD.lastIndex = 0
  let k: RegExpExecArray | null
  while ((k = KEYWORD.exec(text)) !== null) {
    const word = k[1]
    const at = k.index + word.length
    const found: { kind: RefKind; label: string; start: number }[] = []
    let phraseEnd = at
    if (/^[Pp]aragraph/.test(word)) {
      const m = matchAt(LABEL_AT, text, at)
      if (!m) continue
      found.push({ kind: 'paragraph', label: m[1], start: at + m[0].length - m[1].length })
      phraseEnd = at + m[0].length
      if (word.endsWith('s')) {
        let n: RegExpExecArray | null
        while ((n = matchAt(LIST_SEP_AT, text, phraseEnd)) !== null) {
          found.push({ kind: 'paragraph', label: n[1], start: phraseEnd + n[0].length - n[1].length })
          phraseEnd += n[0].length
        }
      }
    } else if (word === 'Chapters') {
      const m = matchAt(CHAPTERS_AT, text, at)
      if (!m) continue
      const second = at + m[0].length - m[2].length
      const first = at + lstripIndex(m[0])
      found.push({ kind: 'chapter', label: m[1], start: first }, { kind: 'chapter', label: m[2], start: second })
      phraseEnd = at + m[0].length
    } else if (word === 'Chapter') {
      const m = matchAt(CHAPTER_AT, text, at)
      if (!m) continue
      found.push({ kind: 'chapter', label: m[1], start: at + m[0].length - m[1].length })
      phraseEnd = at + m[0].length
    } else if (word === 'Appendix') {
      const m = matchAt(APPENDIX_AT, text, at)
      if (!m) continue
      found.push({ kind: 'appendix', label: m[1], start: at + m[0].length - m[1].length })
      phraseEnd = at + m[0].length
    } else {
      const m = matchAt(LABEL_AT, text, at)
      if (!m) continue
      found.push({ kind: word === 'Figure' ? 'figure' : 'table', label: m[1], start: at + m[0].length - m[1].length })
      phraseEnd = at + m[0].length
    }
    KEYWORD.lastIndex = phraseEnd
    if (isExternal(text, k.index, phraseEnd)) continue
    const phrase = { start: k.index, end: phraseEnd }
    for (const f of found) {
      out.push({ field, kind: f.kind, start: f.start, end: f.start + f.label.length, phrase, label: f.label, key: refKey(f.kind, f.label) })
    }
  }
  return out
}

/** The inline fields of a block that can hold references, in reference order. */
export function refFields(b: Block): { field: RefField; text: Inline }[] {
  switch (b.type) {
    case 'para':
    case 'note':
    case 'bullet':
      return [{ field: 'text', text: b.text }]
    case 'table': {
      const out: { field: RefField; text: Inline }[] = []
      b.rows.forEach((row, r) => row.forEach((cell, c) => out.push({ field: { row: r, col: c }, text: cell })))
      if (b.caption) out.push({ field: 'caption', text: b.caption.text })
      return out
    }
    case 'figure':
      return [{ field: 'caption', text: b.caption.text }]
    default:
      return []
  }
}

/** Every reference in one block, without targets. */
export function blockRefs(b: Block): BlockRef[] {
  const out: BlockRef[] = []
  for (const f of refFields(b)) {
    for (const r of refsInText(plainText(f.text), f.field)) out.push(r)
  }
  return out
}

/** Label -> block id for everything a reference can name, from the derived values as they are now. */
export function targetIndex(doc: PressDoc): Map<string, string> {
  const idx = new Map<string, string>()
  const put = (k: string, id: string): void => { if (!idx.has(k)) idx.set(k, id) }
  for (const b of doc.blocks) {
    if (b.type === 'para' && b.numbered && b.label) put(b.label, b.id)
    else if (b.type === 'part' && b.num) put(b.kind === 'chapter' ? `Chapter ${b.num}` : `Appendix ${b.num}`, b.id)
    else if (b.type === 'table' && b.caption?.number) put(`Table ${b.caption.number}`, b.id)
    else if (b.type === 'figure' && b.caption.number) put(`Figure ${b.caption.number}`, b.id)
  }
  return idx
}

/** Every reference in the document, with the block it names (null when nothing has that label). */
export function findRefs(doc: PressDoc): Ref[] {
  const idx = targetIndex(doc)
  const out: Ref[] = []
  for (const b of doc.blocks) {
    for (const r of blockRefs(b)) out.push({ ...r, id: b.id, target: idx.get(r.key) ?? null })
  }
  return out
}

/** Replace spans of an inline's plain text. Null when a span crosses a run boundary. */
export function replaceSpans(i: Inline, spans: { start: number; end: number; text: string }[]): Inline | null {
  if (!spans.length) return i
  const sorted = [...spans].sort((a, b) => a.start - b.start)
  const out: Run[] = []
  let pos = 0
  let s = 0
  for (const run of i) {
    const runEnd = pos + run.text.length
    let text = ''
    let cursor = pos
    while (s < sorted.length && sorted[s].start < runEnd) {
      const sp = sorted[s]
      if (sp.start < pos || sp.end > runEnd) return null
      text += run.text.slice(cursor - pos, sp.start - pos) + sp.text
      cursor = sp.end
      s++
    }
    text += run.text.slice(cursor - pos)
    out.push({ ...run, text })
    pos = runEnd
  }
  if (s < sorted.length) return null
  return normalizeInline(out)
}

function setField(b: Block, field: RefField, text: Inline): Block {
  if (field === 'text') return { ...b, text } as Block
  if (field === 'caption') {
    if (b.type === 'table' && b.caption) return { ...b, caption: { ...b.caption, text } }
    if (b.type === 'figure') return { ...b, caption: { ...b.caption, text } }
    return b
  }
  if (b.type !== 'table') return b
  const rows = b.rows.map((row, r) => (r === field.row ? row.map((c, k) => (k === field.col ? text : c)) : row))
  return { ...b, rows }
}

/**
 * Rewrite every reference through a renumber map ("1-23" -> "1-24", "Chapter 4" -> "Chapter 5"...). Only the
 * labels change; the rest of the sentence is untouched. A label that is not a key of the map but is one of its
 * values used to name nothing (or a block that is gone), and now would silently name another block: it is left
 * as written and listed in the block's `danglingRefs`, so preflight reports it as `broken-reference`.
 */
export function rewriteRefs(doc: PressDoc, map: Map<string, string>): { doc: PressDoc; changed: string[] } {
  const values = new Set<string>()
  for (const [k, v] of map) if (k !== v) values.add(v)
  const changed: string[] = []
  let blocks: Block[] | null = null
  doc.blocks.forEach((b0, bi) => {
    const fields = refFields(b0)
    if (!fields.length && !b0.danglingRefs) return
    let b = b0
    const dangling = new Set(b0.danglingRefs ?? [])
    const seen = new Set<string>()
    let touched = false
    for (const f of fields) {
      const refs = refsInText(plainText(f.text), f.field)
      const spans: { start: number; end: number; text: string }[] = []
      for (const r of refs) {
        seen.add(r.key)
        if (dangling.has(r.key)) continue
        const to = map.get(r.key)
        if (to !== undefined) {
          const label = keyLabel(to)
          if (label !== r.label) spans.push({ start: r.start, end: r.end, text: label })
        } else if (values.has(r.key)) {
          dangling.add(r.key)
          touched = true
        }
      }
      if (spans.length) {
        const text = replaceSpans(f.text, spans)
        if (text) {
          b = setField(b, f.field, text)
          touched = true
        }
      }
    }
    const kept = [...dangling].filter((k) => seen.has(k))
    if (kept.length !== (b0.danglingRefs?.length ?? 0)) touched = true
    if (!touched) return
    if (kept.length) b = { ...b, danglingRefs: kept }
    else if (b.danglingRefs) {
      const { danglingRefs: _drop, ...rest } = b
      b = rest as Block
    }
    if (!blocks) blocks = [...doc.blocks]
    blocks[bi] = b
    changed.push(b.id)
  })
  return { doc: blocks ? { ...doc, blocks } : doc, changed }
}
