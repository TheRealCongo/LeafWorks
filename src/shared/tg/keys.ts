// Keys that tell the serializer what changed in a block since it was parsed.
//
// contentKey: every field except id, src, srcKey, gapAfter, gapSrc, danglingRefs and the derived numbers
//   (part.num, band.numeral, para.label, caption.number). Inline text is keyed by its TG markup, so two run
//   lists that write the same text are the same content.
// derivedKey: only the derived numbers.
// maskedKey: contentKey with every reference label replaced by a placeholder, so a block whose only change is
//   rewritten references can be told apart from a real edit.

import type { Block, Inline } from './model'
import { serializeInline } from './inline'
import { type RefField, refsInText, replaceSpans } from './refs'
import { plainText } from './inline'

type InlineKey = (field: RefField | null, i: Inline) => string

const plain: InlineKey = (_f, i) => serializeInline(i)

function keyWith(b: Block, md: InlineKey): string {
  switch (b.type) {
    case 'front': return JSON.stringify(['front', b.which])
    case 'part': return JSON.stringify(['part', b.kind, b.title, b.header])
    case 'band': return JSON.stringify(['band', b.section, md(null, b.title)])
    case 'subhead': return JSON.stringify(['subhead', md(null, b.text)])
    case 'para': return JSON.stringify(['para', b.numbered, md('text', b.text)])
    case 'note': return JSON.stringify(['note', md('text', b.text)])
    case 'bullet': return JSON.stringify(['bullet', b.level, md('text', b.text)])
    case 'table':
      return JSON.stringify([
        'table',
        b.widths,
        b.rows.map((row, r) => row.map((c, k) => md({ row: r, col: k }, c))),
        b.caption ? md('caption', b.caption.text) : null
      ])
    case 'figure': return JSON.stringify(['figure', b.path, b.width, md('caption', b.caption.text)])
    case 'pagebreak': return '["pagebreak"]'
    case 'comment': return JSON.stringify(['comment', b.text])
    case 'raw': return JSON.stringify(['raw', b.text])
  }
}

/** A stable string of the block's content, without its id, source, spacing or derived numbers. */
export function contentKey(b: Block): string {
  return keyWith(b, plain)
}

const NULL_NUMBER = '\u0000'

/** The block's derived numbers as one string. */
export function derivedKey(b: Block): string {
  switch (b.type) {
    case 'para': return b.numbered ? (b.label ?? NULL_NUMBER) : ''
    case 'part': return b.num
    case 'band': return b.section ? (b.numeral ?? NULL_NUMBER) : ''
    case 'table': return b.caption ? (b.caption.number ?? NULL_NUMBER) : ''
    case 'figure': return b.caption.number ?? NULL_NUMBER
    default: return ''
  }
}

const masked: InlineKey = (field, i) => {
  if (field === null) return serializeInline(i)
  const refs = refsInText(plainText(i), field)
  if (!refs.length) return serializeInline(i)
  const m = replaceSpans(i, refs.map((r) => ({ start: r.start, end: r.end, text: '\u0000' })))
  return serializeInline(m ?? i)
}

/** contentKey with every reference label masked. */
export function maskedKey(b: Block): string {
  return keyWith(b, masked)
}
