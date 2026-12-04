/**
 * Word documents as Markdown, for AI agents (src/renderer/word/agentTools.ts): read_document shows the body this way,
 * and insert_markdown and replace_blocks take it back as Word paragraphs and tables.
 *
 * The Markdown is a small, fixed subset that maps to what a Word document holds:
 *   # to ######        a heading (the document's Heading 1 to 6 style; a level it lacks becomes the nearest it has)
 *   - item / 1. item   a bulleted or numbered list item; two spaces in front per level
 *   > text             a Quote paragraph (when the document has that style)
 *   | a | b |          a table, the first row its header (a |---| line under it is optional)
 *   <!-- style: Name --> on the line before a paragraph: that paragraph style (any style the document has)
 *   <!-- page break -->  a page break
 *   **bold** *italic* ~~strike~~ <u>underline</u> <sup>x</sup> <sub>x</sub> [text](https://...) <br>
 *   {++inserted++} {--deleted--}  tracked changes (CriticMarkup), as read; written, they become tracked changes
 * What Markdown can't say (fonts, colours, footnotes, fields, content kept as read) is shown as an HTML comment and kept
 * by replace_text, which edits the words in place; replacing a whole block writes only what the Markdown says.
 */
import type { JSONContent } from '@tiptap/core'
import type { Mark, Node as PmNode } from '@tiptap/pm/model'
import { listKind, type WordNumbering, type WordStyles } from './docx'

export interface MdContext {
  styles: WordStyles
  numbering: WordNumbering
}

// ---------------------------------------------------------------- reading

const HEADING_ID = /^Heading([1-9])$/i
const HEADING_NAME = /^heading ([1-9])$/i

/** The heading level of a paragraph style (1-9), or null. */
export function headingLevel(style: string | null | undefined, styles: WordStyles): number | null {
  if (!style) return null
  const m = HEADING_ID.exec(style) ?? HEADING_NAME.exec(styles.byId.get(style)?.name ?? '')
  return m ? Number(m[1]) : null
}

const isQuoteStyle = (style: string | null, styles: WordStyles): boolean => !!style && /^(Quote|Intense Quote)$/i.test(styles.byId.get(style)?.name ?? style)

/** Characters this Markdown gives a meaning to, written with a backslash when they are plain text. */
const escapeText = (s: string): string => s.replace(/[\\*[\]<{~]/g, (c) => `\\${c}`)

function markOpen(m: Mark): string {
  switch (m.type.name) {
    case 'bold':
      return '**'
    case 'italic':
      return '*'
    case 'strike':
      return '~~'
    case 'underline':
      return '<u>'
    case 'superscript':
      return '<sup>'
    case 'subscript':
      return '<sub>'
    case 'link':
      return '['
    case 'wIns':
      return '{++'
    case 'wDel':
      return '{--'
    default:
      return ''
  }
}

function markClose(m: Mark): string {
  switch (m.type.name) {
    case 'bold':
      return '**'
    case 'italic':
      return '*'
    case 'strike':
      return '~~'
    case 'underline':
      return '</u>'
    case 'superscript':
      return '</sup>'
    case 'subscript':
      return '</sub>'
    case 'link':
      return `](${String(m.attrs.href ?? '')})`
    case 'wIns':
      return '++}'
    case 'wDel':
      return '--}'
    default:
      return ''
  }
}

/** The order marks nest in: a link outside the emphasis, a tracked change outside everything. */
const RANK: Record<string, number> = { wIns: 0, wDel: 0, link: 1, bold: 2, italic: 3, strike: 4, underline: 5, superscript: 6, subscript: 6 }
const shown = (marks: readonly Mark[]): Mark[] => marks.filter((m) => m.type.name in RANK).sort((a, b) => RANK[a.type.name] - RANK[b.type.name])

/** A paragraph's (or cell's) inline content as Markdown. */
export function inlineMarkdown(block: PmNode): string {
  let out = ''
  let open: Mark[] = []
  const closeTo = (keep: number): void => {
    while (open.length > keep) out += markClose(open.pop()!)
  }
  block.forEach((n) => {
    const want = shown(n.marks)
    let same = 0
    while (same < open.length && same < want.length && open[same].eq(want[same])) same++
    closeTo(same)
    for (const m of want.slice(same)) {
      out += markOpen(m)
      open.push(m)
    }
    if (n.isText) out += escapeText(n.text ?? '')
    else if (n.type.name === 'hardBreak') out += '<br>'
    else if (n.type.name === 'wTab') out += '\t'
    else if (n.type.name === 'wPageBreak') out += '<!-- page break -->'
    else if (n.type.name === 'wImage') out += `<!-- picture: ${String(n.attrs.alt || 'picture').replace(/--/g, '-')} -->`
    else if (n.type.name === 'wRawInline') {
      const kind = String(n.attrs.kind)
      if (kind === 'footnote' || kind === 'endnote') out += `<!-- ${kind} -->`
      else if (kind !== 'hidden' && kind !== 'comment' && kind !== 'fieldcode') out += n.attrs.text ? escapeText(String(n.attrs.text)) : `<!-- ${kind} -->`
    }
  })
  closeTo(0)
  return out
}

function tableMarkdown(table: PmNode): string {
  const rows: string[][] = []
  table.forEach((row) => {
    const cells: string[] = []
    row.forEach((cell) => {
      const parts: string[] = []
      cell.forEach((b) => parts.push(b.type.name === 'wParagraph' ? inlineMarkdown(b) : b.textContent))
      cells.push(parts.join('<br>').replace(/\|/g, '\\|'))
      for (let i = 1; i < Number(cell.attrs.span ?? 1); i++) cells.push('')
    })
    rows.push(cells)
  })
  const width = Math.max(1, ...rows.map((r) => r.length))
  const line = (r: string[]): string => `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`
  return [line(rows[0] ?? []), `|${' --- |'.repeat(width)}`, ...rows.slice(1).map(line)].join('\n')
}

/** One top-level block as Markdown. */
export function blockMarkdown(b: PmNode, ctx: MdContext): string {
  if (b.type.name === 'wTable') return tableMarkdown(b)
  if (b.type.name === 'wControl') {
    const inner: string[] = []
    b.forEach((c) => inner.push(blockMarkdown(c, ctx)))
    return ['<!-- content control -->', ...inner].join('\n\n')
  }
  if (b.type.name === 'wRawBlock') return `<!-- kept as it is: ${String(b.attrs.kind)}${b.attrs.text ? `: ${String(b.attrs.text).slice(0, 80).replace(/--/g, '-')}` : ''} -->`
  if (b.type.name !== 'wParagraph') return `<!-- ${b.type.name} -->`
  const style = (b.attrs.style as string | null) ?? null
  const text = inlineMarkdown(b)
  const level = headingLevel(style, ctx.styles)
  if (level) return `${'#'.repeat(Math.min(6, level))} ${text}`
  const numId = b.attrs.numId as string | null
  const kind = numId ? listKind(ctx.numbering.nums.get(numId)) : null
  if (kind) return `${'  '.repeat(Number(b.attrs.ilvl ?? 0))}${kind === 'bullet' ? '-' : '1.'} ${text}`
  if (isQuoteStyle(style, ctx.styles)) return `> ${text}`
  const plainStyle = !style || style === ctx.styles.defaultPara || /^(Normal|ListParagraph)$/i.test(style)
  return plainStyle ? text : `<!-- style: ${ctx.styles.byId.get(style)?.name ?? style} -->\n${text}`
}

/** Block ids are positions: w1 is the first block. They hold until the document changes. */
export const blockId = (index: number): string => `w${index + 1}`
export const blockIndex = (id: string): number | null => {
  const m = /^w(\d+)$/.exec(id)
  return m ? Number(m[1]) - 1 : null
}

/** The document, or blocks `from` to `to` (indexes, inclusive), as Markdown; with ids, each block after `<!-- id: w3 -->`. */
export function docMarkdown(doc: PmNode, ctx: MdContext, opts: { from?: number; to?: number; withIds?: boolean } = {}): string {
  const out: string[] = []
  const from = opts.from ?? 0
  const to = opts.to ?? doc.childCount - 1
  for (let i = from; i <= to && i < doc.childCount; i++) {
    const md = blockMarkdown(doc.child(i), ctx)
    out.push(opts.withIds ? `<!-- id: ${blockId(i)} -->\n${md}` : md)
  }
  return out.join('\n\n')
}

// ---------------------------------------------------------------- writing

export class MarkdownError extends Error {}

type MarkSpec = { type: string; attrs?: Record<string, unknown> }

/** Inline Markdown as text nodes with marks. `change` puts a tracked change on all of it (Suggest mode). */
export function parseInline(src: string, extra: MarkSpec[] = []): JSONContent[] {
  const out: JSONContent[] = []
  const active: MarkSpec[] = [...extra]
  let buf = ''
  const flush = (): void => {
    if (!buf) return
    out.push({ type: 'text', text: buf, ...(active.length ? { marks: active.map((m) => ({ ...m })) } : {}) })
    buf = ''
  }
  const toggle = (type: string, attrs?: Record<string, unknown>): void => {
    flush()
    const at = active.findIndex((m) => m.type === type)
    if (at >= 0) active.splice(at, 1)
    else active.push({ type, ...(attrs ? { attrs } : {}) })
  }
  const TAGS: Record<string, [string, boolean]> = { '<u>': ['underline', true], '</u>': ['underline', false], '<sup>': ['superscript', true], '</sup>': ['superscript', false], '<sub>': ['subscript', true], '</sub>': ['subscript', false] }
  let i = 0
  while (i < src.length) {
    const rest = src.slice(i)
    if (rest[0] === '\\' && i + 1 < src.length) {
      buf += src[i + 1]
      i += 2
      continue
    }
    if (rest.startsWith('<!-- page break -->')) {
      flush()
      out.push({ type: 'wPageBreak' })
      i += 19
      continue
    }
    if (/^<br\s*\/?>/i.test(rest)) {
      flush()
      out.push({ type: 'hardBreak' })
      i += /^<br\s*\/?>/i.exec(rest)![0].length
      continue
    }
    const tag = Object.keys(TAGS).find((t) => rest.toLowerCase().startsWith(t))
    if (tag) {
      const [type, on] = TAGS[tag]
      const has = active.some((m) => m.type === type)
      if (on !== has) toggle(type)
      i += tag.length
      continue
    }
    if (rest.startsWith('<!--')) {
      // What read_document shows of content Markdown can't make (a picture, a footnote): it can't be written back.
      const end = rest.indexOf('-->')
      throw new MarkdownError(`"${rest.slice(0, end > 0 ? end + 3 : 40)}" can't be written: it marks something only the file holds. Leave that block out of the range, or use replace_text, which keeps it.`)
    }
    if (rest.startsWith('**')) {
      toggle('bold')
      i += 2
      continue
    }
    if (rest.startsWith('~~')) {
      toggle('strike')
      i += 2
      continue
    }
    if (rest.startsWith('{++') || rest.startsWith('{--')) {
      flush()
      const type = rest[1] === '+' ? 'wIns' : 'wDel'
      const end = rest.indexOf(rest[1] === '+' ? '++}' : '--}')
      if (end < 0) throw new MarkdownError(`"${rest.slice(0, 30)}" opens a tracked change that isn't closed.`)
      const inner = parseInline(rest.slice(3, end), [...active, { type }])
      out.push(...inner)
      i += end + 3
      continue
    }
    if (rest[0] === '*' || (rest[0] === '_' && !/\w/.test(src[i - 1] ?? ''))) {
      toggle('italic')
      i += 1
      continue
    }
    if (rest[0] === '_' && active.some((m) => m.type === 'italic') && !/\w/.test(src[i + 1] ?? '')) {
      toggle('italic')
      i += 1
      continue
    }
    const link = /^\[((?:\\.|[^\]\\])*)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/.exec(rest)
    if (link) {
      flush()
      out.push(...parseInline(link[1], [...active, { type: 'link', attrs: { href: link[2] } }]))
      i += link[0].length
      continue
    }
    if (rest.startsWith('![')) throw new MarkdownError('Pictures go in with insert_figure, not in Markdown.')
    buf += rest[0] === '\t' ? '\t' : rest[0]
    i += 1
  }
  flush()
  // A tab character is Word's tab, not text.
  return out.flatMap((n) => {
    if (n.type !== 'text' || !n.text!.includes('\t')) return [n]
    return n.text!.split('\t').flatMap((part, k) => [...(k ? [{ type: 'wTab', ...(n.marks ? { marks: n.marks } : {}) }] : []), ...(part ? [{ ...n, text: part }] : [])])
  })
}

export interface ParseOptions {
  /** The paragraph style for a heading level the document has, or null. */
  headingStyle: (level: number) => string | null
  /** A style id by its name or id, or null. */
  styleNamed: (name: string) => string | null
  /** The list definition for bulleted or numbered items (added to the document on first use). */
  listId: (kind: 'bullet' | 'number') => string
  /** Marks every text gets: a tracked insertion in Suggest mode. */
  extra?: MarkSpec[]
}

const paragraph = (content: JSONContent[], attrs: Record<string, unknown> = {}): JSONContent => ({ type: 'wParagraph', attrs: { style: null, numId: null, ilvl: 0, ...attrs }, ...(content.length ? { content } : {}) })

/** Markdown as Word blocks (paragraphs and tables), ready to insert. */
export function parseMarkdown(md: string, o: ParseOptions): JSONContent[] {
  const lines = md.replace(/\r\n?/g, '\n').split('\n')
  const blocks: JSONContent[] = []
  let para: string[] = []
  let style: string | null = null
  const inline = (s: string): JSONContent[] => parseInline(s, o.extra)
  const endPara = (): void => {
    if (!para.length) return
    blocks.push(paragraph(inline(para.join(' ').trim()), style ? { style } : {}))
    para = []
    style = null
  }
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]
    const trimmed = line.trim()
    if (!trimmed) {
      endPara()
      continue
    }
    const styleNote = /^<!--\s*style:\s*(.+?)\s*-->$/.exec(trimmed)
    if (styleNote) {
      endPara()
      style = o.styleNamed(styleNote[1])
      if (!style) throw new MarkdownError(`The document has no paragraph style called "${styleNote[1]}".`)
      continue
    }
    if (trimmed === '<!-- page break -->') {
      endPara()
      blocks.push(paragraph([{ type: 'wPageBreak' }]))
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed)
    if (heading) {
      endPara()
      const s = o.headingStyle(heading[1].length)
      blocks.push(s ? paragraph(inline(heading[2]), { style: s }) : paragraph(parseInline(heading[2], [...(o.extra ?? []), { type: 'bold' }])))
      continue
    }
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line)
    if (item && !/^\*\*/.test(item[2] + item[3])) {
      endPara()
      const kind = /\d/.test(item[2]) ? 'number' : 'bullet'
      const ilvl = Math.min(8, Math.floor(item[1].replace(/\t/g, '  ').length / 2))
      blocks.push(paragraph(inline(item[3]), { numId: o.listId(kind), ilvl, style: o.styleNamed('List Paragraph') }))
      continue
    }
    if (trimmed.startsWith('>')) {
      endPara()
      blocks.push(paragraph(inline(trimmed.replace(/^>\s?/, '')), { style: o.styleNamed('Quote') }))
      continue
    }
    if (trimmed.startsWith('|')) {
      endPara()
      const rows: string[][] = []
      let k = li
      while (k < lines.length && lines[k].trim().startsWith('|')) {
        const row = lines[k].trim()
        if (!/^\|[\s:|-]+\|$/.test(row) || !row.includes('-')) rows.push(splitRow(row))
        k++
      }
      li = k - 1
      blocks.push(tableJson(rows, o))
      continue
    }
    if (style && para.length) endPara()
    para.push(trimmed)
  }
  endPara()
  if (!blocks.length) throw new MarkdownError('The Markdown has no text in it.')
  return blocks
}

function splitRow(row: string): string[] {
  const cells: string[] = []
  let cur = ''
  for (let i = 1; i < row.length - 1; i++) {
    if (row[i] === '\\' && row[i + 1] === '|') {
      cur += '|'
      i++
    } else if (row[i] === '|') {
      cells.push(cur.trim())
      cur = ''
    } else cur += row[i]
  }
  cells.push(cur.trim())
  return cells
}

/** A table, its cells as paragraphs (several when a cell has <br> breaks between lines). Bold is what the Markdown says. */
export function tableJson(rows: string[][], o: Pick<ParseOptions, 'extra'>): JSONContent {
  const n = Math.max(1, ...rows.map((r) => r.length))
  return {
    type: 'wTable',
    attrs: { borders: true },
    content: rows.map((r) => ({
      type: 'wRow',
      content: Array.from({ length: n }, (_, ci) => ({
        type: 'wCell',
        content: (r[ci] ?? '').split(/<br\s*\/?>/i).map((line) => paragraph(parseInline(line, o.extra)))
      }))
    }))
  }
}
