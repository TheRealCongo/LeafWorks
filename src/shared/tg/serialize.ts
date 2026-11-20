// PressDoc to TG Markdown, following "Writing it back" in docs/spec/tg-markdown.md:
// 1. a block whose content and derived numbers are unchanged is written from `src`;
// 2. a block whose only changes are derived numbers or rewritten references is written from `src` with just those
//    spans replaced (a hand-wrapped paragraph keeps its wrapping);
// 3. anything else is written in canonical form;
// 4./5. spacing: the text between two blocks that both came from the file is kept as it was (`gapSrc`); new
//    neighbours get one blank line (none between two bullets). A kept gap with no blank line gets one when the
//    next block would otherwise run into this one;
// 6. front matter is written from source when unchanged, otherwise patched line by line in the original order.

import type { Block, Caption, MetaEntry, PressDoc } from './model'
import { serializeInline } from './inline'
import { contentKey, derivedKey, maskedKey } from './keys'
import { analyzeSrc, metaKeyOf, parsedDerived, runsTogether, splitLines } from './parse'
import { type RefField, blockRefs } from './refs'
import { pyStrip } from './pytext'

// ---------------------------------------------------------------- canonical form

function fmtNumber(n: number): string {
  return String(n)
}

function captionText(c: Caption, word: 'Table' | 'Figure'): string {
  const text = serializeInline(c.text)
  if (c.number === null) return text
  return text ? `${word} ${c.number}. ${text}` : `${word} ${c.number}.`
}

function row(cells: string[]): string {
  return `| ${cells.join(' | ')} |`
}

/** A block in canonical form, lines joined with `eol`. */
export function canonicalBlock(b: Block, eol: string): string {
  switch (b.type) {
    case 'front':
      return `# ${b.which}`
    case 'part': {
      const head = `# ${b.kind === 'chapter' ? 'Chapter' : 'Appendix'} ${b.num || (b.kind === 'chapter' ? '0' : 'A')} - ${b.title}`
      return b.header ? `${head}${eol}<!-- header: ${b.header} -->` : head
    }
    case 'band':
      return b.section ? `## Section ${b.numeral ?? 'I'} - ${serializeInline(b.title)}` : `## ${serializeInline(b.title)}`
    case 'subhead':
      return `### ${serializeInline(b.text)}`
    case 'para': {
      const text = serializeInline(b.text)
      return b.numbered ? `${b.label ?? '0-0'}. ${text}` : text
    }
    case 'note':
      return `> ${serializeInline(b.text)}`
    case 'bullet':
      return `${b.level === 2 ? '  ' : ''}- ${serializeInline(b.text)}`
    case 'table': {
      const lines: string[] = []
      if (b.widths) lines.push(`<!-- widths: ${b.widths.map(fmtNumber).join(' ')} -->`)
      if (b.rows.length) {
        const rows = b.rows.map((r) => r.map(serializeInline))
        lines.push(row(rows[0]), row(rows[0].map(() => '---')))
        for (const r of rows.slice(1)) lines.push(row(r))
      } else lines.push('| --- |')
      if (b.caption) lines.push(`Table: ${captionText(b.caption, 'Table')}`)
      return lines.join(eol)
    }
    case 'figure': {
      const w = b.width === 100 ? '' : `{width=${b.width}}`
      return `![${captionText(b.caption, 'Figure')}](${b.path})${w}`
    }
    case 'pagebreak':
      return '<!-- pagebreak -->'
    case 'comment':
      return `<!-- ${b.text} -->`
    case 'raw':
      return b.text.split(/\r?\n/).join(eol)
  }
}

// ---------------------------------------------------------------- patching

function derivedValues(b: Block): (string | null)[] {
  switch (b.type) {
    case 'para': return b.numbered ? [b.label] : []
    case 'part': return [b.num]
    case 'band': return b.section ? [b.numeral] : []
    case 'table': return b.caption ? [b.caption.number] : []
    case 'figure': return [b.caption.number]
    default: return []
  }
}

function fieldKey(f: RefField): string {
  return typeof f === 'string' ? f : `${f.row}:${f.col}`
}

/** `src` with the derived numbers (and, when `refs`, the reference labels) of `b` written in. */
function patch(b: Block, src: string, a: ReturnType<typeof analyzeSrc>, refs: boolean): string | null {
  if (!a || contentKey(a.block) !== b.srcKey) return null
  if (refs && maskedKey(a.block) !== maskedKey(b)) return null
  const spans: { start: number; end: number; text: string }[] = []
  const cur = derivedValues(b)
  const orig = derivedValues(a.block)
  if (cur.length !== orig.length || cur.length !== a.tracking.derived.length) return null
  for (let k = 0; k < cur.length; k++) {
    if (cur[k] === orig[k]) continue
    if (cur[k] === null || cur[k] === '') return null
    const sp = a.tracking.derived[k]
    let text = cur[k]!
    if (orig[k] === null) {
      if (b.type === 'table') text = `Table ${text}.${b.caption!.text.length ? ' ' : ''}`
      else if (b.type === 'figure') text = `Figure ${text}.${b.caption.text.length ? ' ' : ''}`
      else return null
    }
    spans.push({ start: sp.start, end: sp.end, text })
  }
  if (refs) {
    const o = blockRefs(a.block)
    const c = blockRefs(b)
    if (o.length !== c.length) return null
    for (let k = 0; k < o.length; k++) {
      if (o[k].kind !== c[k].kind || fieldKey(o[k].field) !== fieldKey(c[k].field)) return null
      if (o[k].label === c[k].label) continue
      const offs = a.tracking.fields.get(fieldKey(o[k].field))
      if (!offs) return null
      const start = offs[o[k].start]
      const end = offs[o[k].end - 1] + 1
      if (start < 0 || end - start !== o[k].label.length) return null
      spans.push({ start, end, text: c[k].label })
    }
  }
  spans.sort((x, y) => x.start - y.start)
  let out = ''
  let pos = 0
  for (const sp of spans) {
    if (sp.start < pos) return null
    out += src.slice(pos, sp.start) + sp.text
    pos = sp.end
  }
  return out + src.slice(pos)
}

/** How one block is written: from source, patched, or canonical. */
export function blockText(b: Block, eol: string): string {
  if (b.src !== undefined && b.srcKey !== undefined) {
    const same = contentKey(b) === b.srcKey
    const dk = derivedKey(b)
    if (same && parsedDerived.get(b) === dk) return b.src
    const a = analyzeSrc(b.src)
    if (same && a && derivedKey(a.block) === dk) return b.src
    const p = patch(b, b.src, a, !same)
    if (p !== null) return p
  }
  return canonicalBlock(b, eol)
}

// ---------------------------------------------------------------- spacing

function blankLinesIn(gap: string): number {
  let n = 0
  for (let k = 0; k < gap.length; k++) if (gap.charCodeAt(k) === 10) n++
  return Math.max(0, n - 1)
}

function gapText(a: Block, b: Block, aText: string, bText: string, eol: string): string {
  if (a.gapSrc !== undefined && b.src !== undefined) {
    if (blankLinesIn(a.gapSrc) === 0 && runsTogether(aText, bText)) return eol + eol
    return a.gapSrc
  }
  if (a.type === 'bullet' && b.type === 'bullet') return eol
  return eol + eol
}

// ---------------------------------------------------------------- front matter

function metaLine(e: MetaEntry): string {
  return e.value ? `${e.key}: ${e.value}` : `${e.key}:`
}

function patchMeta(src: string, meta: MetaEntry[], eol: string): string {
  const lines = splitLines(src)
  const queue = new Map<string, string[]>()
  for (const e of meta) {
    const q = queue.get(e.key)
    if (q) q.push(e.value)
    else queue.set(e.key, [e.value])
  }
  let out = ''
  lines.forEach((line, n) => {
    const brk = src.slice(line.end, line.next)
    const isEntry = n > 0 && n < lines.length - 1 && line.s && !line.s.startsWith('#')
    if (n === lines.length - 1) {
      for (const e of meta) {
        const q = queue.get(e.key)
        if (q && q.length) out += metaLine({ key: e.key, value: q.shift()! }) + eol
      }
      out += line.text + brk
      return
    }
    if (!isEntry) {
      out += line.text + brk
      return
    }
    const c = line.text.indexOf(':')
    const key = pyStrip(c < 0 ? line.text : line.text.slice(0, c))
    const value = pyStrip(c < 0 ? '' : line.text.slice(c + 1))
    const q = queue.get(key)
    if (!q || !q.length) return // removed
    const v = q.shift()!
    out += (v === value ? line.text : metaLine({ key, value: v })) + brk
  })
  return out
}

function frontMatter(doc: PressDoc): string | null {
  if (doc.metaSrc !== null) {
    if (doc.metaKey !== undefined && metaKeyOf(doc.meta) === doc.metaKey) return doc.metaSrc
    return patchMeta(doc.metaSrc, doc.meta, doc.eol)
  }
  if (!doc.meta.length) return null
  return ['---', ...doc.meta.map(metaLine), '---'].join(doc.eol)
}

// ---------------------------------------------------------------- the document

export function serializeTg(doc: PressDoc): string {
  const eol = doc.eol
  let out = doc.bom ? '\ufeff' : ''
  const fm = frontMatter(doc)
  if (fm !== null) out += fm
  const blocks = doc.blocks
  if (!blocks.length) {
    // With no blocks, `lead` holds everything after the front matter.
    if (doc.lead !== undefined && (fm === null || /^\r?\n/.test(doc.lead) || doc.lead === '')) return out + doc.lead
    return out + (fm !== null && doc.finalNewline ? eol : '')
  }
  if (fm !== null) out += doc.lead !== undefined && /^\r?\n/.test(doc.lead) ? doc.lead : eol + eol
  else if (doc.lead !== undefined) out += doc.lead
  const texts = blocks.map((b) => blockText(b, eol))
  for (let k = 0; k < blocks.length; k++) {
    out += texts[k]
    if (k + 1 < blocks.length) out += gapText(blocks[k], blocks[k + 1], texts[k], texts[k + 1], eol)
  }
  if (doc.tail !== undefined && doc.tail.endsWith('\n') === doc.finalNewline) out += doc.tail
  else out += doc.finalNewline ? eol : ''
  return out
}

/** Blocks as TG Markdown, for previews and suggestions: each from source when it can be, one blank line apart. */
export function blocksToMarkdown(blocks: Block[], eol = '\n'): string {
  let out = ''
  blocks.forEach((b, k) => {
    if (k) out += blocks[k - 1].type === 'bullet' && b.type === 'bullet' ? eol : eol + eol
    out += blockText(b, eol)
  })
  return out
}
