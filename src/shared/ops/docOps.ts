// Document operations (docs/spec/files.md, Ops). Every op is pure: it never changes its input and returns the
// new document and a report. Every structural op (insert, replace, delete, move) renumbers and rewrites
// references before it returns, so the result is always numbered correctly. An op that would break the
// structure throws an OpError whose message says why and what to do instead.

import type { Block, Inline, MetaEntry, PressDoc } from '../tg/model'
import { contentKey } from '../tg/keys'
import { parseInline, plainText, serializeInline } from '../tg/inline'
import { parseBlocks } from '../tg/parse'
import { renumber } from '../tg/numbering'
import { refsInText, rewriteRefs } from '../tg/refs'
import { type StyleManifest, styleForDoc } from '../styles/manifest'
import { newId } from '../ids'
import { type Anchor, resolve } from './anchors'

// ---------------------------------------------------------------- spec

export interface OpResult { doc: PressDoc; changed: string[]; added: string[]; removed: string[]; renumbered: Map<string, string> }

// ---------------------------------------------------------------- errors and options

export type OpErrorCode = 'anchor' | 'empty' | 'structure' | 'table-shape' | 'not-found' | 'ambiguous' | 'invalid'

export class OpError extends Error {
  constructor(readonly code: OpErrorCode, message: string) {
    super(message)
    this.name = 'OpError'
  }
}

export interface OpOptions {
  /** The document's style; by default the one its front matter names (styleForDoc). */
  style?: StyleManifest
}

type Where = 'before' | 'after'

/** Options for the ops that add a table or a figure. `emptyCaption` adds a caption with no text yet, for the editor to type in. */
export interface InsertOptions extends OpOptions {
  emptyCaption?: boolean
}

// ---------------------------------------------------------------- helpers

function indexOf(doc: PressDoc, a: Anchor, what = 'anchor'): number {
  const r = resolve(doc, a)
  if ('error' in r) throw new OpError('anchor', what === 'anchor' ? r.error : `${cap(what)}: ${r.error}`)
  return r.index
}

const cap = (s: string): string => s[0].toUpperCase() + s.slice(1)

function insertionIndex(doc: PressDoc, at: Anchor, where: Where): number {
  if (!doc.blocks.length && (at === 'start' || at === 'end')) return 0
  const i = indexOf(doc, at)
  return where === 'before' ? i : i + 1
}

function range(doc: PressDoc, from: Anchor, to: Anchor | null): [number, number] {
  const i = indexOf(doc, from, 'from')
  const j = to === null ? i : indexOf(doc, to, 'to')
  if (j < i) throw new OpError('anchor', '"to" comes before "from"; give the range in document order.')
  return [i, j]
}

const isHeading = (b: Block): boolean => b.type === 'part' || b.type === 'front'

/** Index of the last block of the part that starts at heading index h. */
function partEnd(blocks: Block[], h: number): number {
  let k = h + 1
  while (k < blocks.length && !isHeading(blocks[k])) k++
  return k - 1
}

function headingName(b: Block): string {
  if (b.type === 'front') return `The ${b.which}`
  if (b.type === 'part') return `${b.kind === 'chapter' ? 'Chapter' : 'Appendix'} ${b.num}`
  return 'The part'
}

/** Refuse a range that takes a part heading without the rest of its part. */
function requireWholeParts(blocks: Block[], i: number, j: number, verb: string): void {
  for (let k = i; k <= j; k++) {
    if (!isHeading(blocks[k])) continue
    const end = partEnd(blocks, k)
    if (end > j) {
      const left = end - j
      throw new OpError('structure', `${headingName(blocks[k])} still has ${left} block${left === 1 ? '' : 's'} after the range. ${cap(verb)} them too (set "to" to the last block of the part), or move them out first.`)
    }
  }
}

/** Refuse new blocks before the first heading in a style whose parts are required. */
function requireInParts(blocks: Block[], fresh: Set<string>, style: StyleManifest): void {
  if (style.structure.parts !== 'required') return
  for (const b of blocks) {
    if (isHeading(b)) return
    if (fresh.has(b.id) && b.type !== 'comment') {
      throw new OpError('structure', `In the ${style.name} style every block belongs to a part, and this would put a ${b.type === 'para' ? 'paragraph' : b.type} before the first one. Insert it after a heading (Preface, Introduction or a chapter), or start the Markdown with a heading.`)
    }
  }
}

function checkTable(b: Block, where = 'The table'): void {
  if (b.type !== 'table') return
  if (!b.rows.length) throw new OpError('table-shape', `${where} has no rows; give at least a header row.`)
  const cols = b.rows[0].length
  b.rows.forEach((r, k) => {
    if (r.length !== cols) {
      throw new OpError('table-shape', `${where}: row ${k + 1} has ${r.length} cell${r.length === 1 ? '' : 's'} but the header has ${cols}. Give every row ${cols}.`)
    }
  })
  if (b.widths && b.widths.length !== cols) {
    throw new OpError('table-shape', `${where} has ${cols} columns but ${b.widths.length} widths. Give one width per column.`)
  }
}

/** New blocks from TG Markdown: derived numbers cleared so renumber sets them (the "0-0." placeholder). */
function freshBlocks(markdown: string, style: StyleManifest): Block[] {
  const blocks = parseBlocks(markdown)
  if (!blocks.length) throw new OpError('empty', 'The Markdown has no blocks in it.')
  blocks.filter((b) => b.type === 'table').forEach((b, k) => checkTable(b, `Table ${k + 1} in the Markdown`))
  if (style.structure.numbering === 'none') return blocks
  return blocks.map(clearDerived)
}

function clearDerived(b: Block): Block {
  switch (b.type) {
    case 'para': return b.numbered ? { ...b, label: null } : b
    case 'part': return { ...b, num: '' }
    case 'band': return b.section ? { ...b, numeral: null } : b
    case 'table': return b.caption ? { ...b, caption: { ...b.caption, number: null } } : b
    case 'figure': return { ...b, caption: { ...b.caption, number: null } }
    default: return b
  }
}

function withoutGap(b: Block): Block {
  if (b.gapSrc === undefined) return b
  const { gapSrc: _g, ...rest } = b
  return rest as Block
}

/** Renumber, rewrite references, and build the report. */
function finish(
  after: PressDoc, style: StyleManifest,
  touched: { changed?: Iterable<string>; added?: string[]; removed?: string[] } = {}
): OpResult {
  const r = renumber(after, { numbering: style.structure.numbering })
  const w = rewriteRefs(r.doc, r.map)
  const added = touched.added ?? []
  const removed = touched.removed ?? []
  const skip = new Set([...added, ...removed])
  const changed = new Set<string>()
  for (const id of [...(touched.changed ?? []), ...r.changed, ...w.changed]) if (!skip.has(id)) changed.add(id)
  const renumbered = new Map<string, string>()
  for (const [k, v] of r.map) if (k !== v) renumbered.set(k, v)
  return { doc: w.doc, changed: [...changed], added, removed, renumbered }
}

function styleOf(doc: PressDoc, opts?: OpOptions): StyleManifest {
  return opts?.style ?? styleForDoc(doc)
}

function insertAt(doc: PressDoc, index: number, blocks: Block[], style: StyleManifest): OpResult {
  const next = [...doc.blocks.slice(0, index), ...blocks, ...doc.blocks.slice(index)]
  const fresh = new Set(blocks.map((b) => b.id))
  requireInParts(next, fresh, style)
  return finish({ ...doc, blocks: next }, style, { added: blocks.map((b) => b.id) })
}

// ---------------------------------------------------------------- ops

/** Insert TG Markdown blocks before or after an anchor. A paragraph starting with any label ("0-0.") is numbered. */
export function insertMarkdown(doc: PressDoc, at: Anchor, where: Where, markdown: string, opts?: OpOptions): OpResult {
  const style = styleOf(doc, opts)
  const index = insertionIndex(doc, at, where)
  return insertAt(doc, index, freshBlocks(markdown, style), style)
}

/** Replace a block, or the range from-to, with TG Markdown blocks. */
export function replaceBlocks(doc: PressDoc, from: Anchor, to: Anchor | null, markdown: string, opts?: OpOptions): OpResult {
  const style = styleOf(doc, opts)
  const [i, j] = range(doc, from, to)
  const incoming = freshBlocks(markdown, style)
  const old = doc.blocks.slice(i, j + 1)
  // A heading may be replaced without the rest of its part only by something that starts with a heading.
  if (!isHeading(incoming[0])) requireWholeParts(doc.blocks, i, j, 'replace')
  // The k-th new block takes over the k-th old block when they are the same kind, so it keeps its id, its
  // spacing, its source (an unchanged replacement is written back byte for byte) and its old label (so
  // references to it follow it).
  const kept = new Set<string>()
  const changed: string[] = []
  const added: string[] = []
  const blocks = incoming.map((nb, k) => {
    const ob = old[k]
    if (!ob || ob.type !== nb.type) {
      added.push(nb.id)
      return nb
    }
    kept.add(ob.id)
    const merged = inherit(ob, nb)
    if (contentKey(merged) !== contentKey(ob)) changed.push(ob.id)
    return merged
  })
  const removed = old.filter((b) => !kept.has(b.id)).map((b) => b.id)
  const next = [...doc.blocks.slice(0, i), ...blocks, ...doc.blocks.slice(j + 1)]
  requireInParts(next, new Set(added), style)
  return finish({ ...doc, blocks: next }, style, { changed, added, removed })
}

function inherit(ob: Block, nb: Block): Block {
  const base = { id: ob.id, src: ob.src, srcKey: ob.srcKey, gapAfter: ob.gapAfter, gapSrc: ob.gapSrc }
  let b: Block = { ...nb, ...base }
  if (b.type === 'para' && ob.type === 'para') b = { ...b, label: b.numbered && ob.numbered ? ob.label : null }
  else if (b.type === 'part' && ob.type === 'part' && b.kind === ob.kind) b = { ...b, num: ob.num }
  else if (b.type === 'band' && ob.type === 'band') b = { ...b, numeral: b.section && ob.section ? ob.numeral : null }
  else if (b.type === 'table' && ob.type === 'table' && b.caption && ob.caption) b = { ...b, caption: { ...b.caption, number: ob.caption.number } }
  else if (b.type === 'figure' && ob.type === 'figure') b = { ...b, caption: { ...b.caption, number: ob.caption.number } }
  for (const k of ['src', 'srcKey', 'gapAfter', 'gapSrc'] as const) if (b[k] === undefined) delete b[k]
  return b
}

/** Delete a block or the range from-to. A part's heading can go only with all of its blocks. */
export function deleteBlocks(doc: PressDoc, from: Anchor, to: Anchor | null, opts?: OpOptions): OpResult {
  const style = styleOf(doc, opts)
  const [i, j] = range(doc, from, to)
  requireWholeParts(doc.blocks, i, j, 'delete')
  const removed = doc.blocks.slice(i, j + 1).map((b) => b.id)
  const next = [...doc.blocks.slice(0, i), ...doc.blocks.slice(j + 1)]
  return finish({ ...doc, blocks: next }, style, { removed })
}

/** Move a block or the range from-to before or after the target. A whole part moves only to a part boundary. */
export function moveBlocks(doc: PressDoc, from: Anchor, to: Anchor | null, target: Anchor, where: Where, opts?: OpOptions): OpResult {
  const style = styleOf(doc, opts)
  const [i, j] = range(doc, from, to)
  const t = indexOf(doc, target, 'target')
  if (t >= i && t <= j) throw new OpError('structure', 'The target is inside the blocks being moved; pick a block outside the range.')
  requireWholeParts(doc.blocks, i, j, 'move')
  const moving = doc.blocks.slice(i, j + 1)
  const rest = [...doc.blocks.slice(0, i), ...doc.blocks.slice(j + 1)]
  const p = rest.indexOf(doc.blocks[t]) + (where === 'after' ? 1 : 0)
  if (moving.some(isHeading) && p < rest.length && !isHeading(rest[p])) {
    throw new OpError('structure', 'A part can only move to just before another part or to the end of the document; pick a chapter, appendix, Preface or Introduction heading as the target, with "before".')
  }
  const last = moving.length - 1
  const moved = moving.map((b, k) => (k === last ? withoutGap(b) : b))
  const next = [...rest.slice(0, p), ...moved, ...rest.slice(p)]
  requireInParts(next, new Set(moved.map((b) => b.id)), style)
  return finish({ ...doc, blocks: next }, style, { changed: moved.map((b) => b.id) })
}

// ---------------------------------------------------------------- replace text

interface TextField {
  get: (b: Block) => string
  set: (b: Block, s: string) => Block
  inline: boolean
  cell?: boolean
}

function inlineField(get: (b: Block) => Inline, set: (b: Block, i: Inline) => Block, cell = false): TextField {
  return { get: (b) => serializeInline(get(b)), set: (b, s) => set(b, parseInline(s)), inline: true, cell }
}

function textFields(b: Block): TextField[] {
  switch (b.type) {
    case 'para':
    case 'note':
    case 'bullet':
    case 'subhead':
      return [inlineField((x) => (x as { text: Inline }).text, (x, text) => ({ ...x, text }) as Block)]
    case 'band':
      return [inlineField((x) => (x as { title: Inline }).title, (x, title) => ({ ...x, title }) as Block)]
    case 'part':
      return [
        { get: (x) => (x as { title: string }).title, set: (x, title) => ({ ...x, title }) as Block, inline: false },
        { get: (x) => (x as { header: string }).header, set: (x, header) => ({ ...x, header }) as Block, inline: false }
      ]
    case 'table': {
      const out: TextField[] = []
      b.rows.forEach((row, r) => row.forEach((_c, c) => out.push(inlineField(
        (x) => (x as typeof b).rows[r][c],
        (x, cell) => ({ ...x, rows: (x as typeof b).rows.map((rw, rr) => (rr === r ? rw.map((cc, k) => (k === c ? cell : cc)) : rw)) }) as Block,
        true
      ))))
      if (b.caption) out.push(inlineField((x) => (x as typeof b).caption!.text, (x, text) => ({ ...x, caption: { ...(x as typeof b).caption!, text } }) as Block))
      return out
    }
    case 'figure':
      return [inlineField((x) => (x as typeof b).caption.text, (x, text) => ({ ...x, caption: { ...(x as typeof b).caption, text } }) as Block)]
    case 'comment':
    case 'raw':
      return [{ get: (x) => (x as { text: string }).text, set: (x, text) => ({ ...x, text }) as Block, inline: false }]
    default:
      return []
  }
}

function count(hay: string, needle: string): number {
  let n = 0
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) n++
  return n
}

/** The blocks an anchor covers for `within`: a whole part for a part heading, a section for a band, else one block. */
function scope(doc: PressDoc, a: Anchor): [number, number] {
  const i = indexOf(doc, a, 'within')
  const b = doc.blocks[i]
  if (isHeading(b)) return [i, partEnd(doc.blocks, i)]
  if (b.type === 'band') {
    let k = i + 1
    while (k < doc.blocks.length && !isHeading(doc.blocks[k]) && doc.blocks[k].type !== 'band') k++
    return [i, k - 1]
  }
  return [i, i]
}

/**
 * Replace exact text. It is matched in each block's TG Markdown text (so `**bold**` can be matched too), never
 * across blocks or table cells. An error when nothing matches, or when more than one thing does without `all`.
 */
export function replaceText(doc: PressDoc, find: string, replace: string, opts: { within?: Anchor; all?: boolean } = {}): OpResult {
  if (!find) throw new OpError('invalid', 'The text to find is empty.')
  const [i, j] = opts.within !== undefined ? scope(doc, opts.within) : [0, doc.blocks.length - 1]
  let total = 0
  for (let k = i; k <= j; k++) for (const f of textFields(doc.blocks[k])) total += count(f.get(doc.blocks[k]), find)
  const inWhat = opts.within !== undefined ? ' in that range' : ''
  if (!total) {
    let hint = ''
    const low = find.toLowerCase()
    for (let k = i; k <= j && !hint; k++) {
      for (const f of textFields(doc.blocks[k])) {
        const s = f.get(doc.blocks[k])
        const at = s.toLowerCase().indexOf(low)
        if (at >= 0) {
          hint = ` Did you mean "${s.slice(at, at + find.length)}"? Matching is exact, case included.`
          break
        }
      }
    }
    throw new OpError('not-found', `"${find}" was not found${inWhat}.${hint}`)
  }
  if (total > 1 && !opts.all) {
    throw new OpError('ambiguous', `"${find}" appears ${total} times${inWhat}; pass all: true, or narrow it with "within".`)
  }
  if (/[\r\n]/.test(replace) && find !== replace) {
    for (let k = i; k <= j; k++) {
      for (const f of textFields(doc.blocks[k])) {
        if (count(f.get(doc.blocks[k]), find) && doc.blocks[k].type !== 'raw') {
          throw new OpError('invalid', 'The replacement has a line break, which would split the block; use replace_blocks to change the structure.')
        }
      }
    }
  }
  const blocks = [...doc.blocks]
  const changed: string[] = []
  let left = opts.all ? Infinity : 1
  for (let k = i; k <= j && left > 0; k++) {
    let b = blocks[k]
    for (const f of textFields(b)) {
      if (left <= 0) break
      const s = f.get(b)
      const n = count(s, find)
      if (!n) continue
      let out: string
      if (n <= left) {
        out = s.split(find).join(replace)
        left -= n
      } else {
        const at = s.indexOf(find)
        out = s.slice(0, at) + replace + s.slice(at + find.length)
        left = 0
      }
      if (f.cell && out.includes('|')) throw new OpError('invalid', 'A table cell can\'t contain "|".')
      b = f.set(b, out)
    }
    if (b !== blocks[k]) {
      blocks[k] = cleanDangling(b)
      changed.push(b.id)
    }
  }
  return { doc: { ...doc, blocks }, changed, added: [], removed: [], renumbered: new Map() }
}

/** Drop dangling-reference marks whose reference is no longer in the block's text. */
function cleanDangling(b: Block): Block {
  if (!b.danglingRefs) return b
  const present = new Set<string>()
  const fields = b.type === 'table' ? [...b.rows.flat(), ...(b.caption ? [b.caption.text] : [])]
    : b.type === 'figure' ? [b.caption.text]
      : b.type === 'para' || b.type === 'note' || b.type === 'bullet' ? [b.text] : []
  for (const f of fields) for (const r of refsInText(plainText(f), 'text')) present.add(r.key)
  const kept = b.danglingRefs.filter((k) => present.has(k))
  if (kept.length === b.danglingRefs.length) return b
  if (kept.length) return { ...b, danglingRefs: kept }
  const { danglingRefs: _d, ...rest } = b
  return rest as Block
}

// ---------------------------------------------------------------- meta

/** Set front-matter keys; null removes a key. New keys go at the end; the file keeps its order and comments. */
export function setMeta(doc: PressDoc, fields: Record<string, string | null>): OpResult {
  let meta: MetaEntry[] = [...doc.meta]
  for (const [key, value] of Object.entries(fields)) {
    if (!key || key !== key.trim() || /[:\r\n]/.test(key) || key.startsWith('#')) {
      throw new OpError('invalid', `"${key}" can't be a front-matter key: use letters, digits and _ with no colon or line break.`)
    }
    if (value === null) {
      meta = meta.filter((e) => e.key !== key)
      continue
    }
    if (/[\r\n]/.test(value)) throw new OpError('invalid', `The value for ${key} has a line break; front-matter values are one line.`)
    const v = value.trim()
    if (meta.some((e) => e.key === key)) meta = meta.map((e) => (e.key === key ? { key, value: v } : e))
    else meta.push({ key, value: v })
  }
  return { doc: { ...doc, meta }, changed: [], added: [], removed: [], renumbered: new Map() }
}

// ---------------------------------------------------------------- figures and tables

const NUMBER_PREFIX = (word: string): RegExp => new RegExp(`^${word}\\s+(?:[PI]|\\d+|[A-Z])-\\d+\\.\\s*`)

/** Insert a figure. The caption may start with "Figure 0-0." or not; Press numbers it. */
export function insertFigure(
  doc: PressDoc, at: Anchor, where: Where, fig: { path: string; caption: string; width?: number }, opts?: InsertOptions
): OpResult {
  const style = styleOf(doc, opts)
  const width = fig.width ?? 100
  if (!Number.isInteger(width) || width < 1 || width > 100) {
    throw new OpError('invalid', `A figure's width is a whole percentage from 1 to 100, not ${width}.`)
  }
  const path = fig.path.trim().replace(/\\/g, '/')
  if (!path || /[)\r\n]/.test(path)) throw new OpError('invalid', 'The figure path is empty or has ")" or a line break in it; rename the file.')
  const text = fig.caption.trim().replace(NUMBER_PREFIX('Figure'), '')
  if (!text && !opts?.emptyCaption) throw new OpError('invalid', 'A figure needs a caption.')
  if (/[\r\n]/.test(text)) throw new OpError('invalid', 'A figure caption is one line.')
  const block: Block = { id: newId('b_'), type: 'figure', path, width, caption: { number: null, text: parseInline(text) } }
  return insertAt(doc, insertionIndex(doc, at, where), [block], style)
}

/** Insert a table. rows[0] is the header; every row needs the same number of cells. */
export function insertTable(
  doc: PressDoc, at: Anchor, where: Where, t: { rows: string[][]; widths?: number[]; caption?: string }, opts?: InsertOptions
): OpResult {
  const style = styleOf(doc, opts)
  if (!t.rows.length || !t.rows[0].length) throw new OpError('table-shape', 'A table needs a header row with at least one cell.')
  for (const row of t.rows) {
    for (const c of row) {
      if (/[|\r\n]/.test(c)) throw new OpError('invalid', `A table cell can't contain "|" or a line break: "${c}".`)
    }
  }
  if (t.rows[0].every((c) => /^:?-{3,}:?$/.test(c.trim()))) throw new OpError('invalid', 'The header row is only dashes, which TG reads as a separator row; give the columns names.')
  if (t.widths && t.widths.some((w) => !(Number.isFinite(w) && w > 0))) throw new OpError('invalid', 'Column widths are positive numbers.')
  const captionText = t.caption?.trim().replace(NUMBER_PREFIX('Table'), '') ?? ''
  if (/[\r\n]/.test(captionText)) throw new OpError('invalid', 'A table caption is one line.')
  const block: Block = {
    id: newId('b_'),
    type: 'table',
    widths: t.widths ? [...t.widths] : null,
    rows: t.rows.map((r) => r.map((c) => parseInline(c.trim()))),
    caption: captionText || opts?.emptyCaption ? { number: null, text: parseInline(captionText) } : null
  }
  checkTable(block)
  return insertAt(doc, insertionIndex(doc, at, where), [block], style)
}

// ---------------------------------------------------------------- table rows and columns

type TableBlock = Extract<Block, { type: 'table' }>

function tableAt(doc: PressDoc, at: Anchor): { i: number; t: TableBlock } {
  const i = indexOf(doc, at)
  const t = doc.blocks[i]
  if (t.type !== 'table') throw new OpError('structure', `That block is a ${t.type === 'para' ? 'paragraph' : t.type}, not a table. Put the cursor in a table first.`)
  return { i, t }
}

function putTable(doc: PressDoc, i: number, t: TableBlock): OpResult {
  checkTable(t)
  const blocks = [...doc.blocks]
  blocks[i] = t
  return { doc: { ...doc, blocks }, changed: [t.id], added: [], removed: [], renumbered: new Map() }
}

const isIndex = (n: number, min: number, max: number): boolean => Number.isInteger(n) && n >= min && n <= max

/** Insert an empty row before row `before` (1 to the row count; the row count adds one at the end). Row 0 is the header. */
export function insertTableRow(doc: PressDoc, table: Anchor, before: number): OpResult {
  const { i, t } = tableAt(doc, table)
  if (before === 0) throw new OpError('table-shape', 'A row can\'t go above the header, because the first row of a table is its header. Add the row below the header instead.')
  if (!isIndex(before, 1, t.rows.length)) throw new OpError('table-shape', `The table has ${t.rows.length} row${t.rows.length === 1 ? '' : 's'}; give a position from 1 to ${t.rows.length}.`)
  const cols = t.rows[0].length
  const row: Inline[] = Array.from({ length: cols }, () => [])
  return putTable(doc, i, { ...t, rows: [...t.rows.slice(0, before), row, ...t.rows.slice(before)] })
}

/** Delete row `row`. The header (row 0) stays: a table always has one. */
export function deleteTableRow(doc: PressDoc, table: Anchor, row: number): OpResult {
  const { i, t } = tableAt(doc, table)
  if (row === 0) throw new OpError('table-shape', 'The first row is the table\'s header and can\'t be deleted. Delete the table, or change the header\'s words.')
  if (!isIndex(row, 1, t.rows.length - 1)) throw new OpError('table-shape', `The table has rows 0 to ${t.rows.length - 1}; row ${row} isn't one of them.`)
  return putTable(doc, i, { ...t, rows: t.rows.filter((_r, k) => k !== row) })
}

/**
 * Insert an empty column before column `before` (0 to the column count; the count adds one at the end). With widths
 * set, the new column gets the average width and the others keep theirs, so they stay in the same proportions.
 */
export function insertTableColumn(doc: PressDoc, table: Anchor, before: number): OpResult {
  const { i, t } = tableAt(doc, table)
  const cols = t.rows[0].length
  if (!isIndex(before, 0, cols)) throw new OpError('table-shape', `The table has ${cols} column${cols === 1 ? '' : 's'}; give a position from 0 to ${cols}.`)
  const put = <T>(row: T[], cell: T): T[] => [...row.slice(0, before), cell, ...row.slice(before)]
  let widths = t.widths
  if (widths) {
    const mean = widths.reduce((a, b) => a + b, 0) / widths.length
    widths = put(widths, Math.max(1, Math.round(mean)))
  }
  return putTable(doc, i, { ...t, rows: t.rows.map((r) => put<Inline>(r, [])), widths })
}

/** Delete column `col`. A table keeps at least one column. */
export function deleteTableColumn(doc: PressDoc, table: Anchor, col: number): OpResult {
  const { i, t } = tableAt(doc, table)
  const cols = t.rows[0].length
  if (cols <= 1) throw new OpError('table-shape', 'A table needs at least one column. Delete the table to remove the last one.')
  if (!isIndex(col, 0, cols - 1)) throw new OpError('table-shape', `The table has columns 0 to ${cols - 1}; column ${col} isn't one of them.`)
  const drop = <T>(row: T[]): T[] => row.filter((_c, k) => k !== col)
  return putTable(doc, i, { ...t, rows: t.rows.map(drop), widths: t.widths ? drop(t.widths) : null })
}

// ---------------------------------------------------------------- turn a text block into another

/** The block types that hold one line of text and can be turned into each other. */
export type TextBlockType = 'para' | 'bullet' | 'note' | 'subhead' | 'band'
export const TEXT_BLOCK_TYPES: readonly TextBlockType[] = ['para', 'bullet', 'note', 'subhead', 'band']

function textOf(b: Block): Inline | null {
  switch (b.type) {
    case 'para':
    case 'bullet':
    case 'note':
    case 'subhead':
      return b.text
    case 'band':
      return b.title
    default:
      return null
  }
}

const TYPE_NAME: Record<TextBlockType, string> = { para: 'a paragraph', bullet: 'a bullet', note: 'a note', subhead: 'a subhead', band: 'a section band' }

/**
 * Turn a paragraph, bullet, note, subhead or band into another of those types. The text and the block's place stay;
 * only the type changes. A paragraph becomes a numbered one where the style numbers paragraphs and a part (or front
 * part) comes before it; a band becomes a "Section" band inside a chapter or appendix. Labels and numerals are worked
 * out again afterwards, and references follow.
 */
export function setBlockType(doc: PressDoc, at: Anchor, to: TextBlockType, opts?: OpOptions): OpResult {
  const style = styleOf(doc, opts)
  if (!TEXT_BLOCK_TYPES.includes(to)) throw new OpError('invalid', `"${String(to)}" isn't a block type this can turn a block into. Use paragraph, bullet, note, subhead or band.`)
  const i = indexOf(doc, at)
  const b = doc.blocks[i]
  const text = textOf(b)
  if (!text) throw new OpError('structure', `Only paragraphs, bullets, notes, subheads and section bands can be turned into ${TYPE_NAME[to]}; this block is ${b.type === 'part' ? 'a chapter or appendix heading' : b.type === 'front' ? 'a front part heading' : `a ${b.type}`}.`)
  if (b.type === to) return { doc, changed: [], added: [], removed: [], renumbered: new Map() }
  let head: Block | undefined
  for (let k = i - 1; k >= 0 && !head; k--) if (isHeading(doc.blocks[k])) head = doc.blocks[k]
  const numbered = style.structure.numbering === 'tg'
  const base = { id: b.id, src: b.src, srcKey: b.srcKey, gapAfter: b.gapAfter, gapSrc: b.gapSrc }
  let nb: Block
  switch (to) {
    case 'para': nb = { ...base, type: 'para', numbered: numbered && !!head, label: null, text }; break
    case 'bullet': nb = { ...base, type: 'bullet', level: 1, text }; break
    case 'note': nb = { ...base, type: 'note', text }; break
    case 'subhead': nb = { ...base, type: 'subhead', text }; break
    case 'band': nb = { ...base, type: 'band', section: numbered && head?.type === 'part', numeral: null, title: text }; break
  }
  for (const k of ['src', 'srcKey', 'gapAfter', 'gapSrc'] as const) if (nb[k] === undefined) delete nb[k]
  const blocks = [...doc.blocks]
  blocks[i] = nb
  return finish({ ...doc, blocks }, style, { changed: [b.id] })
}

/** Renumber labels, numerals and captions, and rewrite references. */
export function renumberOp(doc: PressDoc, opts?: OpOptions): OpResult {
  return finish(doc, styleOf(doc, opts))
}
