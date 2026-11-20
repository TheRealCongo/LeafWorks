// The tools that work on one document, as pure functions of the document and its sidecar. The same code runs in the
// window (on the open editor's document, so block ids match) and in main (on a file that is not open), which is how
// "one operations layer" holds for agents. Writes come back as an OpResult for the caller to apply; nothing here
// touches a file.

import type { Block, PressDoc } from '../tg/model'
import { getMeta } from '../tg/model'
import { plainText } from '../tg/inline'
import { blockLabels } from '../tg/numbering'
import { blocksToMarkdown, serializeTg } from '../tg/serialize'
import { styleForDoc } from '../styles/manifest'
import {
  OpError, deleteBlocks, insertFigure, insertMarkdown, insertTable, moveBlocks, renumberOp, replaceBlocks, replaceText, setMeta,
  type OpResult
} from '../ops/docOps'
import { resolve, quoteTexts, type Anchor } from '../ops/anchors'
import { preflightSource } from '../preflight/source'
import type { FigureStatus, Issue } from '../preflight/rules'
import type { Author, Comment, Sidecar, Suggestion, Thread } from '../review/sidecar'
import { blockAnchor, locateBlock, ownText, previewOf, suggestEdit, suggestFromDiff } from './suggest'

/** A tool failed in a way the agent can fix; the message says what to do next. */
export class ToolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ToolError'
  }
}

export interface ToolContext {
  /** What the Agents switch decided for a write tool: apply it, or make suggestions. */
  gate: 'run' | 'suggest'
  author: Author
  runId?: string
  now: string
  newId: () => string
  /** Checks a figure path (relative to the document) on disk; main provides it. */
  figures?: (path: string) => FigureStatus
}

export interface ToolOutcome {
  result: unknown
  /** The change to put in the document (gate 'run'). */
  op?: OpResult
  /** The sidecar to write, when it changed. */
  sidecar?: Sidecar
  /** Suggestions that were made (gate 'suggest', and suggest_edit). */
  suggestions?: Suggestion[]
}

type Args = Record<string, unknown>

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const anchorArg = (v: unknown): Anchor => v as Anchor
const optAnchor = (v: unknown): Anchor | null => (v === undefined || v === null ? null : anchorArg(v))

// ---------------------------------------------------------------- reads

function words(s: string): number {
  return (s.match(/\S+/g) ?? []).length
}

/** The bold words a paragraph starts with, without the closing full stop: its lead-in title. */
function leadIn(b: Block): string | undefined {
  if (b.type !== 'para') return undefined
  let t = ''
  for (const run of b.text) {
    if (!run.marks?.includes('bold')) break
    t += run.text
  }
  t = t.trim().replace(/\.$/, '')
  return t || undefined
}

interface OutlineItem {
  id: string
  kind: 'paragraph' | 'table' | 'figure'
  label?: string
  lead?: string
  words?: number
  caption?: string
}

interface OutlineSection { id: string; label?: string; title: string; items: OutlineItem[] }
interface OutlinePart {
  id: string | null
  kind: 'front' | 'chapter' | 'appendix' | 'body'
  label: string
  title: string
  items: OutlineItem[]
  sections: OutlineSection[]
  issues: { errors: number; warnings: number }
}

/** Front parts and parts, their sections, the labeled paragraphs, tables and figures, and the issue counts per part. */
export function outlineOf(doc: PressDoc, issues: Issue[]): { title: string; style: string; words: number; parts: OutlinePart[] } {
  const labels = blockLabels(doc)
  const parts: OutlinePart[] = []
  const partOf = new Map<string, OutlinePart>()
  let part: OutlinePart | null = null
  let section: OutlineSection | null = null
  let total = 0
  const start = (p: OutlinePart): void => {
    parts.push(p)
    part = p
    section = null
  }
  for (const b of doc.blocks) {
    if (b.type === 'front') start({ id: b.id, kind: 'front', label: b.which, title: b.which, items: [], sections: [], issues: { errors: 0, warnings: 0 } })
    else if (b.type === 'part') {
      const label = labels.get(b.id) ?? `${b.kind === 'chapter' ? 'Chapter' : 'Appendix'} ${b.num}`
      start({ id: b.id, kind: b.kind, label, title: b.title, items: [], sections: [], issues: { errors: 0, warnings: 0 } })
    } else if (!part) start({ id: null, kind: 'body', label: '', title: '', items: [], sections: [], issues: { errors: 0, warnings: 0 } })
    const p: OutlinePart = part!
    partOf.set(b.id, p)
    if (b.type === 'band') {
      section = { id: b.id, ...(labels.get(b.id) ? { label: labels.get(b.id) } : {}), title: plainText(b.title), items: [] }
      p.sections.push(section)
      continue
    }
    const into = (section as OutlineSection | null)?.items ?? p.items
    if (b.type === 'para') {
      const w = words(plainText(b.text))
      total += w
      if (b.numbered || labels.has(b.id)) into.push({ id: b.id, kind: 'paragraph', ...(labels.get(b.id) ? { label: labels.get(b.id) } : {}), ...(leadIn(b) ? { lead: leadIn(b) } : {}), words: w })
    } else if (b.type === 'table') {
      into.push({ id: b.id, kind: 'table', ...(labels.get(b.id) ? { label: labels.get(b.id) } : {}), ...(b.caption ? { caption: plainText(b.caption.text) } : {}) })
    } else if (b.type === 'figure') {
      into.push({ id: b.id, kind: 'figure', ...(labels.get(b.id) ? { label: labels.get(b.id) } : {}), caption: plainText(b.caption.text) })
    }
  }
  for (const i of issues) {
    const p = partOf.get(i.at.id)
    if (!p) continue
    if (i.severity === 'error') p.issues.errors++
    else if (i.severity === 'warning') p.issues.warnings++
  }
  const style = styleForDoc(doc)
  return { title: getMeta(doc, 'title') ?? '', style: style.id, words: total, parts }
}

const toLf = (s: string): string => s.replace(/\r\n/g, '\n')

/** TG Markdown of the whole document or of the range from..to, with each block's id in front of it when asked. */
export function readDocument(doc: PressDoc, from: Anchor | null, to: Anchor | null, withIds: boolean): string {
  let i = 0
  let j = doc.blocks.length - 1
  if (from !== null) {
    const r = resolve(doc, from)
    if ('error' in r) throw new ToolError(r.error)
    i = r.index
  }
  if (to !== null) {
    const r = resolve(doc, to)
    if ('error' in r) throw new ToolError(r.error)
    j = r.index
  }
  if (j < i) throw new ToolError('"to" comes before "from"; give the range in document order.')
  const whole = from === null && to === null
  if (whole && !withIds) return toLf(serializeTg(doc))
  const body = withIds
    ? doc.blocks.slice(i, j + 1).map((b) => `<!-- id: ${b.id} -->\n${toLf(blocksToMarkdown([b]))}`).join('\n\n')
    : toLf(blocksToMarkdown(doc.blocks.slice(i, j + 1)))
  if (from === null && doc.metaSrc !== null) return `${toLf(doc.metaSrc)}\n\n${body}`
  return body
}

/** Where a block is, for a person: its label, or the label it follows. */
function placeOf(doc: PressDoc, labels: Map<string, string>, index: number): string | undefined {
  for (let k = index; k >= 0; k--) {
    const l = labels.get(doc.blocks[k].id)
    if (l) return k === index ? l : `after ${l}`
  }
  return undefined
}

export function findText(doc: PressDoc, query: string, regex: boolean, limit: number): { matches: { id: string; label?: string; snippet: string }[]; total: number } {
  if (!query) throw new ToolError('Give some text to find.')
  let re: RegExp
  try {
    re = regex ? new RegExp(query, 'gi') : new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
  } catch {
    throw new ToolError(`"${query}" is not a valid regular expression.`)
  }
  const labels = blockLabels(doc)
  const matches: { id: string; label?: string; snippet: string }[] = []
  let total = 0
  doc.blocks.forEach((b, i) => {
    for (const t of quoteTexts(b)) {
      for (const m of t.matchAll(re)) {
        if (m[0] === '') continue
        total++
        if (matches.length >= limit) continue
        const at = m.index ?? 0
        const snippet = `${at > 40 ? '…' : ''}${t.slice(Math.max(0, at - 40), at + m[0].length + 40)}${at + m[0].length + 40 < t.length ? '…' : ''}`
        const label = placeOf(doc, labels, i)
        matches.push({ id: b.id, ...(label ? { label } : {}), snippet })
      }
    }
  })
  return { matches, total }
}

export function preflightOf(doc: PressDoc, ctx: ToolContext): { errors: number; warnings: number; issues: Issue[] } {
  const r = preflightSource(doc, { figures: ctx.figures })
  return { errors: r.errors, warnings: r.warnings, issues: r.issues.filter((i) => i.severity !== 'info') }
}

export function commentsOf(doc: PressDoc, sidecar: Sidecar, openOnly: boolean): unknown {
  const labels = blockLabels(doc)
  const where = (q: { quote: string; label?: string }): string | undefined => {
    const i = locateBlock(doc, q as never)
    return i === null ? q.label : labels.get(doc.blocks[i].id) ?? q.label
  }
  const threads = sidecar.threads
    .filter((t) => !openOnly || !t.resolved)
    .map((t) => ({
      id: t.id,
      resolved: !!t.resolved,
      ...('document' in t.anchor ? { document: true } : { label: where(t.anchor), quote: t.anchor.quote }),
      comments: t.comments.filter((c) => !c.deleted).map((c) => ({ author: c.author.name, text: c.text, at: c.createdAt }))
    }))
  const suggestions = sidecar.suggestions
    .filter((s) => !openOnly || s.status === 'open')
    .map((s) => ({
      id: s.id,
      kind: s.kind,
      status: s.status,
      author: s.author.name,
      label: where(s.anchor),
      quote: s.anchor.quote,
      markdown: s.markdown,
      ...(s.note ? { note: s.note } : {}),
      at: s.createdAt
    }))
  return { threads, suggestions }
}

// ---------------------------------------------------------------- writes

/** The op a write tool stands for, or null for a tool that is not an op on the document. */
export function writeOp(name: string, a: Args): ((doc: PressDoc) => OpResult) | null {
  switch (name) {
    case 'insert_markdown':
      return (d) => insertMarkdown(d, anchorArg(a.at), a.where as 'before' | 'after', str(a.markdown))
    case 'replace_blocks':
      return (d) => replaceBlocks(d, anchorArg(a.from), optAnchor(a.to), str(a.markdown))
    case 'replace_text':
      return (d) => replaceText(d, str(a.find), str(a.replace), { ...(a.within !== undefined ? { within: anchorArg(a.within) } : {}), all: a.all === true })
    case 'delete_blocks':
      return (d) => deleteBlocks(d, anchorArg(a.from), optAnchor(a.to))
    case 'move_blocks':
      return (d) => moveBlocks(d, anchorArg(a.from), optAnchor(a.to), anchorArg(a.target), a.where as 'before' | 'after')
    case 'set_meta':
      return (d) => setMeta(d, a.fields as Record<string, string | null>)
    case 'insert_figure':
      return (d) =>
        insertFigure(d, anchorArg(a.at), a.where as 'before' | 'after', {
          path: str(a.image_path),
          caption: str(a.caption),
          ...(typeof a.width === 'number' ? { width: Math.round(a.width) } : {})
        })
    case 'insert_table':
      return (d) =>
        insertTable(d, anchorArg(a.at), a.where as 'before' | 'after', {
          rows: a.rows as string[][],
          ...(Array.isArray(a.widths) ? { widths: a.widths as number[] } : {}),
          ...(typeof a.caption === 'string' ? { caption: a.caption } : {})
        })
    case 'renumber':
      return (d) => renumberOp(d)
    default:
      return null
  }
}

/** What a write tool returns: the effect, so the agent does not have to read the document again. */
export function writeResult(r: OpResult, ctx: ToolContext): Record<string, unknown> {
  const labels = blockLabels(r.doc)
  const added: Record<string, string> = {}
  for (const id of r.added) {
    const l = labels.get(id)
    if (l) added[id] = l
  }
  const pre = preflightSource(r.doc, { figures: ctx.figures })
  return {
    ok: true,
    changed: r.changed,
    added: r.added,
    removed: r.removed,
    renumbered: Object.fromEntries(r.renumbered),
    ...(Object.keys(added).length ? { labels: added } : {}),
    preflight: { errors: pre.errors, warnings: pre.warnings }
  }
}

// ---------------------------------------------------------------- review

const MENTION = /(?:^|\s)@([A-Za-z0-9._-]+)/g

function mentionsIn(text: string): string[] {
  // A mention at the end of a sentence ("ask @sam.") does not take the full stop with it.
  return [...new Set([...text.matchAll(MENTION)].map((m) => m[1].replace(/[._-]+$/, '')).filter(Boolean))]
}

function findThread(sidecar: Sidecar, id: string): Thread {
  const t = sidecar.threads.find((x) => x.id === id)
  if (!t) {
    const known = sidecar.threads.map((x) => x.id)
    throw new ToolError(`There is no thread ${id}.${known.length ? ` The threads are ${known.slice(0, 8).join(', ')}.` : ' This document has no threads yet.'}`)
  }
  return t
}

function reviewTool(name: string, a: Args, doc: PressDoc, sidecar: Sidecar, ctx: ToolContext): ToolOutcome {
  const next: Sidecar = { ...sidecar, threads: sidecar.threads.map((t) => ({ ...t })), suggestions: [...sidecar.suggestions] }
  const comment = (text: string): Comment => ({ id: `c_${ctx.newId()}`, author: ctx.author, text, createdAt: ctx.now, mentions: mentionsIn(text) })
  switch (name) {
    case 'add_comment': {
      const r = resolve(doc, anchorArg(a.at))
      if ('error' in r) throw new ToolError(r.error)
      const text = ownText(doc.blocks[r.index])
      const q = typeof a.at === 'object' && a.at !== null && 'quote' in a.at ? str((a.at as { quote: unknown }).quote) : ''
      const pos = q ? text.indexOf(q) : -1
      const anchor =
        pos >= 0
          ? { quote: q, prefix: text.slice(Math.max(0, pos - 32), pos), suffix: text.slice(pos + q.length, pos + q.length + 32), ...(blockAnchor(doc, r.index).label ? { label: blockAnchor(doc, r.index).label } : {}) }
          : blockAnchor(doc, r.index)
      const t: Thread = { id: `t_${ctx.newId()}`, anchor, comments: [comment(str(a.text))] }
      next.threads.push(t)
      return { result: { ok: true, thread: t.id }, sidecar: next }
    }
    case 'reply': {
      const t = findThread(next, str(a.thread))
      next.threads = next.threads.map((x) => (x.id === t.id ? { ...x, comments: [...x.comments, comment(str(a.text))] } : x))
      return { result: { ok: true, thread: t.id }, sidecar: next }
    }
    case 'resolve_thread': {
      const t = findThread(next, str(a.thread))
      next.threads = next.threads.map((x) => (x.id === t.id ? { ...x, resolved: { by: ctx.author, at: ctx.now } } : x))
      return { result: { ok: true, thread: t.id }, sidecar: next }
    }
    default: {
      const s = suggestEdit(
        doc,
        { at: anchorArg(a.at), kind: a.kind as Suggestion['kind'], markdown: str(a.markdown), ...(typeof a.note === 'string' ? { note: a.note } : {}) },
        { author: ctx.author, runId: ctx.runId, now: ctx.now, newId: ctx.newId }
      )
      next.suggestions.push(s)
      return { result: { suggested: true, suggestions: [s.id], preview: previewOf([s]) }, sidecar: next, suggestions: [s] }
    }
  }
}

// ---------------------------------------------------------------- the dispatcher

const DOC_READS = new Set(['get_outline', 'read_document', 'find', 'preflight', 'get_comments'])
const REVIEW = new Set(['add_comment', 'reply', 'resolve_thread', 'suggest_edit'])

/** True for the tools runDocTool handles (the others need files, windows or the renderer). */
export function isDocTool(name: string): boolean {
  return DOC_READS.has(name) || REVIEW.has(name) || writeOp(name, {}) !== null
}

/**
 * Runs one document tool. `ctx.gate` says what the Agents switch decided for a write: 'run' returns the op to
 * apply, 'suggest' returns suggestions and leaves the document alone. Throws ToolError or OpError with one plain
 * sentence on a mistake.
 */
export function runDocTool(name: string, a: Args, doc: PressDoc, sidecar: Sidecar, ctx: ToolContext): ToolOutcome {
  switch (name) {
    case 'get_outline':
      return { result: outlineOf(doc, preflightOf(doc, ctx).issues) }
    case 'read_document':
      return { result: readDocument(doc, optAnchor(a.from), optAnchor(a.to), a.with_ids === true) }
    case 'find':
      return { result: findText(doc, str(a.query), a.regex === true, typeof a.limit === 'number' ? a.limit : 20) }
    case 'preflight':
      return { result: preflightOf(doc, ctx) }
    case 'get_comments':
      return { result: commentsOf(doc, sidecar, a.open_only === true) }
  }
  if (REVIEW.has(name)) return reviewTool(name, a, doc, sidecar, ctx)
  const op = writeOp(name, a)
  if (!op) throw new ToolError(`${name} is not a document tool.`)
  if (ctx.gate === 'suggest') {
    if (name === 'set_meta') {
      throw new ToolError("Front matter can't be suggested. Ask the user to switch Agents to Edit, or to change the front matter themselves.")
    }
    const r = op(doc)
    const suggestions = suggestFromDiff(doc, r.doc, { author: ctx.author, runId: ctx.runId, now: ctx.now, newId: ctx.newId })
    const next: Sidecar = { ...sidecar, suggestions: [...sidecar.suggestions, ...suggestions] }
    return {
      result: {
        suggested: true,
        suggestions: suggestions.map((s) => s.id),
        preview: previewOf(suggestions),
        ...(name === 'renumber' ? { note: 'Numbers are worked out from the structure, so there is nothing to suggest.' } : {})
      },
      ...(suggestions.length ? { sidecar: next } : {}),
      suggestions
    }
  }
  const r = op(doc)
  return { result: writeResult(r, ctx), op: r }
}

export { OpError }
