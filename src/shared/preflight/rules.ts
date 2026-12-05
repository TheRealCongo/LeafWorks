// Preflight rules on the source (docs/spec/tg-markdown.md, Preflight rules on the source). One function per
// rule; source.ts runs them all.

import type { Block, Inline, PressDoc } from '../tg/model'
import { getMeta } from '../tg/model'
import { plainText } from '../tg/inline'
import { findRefs, refFields } from '../tg/refs'
import { type StyleManifest, type WordRule, unknownStyleOf } from '../styles/manifest'
import { TODO_PATTERNS } from '../styles/wordLists'

// ---------------------------------------------------------------- types

export type IssueCode =
  | 'missing-meta' | 'unknown-style' | 'missing-header' | 'chapter-order' | 'appendix-order' | 'label-sequence' | 'orphan-series'
  | 'long-sentence' | 'long-paragraph' | 'late-definition'
  | 'broken-reference' | 'table-shape' | 'table-caption' | 'figure-missing' | 'figure-width' | 'unsupported-markup'
  | 'prohibited-word' | 'todo' | 'empty-block' | 'long-lead-in' | 'figure-alt' | 'caption-empty' | 'link-bare-url'
  | 'readability'
  | 'kit-unanswered' | 'kit-numbering'

/** `info` is information, not a fault: the ISSUES readout counts only errors and warnings. */
export type Severity = 'error' | 'warning' | 'info'

/** A fix that is safe to apply with one click. */
export interface Fix { kind: 'renumber'; title: string }

export interface Issue {
  code: IssueCode
  severity: Severity
  message: string
  /** The block (or 'meta' for the front matter); `label` names it or the paragraph it follows; `line` is 1-based. */
  at: { id: string; label?: string; line?: number }
  fix?: Fix
}

/** What a figure's file is, as main sees it on disk. */
export type FigureStatus = 'ok' | 'missing' | 'not-image'

export interface RuleContext {
  doc: PressDoc
  style: StyleManifest
  release: 'public' | 'unit'
  /** blockLabels(doc): id -> "1-23", "Table 2-1"... */
  labels: Map<string, string>
  /** renumber(doc).doc: the same blocks with the numbers they should have. */
  expected: PressDoc
  /** Checks a figure path (relative to the document) on disk. Without it only the file type is checked. */
  figures?: (path: string) => FigureStatus
  /**
   * Alt text for the figures by path, from the sidecar. Left out when the alt texts are not known (a document
   * checked without its sidecar), and then no figure is reported for lacking one.
   */
  alt?: Readonly<Record<string, string>>
}

export type Rule = (ctx: RuleContext) => Issue[]

export const META_ID = 'meta'
const RENUMBER: Fix = { kind: 'renumber', title: 'Renumber' }

// ---------------------------------------------------------------- helpers

/** Where an issue is: the block's own label, else the labeled paragraph or part it follows. */
export function locate(ctx: RuleContext, index: number): { id: string; label?: string } {
  const id = ctx.doc.blocks[index].id
  for (let k = index; k >= 0; k--) {
    const l = ctx.labels.get(ctx.doc.blocks[k].id)
    if (l) return { id, label: l }
  }
  return { id }
}

function issue(code: IssueCode, severity: Severity, message: string, at: Issue['at'], fix?: Fix): Issue {
  const i: Issue = { code, severity, message, at }
  if (fix) i.fix = fix
  return i
}

function partName(b: Block): string {
  if (b.type === 'front') return `The ${b.which}`
  if (b.type === 'part') return `${b.kind === 'chapter' ? 'Chapter' : 'Appendix'} ${b.num}`
  return 'The document'
}

/** Text that is published, block by block (comments and raw blocks never are). */
function publishedTexts(b: Block): string[] {
  const t = (i: Inline): string => plainText(i)
  switch (b.type) {
    case 'front': return [b.which]
    case 'part': return [b.title, b.header]
    case 'band': return [t(b.title)]
    case 'subhead':
    case 'note':
    case 'bullet': return [t(b.text)]
    case 'para': return [t(b.text)]
    case 'table': return [...b.rows.flat().map(t), ...(b.caption ? [t(b.caption.text)] : [])]
    case 'figure': return [t(b.caption.text)]
    default: return []
  }
}

export function eachText(ctx: RuleContext, fn: (text: string, at: Issue['at']) => void): void {
  // `kit` names a writing kit (docs/spec/kits.md), not text a reader sees, so word lists never read it.
  for (const e of ctx.doc.meta) if (e.value && e.key !== 'kit') fn(e.value, { id: META_ID, label: e.key })
  ctx.doc.blocks.forEach((b, i) => {
    const texts = publishedTexts(b)
    if (texts.length) {
      const at = locate(ctx, i)
      for (const s of texts) fn(s, at)
    }
  })
}

// ---------------------------------------------------------------- rules

/** A front-matter key the style requires is missing or empty. */
export const missingMeta: Rule = (ctx) => {
  const out: Issue[] = []
  for (const key of ctx.style.structure.requiredMeta) {
    const v = getMeta(ctx.doc, key)
    if (v === undefined) out.push(issue('missing-meta', 'error', `The front matter has no ${key}, which the ${ctx.style.name} style needs. Add "${key}: ..." between the --- lines at the top.`, { id: META_ID, label: key }))
    else if (!v.trim()) out.push(issue('missing-meta', 'error', `The front matter's ${key} is empty, and the ${ctx.style.name} style needs it. Fill it in.`, { id: META_ID, label: key }))
  }
  return out
}

/** The document names a style LeafWorks doesn't have, so it prints in another one (Paper). */
export const unknownStyle: Rule = (ctx) => {
  const id = unknownStyleOf(ctx.doc)
  if (!id || ctx.style.id === id) return []
  return [issue('unknown-style', 'warning', `LeafWorks doesn't have the ${id} style this document names, so it prints as ${ctx.style.name}. Choose a style with Style in the top bar.`, { id: META_ID, label: 'style' })]
}

/**
 * A chapter or appendix has no header comment, or it is longer than three words. The publication styles do not print
 * the header words (their parts are named by CHAPTER n and APPENDIX A), so they don't ask for them.
 */
export const missingHeader: Rule = (ctx) => {
  const out: Issue[] = []
  if (ctx.style.publication) return out
  ctx.doc.blocks.forEach((b, i) => {
    if (b.type !== 'part') return
    const words = b.header.trim() ? b.header.trim().split(/\s+/) : []
    if (!words.length) out.push(issue('missing-header', 'error', `${partName(b)} has no header. Add a line <!-- header: A Few Words --> right after its heading (1 to 3 words).`, locate(ctx, i)))
    else if (words.length > 3) out.push(issue('missing-header', 'error', `The header of ${partName(b)} has ${words.length} words ("${b.header.trim()}"); shorten it to 1 to 3.`, locate(ctx, i)))
  })
  return out
}

function orderRule(kind: 'chapter' | 'appendix'): Rule {
  return (ctx) => {
    const parts = ctx.doc.blocks.map((b, i) => ({ b, i })).filter((x) => x.b.type === 'part' && x.b.kind === kind)
    const nums = parts.map((x) => (x.b as { num: string }).num)
    const want = nums.map((_n, k) => (kind === 'chapter' ? String(k + 1) : String.fromCharCode(65 + k)))
    const bad = nums.findIndex((n, k) => n !== want[k])
    if (bad < 0) return []
    const what = kind === 'chapter' ? 'Chapters' : 'Appendixes'
    const run = kind === 'chapter' ? `1 to ${nums.length}` : `A to ${want[want.length - 1]}`
    return [issue(`${kind}-order`, 'error', `${what} are numbered ${nums.join(', ')}; they must run ${run} in order. Renumber fixes this.`, locate(ctx, parts[bad].i), RENUMBER)]
  }
}

/** Chapters are not 1..n in order. */
export const chapterOrder: Rule = orderRule('chapter')
/** Appendixes are not A, B, C... in order. */
export const appendixOrder: Rule = orderRule('appendix')

/** A part's labels (and its section numerals and figure numbers) are not 1..n, or have the wrong series. */
export const labelSequence: Rule = (ctx) => {
  const out: Issue[] = []
  let part: Block | null = null
  let reported = new Set<string>()
  ctx.doc.blocks.forEach((b, i) => {
    const e = ctx.expected.blocks[i]
    if (b.type === 'front' || b.type === 'part') {
      part = e
      reported = new Set()
      return
    }
    const where = part ? partName(part) : 'The document'
    if (b.type === 'para' && b.numbered && e.type === 'para') {
      if (!part) {
        if (!reported.has('para')) out.push(issue('label-sequence', 'error', `${b.label ? `Paragraph ${b.label}` : 'A numbered paragraph'} is before the first part, so it has no series. Move it into a part, or take its label off.`, locate(ctx, i)))
        reported.add('para')
      } else if (b.label !== e.label && !reported.has('para')) {
        reported.add('para')
        out.push(issue('label-sequence', 'error', b.label
          ? `${where}: paragraph ${b.label} should be ${e.label}. Labels run ${e.label!.split('-')[0]}-1, ${e.label!.split('-')[0]}-2... with no gaps. Renumber fixes this.`
          : `${where}: a numbered paragraph has no label yet; it should be ${e.label}. Renumber fixes this.`, locate(ctx, i), RENUMBER))
      }
    } else if (b.type === 'band' && b.section && e.type === 'band' && b.numeral !== e.numeral && !reported.has('band')) {
      reported.add('band')
      out.push(issue('label-sequence', 'error', `${where}: Section ${b.numeral ?? ''} should be Section ${e.numeral}. Sections run I, II, III... in each part. Renumber fixes this.`, locate(ctx, i), RENUMBER))
    } else if (b.type === 'figure' && e.type === 'figure' && b.caption.number !== e.caption.number && part && !reported.has('figure')) {
      reported.add('figure')
      out.push(issue('label-sequence', 'error', b.caption.number
        ? `${where}: Figure ${b.caption.number} should be Figure ${e.caption.number}. Renumber fixes this.`
        : `${where}: a figure caption has no number; it should start "Figure ${e.caption.number}.". Renumber fixes this.`, locate(ctx, i), RENUMBER))
    }
  })
  return out
}

/** Labels whose series has no matching part. */
export const orphanSeries: Rule = (ctx) => {
  const have = new Set<string>()
  for (const b of ctx.doc.blocks) {
    if (b.type === 'front') have.add(b.which === 'Preface' ? 'P' : 'I')
    else if (b.type === 'part') have.add(b.num)
  }
  const out: Issue[] = []
  const seen = new Set<string>()
  ctx.doc.blocks.forEach((b, i) => {
    if (b.type !== 'para' || !b.numbered || !b.label) return
    const s = b.label.split('-')[0]
    if (have.has(s) || seen.has(s)) return
    seen.add(s)
    const part = s === 'P' ? 'Preface' : s === 'I' ? 'Introduction' : /^\d+$/.test(s) ? `Chapter ${s}` : `Appendix ${s}`
    out.push(issue('orphan-series', 'error', `Paragraphs ${s}-x have no ${part}. Renumber gives them the series of the part they are in.`, locate(ctx, i), RENUMBER))
  })
  return out
}

const KIND_WORD = { paragraph: 'paragraph', chapter: 'Chapter', appendix: 'Appendix', figure: 'Figure', table: 'Table' } as const

/** A reference points at nothing (or at a block that was deleted or renumbered away). */
export const brokenReference: Rule = (ctx) => {
  const out: Issue[] = []
  const index = new Map(ctx.doc.blocks.map((b, i) => [b.id, i]))
  const dangling = new Set<string>()
  for (const r of findRefs(ctx.doc)) {
    const i = index.get(r.id)!
    const b = ctx.doc.blocks[i]
    const name = `${KIND_WORD[r.kind]} ${r.label}`
    if (b.danglingRefs?.includes(r.key)) {
      // The mark is per label, so a block that also has a correct reference with that label reports it once.
      if (dangling.has(`${r.id} ${r.key}`)) continue
      dangling.add(`${r.id} ${r.key}`)
      out.push(issue('broken-reference', 'error', `${name} pointed at something that was deleted or renumbered, and that label now belongs to another block. Check the reference and correct it.`, locate(ctx, i)))
    } else if (r.target === null) {
      out.push(issue('broken-reference', 'error', `${name} doesn't exist; correct or remove the reference.`, locate(ctx, i)))
    }
  }
  return out
}

function tableName(ctx: RuleContext, i: number): string {
  const b = ctx.doc.blocks[i]
  if (b.type === 'table' && b.caption?.number) return `Table ${b.caption.number}`
  const at = locate(ctx, i)
  return at.label ? `The table after ${at.label}` : 'A table'
}

/** A row's cell count differs from the header's, or the widths count differs from the columns. */
export const tableShape: Rule = (ctx) => {
  const out: Issue[] = []
  ctx.doc.blocks.forEach((b, i) => {
    if (b.type !== 'table') return
    const name = tableName(ctx, i)
    if (!b.rows.length) {
      out.push(issue('table-shape', 'error', `${name} has no rows. Give it a header row, or delete it.`, locate(ctx, i)))
      return
    }
    const cols = b.rows[0].length
    const bad = b.rows.findIndex((r) => r.length !== cols)
    if (bad >= 0) out.push(issue('table-shape', 'error', `${name}: row ${bad + 1} has ${b.rows[bad].length} cells but the header has ${cols}. Give every row ${cols} cells.`, locate(ctx, i)))
    if (b.widths && b.widths.length !== cols) out.push(issue('table-shape', 'error', `${name} has ${cols} columns but its widths line gives ${b.widths.length}. Give one width per column.`, locate(ctx, i)))
  })
  return out
}

/** A table has no `Table:` caption, or its number is wrong; a caption that isn't after a table. */
export const tableCaption: Rule = (ctx) => {
  const out: Issue[] = []
  ctx.doc.blocks.forEach((b, i) => {
    const e = ctx.expected.blocks[i]
    if (b.type === 'table' && e.type === 'table') {
      if (!b.caption) out.push(issue('table-caption', 'warning', `${tableName(ctx, i)} has no caption. Add a line "Table: Table 0-0. What it shows." right after it.`, locate(ctx, i)))
      else if (e.caption && b.caption.number !== e.caption.number) {
        out.push(issue('table-caption', 'warning', b.caption.number
          ? `Table ${b.caption.number} should be Table ${e.caption.number}. Renumber fixes this.`
          : `A table caption has no number; it should start "Table ${e.caption.number}.". Renumber fixes this.`, locate(ctx, i), RENUMBER))
      }
    } else if (b.type === 'para' && !b.numbered && plainText(b.text).startsWith('Table: ')) {
      out.push(issue('table-caption', 'warning', 'A "Table:" caption that isn\'t right after a table reads as a paragraph. Move it under its table, or reword it.', locate(ctx, i)))
    }
  })
  return out
}

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i

/** A figure's file doesn't exist or isn't an image. */
export const figureMissing: Rule = (ctx) => {
  const out: Issue[] = []
  ctx.doc.blocks.forEach((b, i) => {
    if (b.type !== 'figure') return
    const status: FigureStatus = ctx.figures ? ctx.figures(b.path) : IMAGE.test(b.path) ? 'ok' : 'not-image'
    if (status === 'missing') out.push(issue('figure-missing', 'error', `The figure file ${b.path} doesn't exist. Check the path (it is relative to the document) or put the image there.`, locate(ctx, i)))
    else if (status === 'not-image') out.push(issue('figure-missing', 'error', `The figure file ${b.path} isn't an image. Use a PNG, JPEG, GIF, WebP, BMP or SVG file.`, locate(ctx, i)))
  })
  return out
}

/** Width is not 1 to 100. */
export const figureWidth: Rule = (ctx) => {
  const out: Issue[] = []
  ctx.doc.blocks.forEach((b, i) => {
    if (b.type === 'figure' && !(Number.isInteger(b.width) && b.width >= 1 && b.width <= 100)) {
      out.push(issue('figure-width', 'error', `The figure ${b.path} has width ${b.width}; a width is a percentage of the text width from 1 to 100.`, locate(ctx, i)))
    }
  })
  return out
}

/** A raw block: an error in Guide (build_guide.py stops on it), a warning elsewhere. */
export const unsupportedMarkup: Rule = (ctx) => {
  const out: Issue[] = []
  const severity: Severity = ctx.style.id === 'guide' ? 'error' : 'warning'
  ctx.doc.blocks.forEach((b, i) => {
    if (b.type !== 'raw') return
    const first = b.text.split('\n')[0].trim()
    let message: string
    if (first.startsWith('```')) message = 'A fenced code block is kept as written but never published. Rewrite it as TG text, or delete it.'
    else if (/^<!--\s*widths:/.test(first)) message = 'A <!-- widths: --> line must come right before its table (blank lines between are fine). Move it, or delete it.'
    else if (/^<!--\s*header:/.test(first)) message = 'A <!-- header: --> line must come right after a chapter or appendix heading. Move it, or delete it.'
    else message = `"${first.length > 40 ? `${first.slice(0, 37)}...` : first}" is markup TG doesn't have, so it is kept as written but never published. Rewrite it in TG markup, or delete it.`
    out.push(issue('unsupported-markup', severity, message, locate(ctx, i)))
  })
  return out
}

function compile(r: WordRule): RegExp | null {
  try {
    return new RegExp(r.pattern, r.caseSensitive ? 'g' : 'gi')
  } catch {
    return null
  }
}

/** A word on the style's list for this `release`. */
export const prohibitedWord: Rule = (ctx) => {
  const rules = ctx.style.words[ctx.release]
    .filter((r) => !TODO_PATTERNS.has(r.pattern))
    .map((r) => ({ r, re: compile(r) }))
    .filter((x): x is { r: WordRule; re: RegExp } => x.re !== null)
  const out: Issue[] = []
  eachText(ctx, (text, at) => {
    for (const { r, re } of rules) {
      re.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = re.exec(text)) !== null) {
        if (!m[0]) { re.lastIndex++; continue }
        out.push(issue('prohibited-word', 'error', `"${m[0]}" is on the ${ctx.release} word list${r.why ? ` (${r.why.charAt(0).toLowerCase()}${r.why.slice(1)})` : ''}; reword it.`, at))
      }
    }
  })
  return out
}

const TODO_RE = /\b(TODO|TBD)\b/gi

/** TODO or TBD. */
export const todo: Rule = (ctx) => {
  const out: Issue[] = []
  eachText(ctx, (text, at) => {
    TODO_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = TODO_RE.exec(text)) !== null) out.push(issue('todo', 'error', `"${m[0]}" is still in the text; finish that part or take it out.`, at))
  })
  return out
}

/** An empty paragraph, bullet or header cell (body cells may be empty). */
export const emptyBlock: Rule = (ctx) => {
  const out: Issue[] = []
  ctx.doc.blocks.forEach((b, i) => {
    if ((b.type === 'para' || b.type === 'bullet') && !plainText(b.text).trim()) {
      out.push(issue('empty-block', 'warning', `An empty ${b.type === 'para' ? 'paragraph' : 'bullet'}. Write it or delete it.`, locate(ctx, i)))
    } else if (b.type === 'table' && b.rows.length && b.rows[0].some((c) => !plainText(c).trim())) {
      out.push(issue('empty-block', 'warning', `${tableName(ctx, i)} has an empty header cell. Name every column.`, locate(ctx, i)))
    }
  })
  return out
}

/** A paragraph ending in ':' is not followed by a list or table. */
export const longLeadIn: Rule = (ctx) => {
  const out: Issue[] = []
  const blocks = ctx.doc.blocks
  blocks.forEach((b, i) => {
    if (b.type !== 'para' || !plainText(b.text).trim().endsWith(':')) return
    let k = i + 1
    while (k < blocks.length && blocks[k].type === 'comment') k++
    const next = blocks[k]
    if (!next || (next.type !== 'bullet' && next.type !== 'table')) {
      out.push(issue('long-lead-in', 'warning', `${b.numbered && b.label ? `Paragraph ${b.label}` : 'A paragraph'} ends with ":" but no list or table follows it. Add the list, or end the sentence with a period.`, locate(ctx, i)))
    }
  })
  return out
}

function figureName(b: Extract<Block, { type: 'figure' }>): string {
  return b.caption.number ? `Figure ${b.caption.number}` : `The figure ${b.path}`
}

/** A figure has no alt text in the sidecar. */
export const figureAlt: Rule = (ctx) => {
  const alt = ctx.alt
  if (!alt) return []
  const out: Issue[] = []
  ctx.doc.blocks.forEach((b, i) => {
    if (b.type !== 'figure') return
    const text = Object.prototype.hasOwnProperty.call(alt, b.path) ? alt[b.path] : ''
    if (typeof text !== 'string' || !text.trim()) {
      out.push(issue('figure-alt', 'warning', `${figureName(b)} (${b.path}) has no alt text. Describe the picture in the Inspector, so a reader who can't see it knows what it shows.`, locate(ctx, i)))
    }
  })
  return out
}

/** A figure's caption is empty. */
export const captionEmpty: Rule = (ctx) => {
  const out: Issue[] = []
  ctx.doc.blocks.forEach((b, i) => {
    if (b.type === 'figure' && !plainText(b.caption.text).trim()) {
      out.push(issue('caption-empty', 'warning', `${figureName(b)} has no caption text. Say what the picture shows.`, locate(ctx, i)))
    }
  })
  return out
}

/** An address with its scheme and closing slashes taken off, for comparing a link's text with where it goes. */
function bare(s: string): string {
  return s.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase()
}

/** The inline text of a block that can hold a link, field by field. */
function linkFields(b: Block): Inline[] {
  const out = refFields(b).map((f) => f.text)
  if (b.type === 'band') out.push(b.title)
  else if (b.type === 'subhead') out.push(b.text)
  return out
}

/** A link's text is the address itself. */
export const linkBareUrl: Rule = (ctx) => {
  const out: Issue[] = []
  ctx.doc.blocks.forEach((b, i) => {
    const seen = new Set<string>()
    for (const field of linkFields(b)) {
      // The runs of one link may be split by bold or italic; they share the address.
      for (let k = 0; k < field.length; k++) {
        const href = field[k].href
        if (!href) continue
        let text = ''
        let end = k
        while (end < field.length && field[end].href === href) text += field[end++].text
        k = end - 1
        if (bare(text) === bare(href) && !seen.has(href)) {
          seen.add(href)
          out.push(issue('link-bare-url', 'warning', `The link text "${text.trim()}" is the address itself. Say where the link goes instead, for example "the project site".`, locate(ctx, i)))
        }
      }
    }
  })
  return out
}

/** Every rule, in the spec's order. */
export const RULES: { code: IssueCode; rule: Rule }[] = [
  { code: 'missing-meta', rule: missingMeta },
  { code: 'unknown-style', rule: unknownStyle },
  { code: 'missing-header', rule: missingHeader },
  { code: 'chapter-order', rule: chapterOrder },
  { code: 'appendix-order', rule: appendixOrder },
  { code: 'label-sequence', rule: labelSequence },
  { code: 'orphan-series', rule: orphanSeries },
  { code: 'broken-reference', rule: brokenReference },
  { code: 'table-shape', rule: tableShape },
  { code: 'table-caption', rule: tableCaption },
  { code: 'figure-missing', rule: figureMissing },
  { code: 'figure-width', rule: figureWidth },
  { code: 'unsupported-markup', rule: unsupportedMarkup },
  { code: 'prohibited-word', rule: prohibitedWord },
  { code: 'todo', rule: todo },
  { code: 'empty-block', rule: emptyBlock },
  { code: 'long-lead-in', rule: longLeadIn },
  { code: 'figure-alt', rule: figureAlt },
  { code: 'caption-empty', rule: captionEmpty },
  { code: 'link-bare-url', rule: linkBareUrl }
]
