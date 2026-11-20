// The text of a block as review sees it: what a person selects, and what quote anchors are made from.
//
// A block's plain text is its text fields joined with a line break (a table's cells in reading order, then the
// caption; a part's title, then its header). Labels and caption numbers are not in it: they are derived and move
// when blocks are inserted. A block with no text at all (a page break, an empty paragraph) is one U+FFFC, so every
// block can be named by a quote. The document's text is the blocks' texts joined with a line break.

import type { Block, Inline, PressDoc } from '../tg/model'
import { parseInline, plainText, serializeInline } from '../tg/inline'

// ---------------------------------------------------------------- fields

export interface BlockField {
  /** The field's plain text. */
  text: string
  /** The field's runs; null for a field that holds a plain string (a part's title, a comment, raw text). */
  runs: Inline | null
  /**
   * The block with this field replaced. A string is TG inline Markdown for an inline field and the literal text
   * for a plain-string field. Absent when the field can't be edited as text (the name of a front part).
   */
  write?: (b: Block, value: Inline | string) => Block
}

function inlineField(runs: Inline, set: (b: Block, i: Inline) => Block): BlockField {
  return { text: plainText(runs), runs, write: (b, v) => set(b, typeof v === 'string' ? parseInline(v) : v) }
}

function stringField(text: string, set: (b: Block, s: string) => Block): BlockField {
  return { text, runs: null, write: (b, v) => set(b, typeof v === 'string' ? v : plainText(v)) }
}

/** The text fields of a block, in reading order. */
export function blockFields(b: Block): BlockField[] {
  switch (b.type) {
    case 'para':
    case 'note':
    case 'bullet':
    case 'subhead':
      return [inlineField(b.text, (x, text) => ({ ...x, text }) as Block)]
    case 'band':
      return [inlineField(b.title, (x, title) => ({ ...x, title }) as Block)]
    case 'part': {
      const out = [stringField(b.title, (x, title) => ({ ...x, title }) as Block)]
      if (b.header) out.push(stringField(b.header, (x, header) => ({ ...x, header }) as Block))
      return out
    }
    case 'front':
      return [{ text: b.which, runs: null }]
    case 'table': {
      const out: BlockField[] = []
      b.rows.forEach((row, r) => row.forEach((cell, c) => out.push(inlineField(cell, (x, i) => {
        const t = x as typeof b
        return { ...t, rows: t.rows.map((rw, rr) => (rr === r ? rw.map((cc, k) => (k === c ? i : cc)) : rw)) } as Block
      }))))
      if (b.caption) {
        out.push(inlineField(b.caption.text, (x, text) => {
          const t = x as typeof b
          return { ...t, caption: { ...t.caption!, text } } as Block
        }))
      }
      return out
    }
    case 'figure':
      return [inlineField(b.caption.text, (x, text) => {
        const t = x as typeof b
        return { ...t, caption: { ...t.caption, text } } as Block
      })]
    case 'comment':
    case 'raw':
      return [stringField(b.text, (x, text) => ({ ...x, text }) as Block)]
    case 'pagebreak':
      return []
  }
}

/** What stands for a block that has no text. */
export const EMPTY_BLOCK = '\ufffc'

/** A block's plain text: its fields joined with a line break; EMPTY_BLOCK when it has none. */
export function blockPlainText(b: Block): string {
  const text = blockFields(b).map((f) => f.text).join('\n')
  return text === '' ? EMPTY_BLOCK : text
}

/** Where each field starts in the block's plain text. */
export function fieldStarts(fields: BlockField[]): number[] {
  const out: number[] = []
  let at = 0
  for (const f of fields) {
    out.push(at)
    at += f.text.length + 1
  }
  return out
}

// ---------------------------------------------------------------- inline editing

/** The runs covering the plain text [from, to). */
export function sliceInline(runs: Inline, from: number, to: number): Inline {
  const out: Inline = []
  let pos = 0
  for (const r of runs) {
    const end = pos + r.text.length
    const a = Math.max(from, pos)
    const b = Math.min(to, end)
    if (a < b) out.push({ ...r, text: r.text.slice(a - pos, b - pos) })
    pos = end
  }
  return out
}

/** A field's new value with the plain text [from, to) replaced by `markdown` (inline Markdown for an inline field). */
export function editField(field: BlockField, from: number, to: number, markdown: string): Inline | string {
  if (field.runs === null) return field.text.slice(0, from) + markdown + field.text.slice(to)
  return [...sliceInline(field.runs, 0, from), ...parseInline(markdown), ...sliceInline(field.runs, to, Infinity)]
}

/** A field's value as TG Markdown, to tell whether two fields differ. */
export function fieldMarkdown(f: BlockField): string {
  return f.runs === null ? f.text : serializeInline(f.runs)
}

/** The style (bold, italic, link) of each character of a field's text, so a change of marks alone can be found. */
export function fieldStyles(f: BlockField): string[] {
  if (f.runs === null) return new Array<string>(f.text.length).fill('')
  const out: string[] = []
  for (const r of f.runs) {
    const key = `${r.marks?.includes('bold') ? 'b' : ''}${r.marks?.includes('italic') ? 'i' : ''}|${r.href ?? ''}`
    for (let i = 0; i < r.text.length; i++) out.push(key)
  }
  return out
}

// ---------------------------------------------------------------- the document's text

export interface DocText {
  /** Every block's plain text, joined with a line break. */
  text: string
  /** The offset in `text` where each block's plain text starts. */
  starts: number[]
  texts: string[]
}

export function docText(doc: PressDoc): DocText {
  const texts = doc.blocks.map(blockPlainText)
  const starts: number[] = []
  let at = 0
  for (const t of texts) {
    starts.push(at)
    at += t.length + 1
  }
  return { text: texts.join('\n'), starts, texts }
}

/** The index of the block whose text starts last at or before `g`. */
function lastStart(d: DocText, g: number): number {
  let lo = 0
  let hi = d.starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (d.starts[mid] <= g) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** The block and offset where a quote starting at offset `g` of the document's text begins. */
export function startPos(d: DocText, g: number): { index: number; offset: number } {
  const i = lastStart(d, g)
  const off = g - d.starts[i]
  if (off >= d.texts[i].length && i + 1 < d.texts.length) return { index: i + 1, offset: 0 }
  return { index: i, offset: off }
}

/** The block and offset where a quote ending (exclusive) at offset `e` of the document's text ends. */
export function endPos(d: DocText, e: number): { index: number; offset: number } {
  const c = Math.max(0, e - 1)
  const i = lastStart(d, c)
  const off = c - d.starts[i]
  return { index: i, offset: off >= d.texts[i].length ? d.texts[i].length : off + 1 }
}
