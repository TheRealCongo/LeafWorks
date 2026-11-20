// The sidecar: <name>.press.json beside a document (docs/spec/files.md). It holds review threads, suggestions,
// figure sources and the last export settings. The types are the spec's, as written.
// validateSidecar never throws: unknown fields are dropped, bad entries are skipped and listed in the warnings.

export interface Author { id: string; name: string; color: string; kind: 'person' | 'agent' }

/** Text-quote anchor: survives edits made by other programs. prefix/suffix are up to 32 characters each. */
export interface QuoteAnchor { quote: string; prefix: string; suffix: string; label?: string }

export interface Comment { id: string; author: Author; text: string; createdAt: string; editedAt?: string; deleted?: boolean; mentions: string[] }
export interface Thread { id: string; anchor: QuoteAnchor | { document: true }; comments: Comment[]; resolved?: { by: Author; at: string } }

export interface Suggestion {
  id: string
  author: Author
  kind: 'text' | 'insert' | 'replace' | 'delete'
  anchor: QuoteAnchor // for insert: the block after which the new blocks go
  markdown: string // the replacement text (for 'text') or blocks (TG Markdown); '' for delete
  note?: string
  runId?: string // the agent run that made it
  createdAt: string
  status: 'open' | 'accepted' | 'rejected' | 'detached'
  decided?: { by: Author; at: string }
  /** Addition. For 'replace' and 'delete': how many blocks, from the anchored one, the suggestion covers (default 1). */
  span?: number
}

export type FigureSource =
  | { app: 'planner'; workspace?: string; board: string; frame: string }
  | { app: 'studio'; project: string; timeline?: string; timecode: string }

export interface Sidecar {
  format: 'press-sidecar'
  version: 1
  threads: Thread[]
  suggestions: Suggestion[]
  figures: Record<string, FigureSource>
  export?: { style?: string; page?: 'letter' | 'a4'; out?: string; at?: string; bookmarks?: boolean; tagged?: boolean }
}

export function emptySidecar(): Sidecar {
  return { format: 'press-sidecar', version: 1, threads: [], suggestions: [], figures: {} }
}

/** True when there is nothing to keep, so the file is deleted instead of written. */
export function isEmptySidecar(s: Sidecar): boolean {
  return !s.threads.length && !s.suggestions.length && !Object.keys(s.figures).length && !s.export
}

/** `C:\Docs\Guide.md` -> `C:\Docs\Guide.press.json`. Either kind of separator. */
export function sidecarPathFor(docPath: string): string {
  return docPath.replace(/\.md$/i, '') + '.press.json'
}

// ---------------------------------------------------------------- validation

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : null)
const text = (v: unknown): string | null => (typeof v === 'string' ? v : null)

function author(v: unknown): Author | null {
  const o = obj(v)
  if (!o || typeof o.id !== 'string' || typeof o.name !== 'string') return null
  return { id: o.id, name: o.name, color: typeof o.color === 'string' ? o.color : '#8a94a6', kind: o.kind === 'agent' ? 'agent' : 'person' }
}

function quote(v: unknown): QuoteAnchor | null {
  const o = obj(v)
  if (!o || typeof o.quote !== 'string') return null
  const q: QuoteAnchor = { quote: o.quote, prefix: text(o.prefix) ?? '', suffix: text(o.suffix) ?? '' }
  if (typeof o.label === 'string') q.label = o.label
  return q
}

function comment(v: unknown): Comment | null {
  const o = obj(v)
  const a = o && author(o.author)
  if (!o || !a || typeof o.id !== 'string' || typeof o.text !== 'string' || typeof o.createdAt !== 'string') return null
  const c: Comment = {
    id: o.id,
    author: a,
    text: o.text,
    createdAt: o.createdAt,
    mentions: Array.isArray(o.mentions) ? o.mentions.filter((m): m is string => typeof m === 'string') : []
  }
  if (typeof o.editedAt === 'string') c.editedAt = o.editedAt
  if (o.deleted === true) c.deleted = true
  return c
}

function thread(v: unknown): Thread | null {
  const o = obj(v)
  if (!o || typeof o.id !== 'string') return null
  const anchor = obj(o.anchor)?.document === true ? { document: true as const } : quote(o.anchor)
  if (!anchor) return null
  const t: Thread = { id: o.id, anchor, comments: (Array.isArray(o.comments) ? o.comments : []).map(comment).filter((c): c is Comment => c !== null) }
  const r = obj(o.resolved)
  const by = r && author(r.by)
  if (r && by && typeof r.at === 'string') t.resolved = { by, at: r.at }
  return t
}

const KINDS = ['text', 'insert', 'replace', 'delete']
const STATUSES = ['open', 'accepted', 'rejected', 'detached']

function suggestion(v: unknown): Suggestion | null {
  const o = obj(v)
  const a = o && author(o.author)
  const anchor = o && quote(o.anchor)
  if (!o || !a || !anchor || typeof o.id !== 'string' || typeof o.createdAt !== 'string') return null
  if (!KINDS.includes(o.kind as string) || typeof o.markdown !== 'string') return null
  // Keys in the spec's order, so a sidecar read and written again diffs only where something changed.
  const d = obj(o.decided)
  const by = d && author(d.by)
  return {
    id: o.id,
    author: a,
    kind: o.kind as Suggestion['kind'],
    anchor,
    markdown: o.markdown,
    ...(typeof o.note === 'string' ? { note: o.note } : {}),
    ...(typeof o.runId === 'string' ? { runId: o.runId } : {}),
    createdAt: o.createdAt,
    status: STATUSES.includes(o.status as string) ? (o.status as Suggestion['status']) : 'open',
    ...(d && by && typeof d.at === 'string' ? { decided: { by, at: d.at } } : {}),
    ...(typeof o.span === 'number' && Number.isInteger(o.span) && o.span > 1 ? { span: o.span } : {})
  }
}

function figure(v: unknown): FigureSource | null {
  const o = obj(v)
  if (!o) return null
  if (o.app === 'planner' && typeof o.board === 'string' && typeof o.frame === 'string') {
    return { app: 'planner', ...(typeof o.workspace === 'string' ? { workspace: o.workspace } : {}), board: o.board, frame: o.frame }
  }
  if (o.app === 'studio' && typeof o.project === 'string' && typeof o.timecode === 'string') {
    return { app: 'studio', project: o.project, ...(typeof o.timeline === 'string' ? { timeline: o.timeline } : {}), timecode: o.timecode }
  }
  return null
}

function exportSettings(v: unknown): Sidecar['export'] {
  const o = obj(v)
  if (!o) return undefined
  const e: NonNullable<Sidecar['export']> = {}
  if (typeof o.style === 'string') e.style = o.style
  if (o.page === 'letter' || o.page === 'a4') e.page = o.page
  if (typeof o.out === 'string') e.out = o.out
  if (typeof o.at === 'string') e.at = o.at
  if (typeof o.bookmarks === 'boolean') e.bookmarks = o.bookmarks
  if (typeof o.tagged === 'boolean') e.tagged = o.tagged
  return Object.keys(e).length ? e : undefined
}

/** Turns whatever a .press.json holds into a Sidecar. Never throws. */
export function validateSidecar(raw: unknown): { sidecar: Sidecar; warnings: string[] } {
  const warnings: string[] = []
  const o = obj(raw)
  const s = emptySidecar()
  if (!o) {
    if (raw !== undefined && raw !== null) warnings.push('The review file is not a JSON object, so it was read as empty.')
    return { sidecar: s, warnings }
  }
  const keep = <T>(list: unknown, read: (v: unknown) => T | null, what: string): T[] => {
    const out: T[] = []
    for (const item of Array.isArray(list) ? list : []) {
      const r = read(item)
      if (r) out.push(r)
      else warnings.push(`A ${what} in the review file could not be read and was skipped.`)
    }
    return out
  }
  s.threads = keep(o.threads, thread, 'thread')
  s.suggestions = keep(o.suggestions, suggestion, 'suggestion')
  const figs = obj(o.figures)
  for (const [k, v] of Object.entries(figs ?? {})) {
    const f = figure(v)
    if (f) s.figures[k] = f
    else warnings.push(`The source of figure ${k} could not be read and was skipped.`)
  }
  const e = exportSettings(o.export)
  if (e) s.export = e
  return { sidecar: s, warnings }
}

/** Reads the text of a .press.json. A file that is not JSON gives an empty sidecar and a warning. */
export function parseSidecar(src: string): { sidecar: Sidecar; warnings: string[] } {
  try {
    return validateSidecar(JSON.parse(src.replace(/^\uFEFF/, '')))
  } catch {
    return { sidecar: emptySidecar(), warnings: ['The review file is not valid JSON, so it was read as empty.'] }
  }
}

/** Two-space JSON with a final newline and the keys in the spec's order, so diffs stay readable. */
export function serializeSidecar(s: Sidecar): string {
  const out: Record<string, unknown> = { format: s.format, version: s.version, threads: s.threads, suggestions: s.suggestions, figures: s.figures }
  if (s.export) out.export = s.export
  return JSON.stringify(out, null, 2) + '\n'
}

// ---------------------------------------------------------------- writing the review parts

type Ordered = Record<string, unknown>

function orderedAuthor(a: Author): Author {
  return { id: a.id, name: a.name, color: a.color, kind: a.kind }
}

function orderedComment(c: Comment): Comment {
  const o: Ordered = { id: c.id, author: orderedAuthor(c.author), text: c.text, createdAt: c.createdAt }
  if (c.editedAt !== undefined) o.editedAt = c.editedAt
  if (c.deleted) o.deleted = true
  o.mentions = [...c.mentions]
  return o as unknown as Comment
}

function orderedThread(t: Thread): Thread {
  const o: Ordered = { id: t.id, anchor: 'document' in t.anchor ? { document: true } : orderedQuote(t.anchor), comments: t.comments.map(orderedComment) }
  if (t.resolved) o.resolved = { by: orderedAuthor(t.resolved.by), at: t.resolved.at }
  return o as unknown as Thread
}

function orderedQuote(q: QuoteAnchor): QuoteAnchor {
  return { quote: q.quote, prefix: q.prefix, suffix: q.suffix, ...(q.label !== undefined ? { label: q.label } : {}) }
}

function orderedSuggestion(s: Suggestion): Suggestion {
  const o: Ordered = { id: s.id, author: orderedAuthor(s.author), kind: s.kind, anchor: orderedQuote(s.anchor), markdown: s.markdown }
  if (s.note !== undefined) o.note = s.note
  if (s.runId !== undefined) o.runId = s.runId
  o.createdAt = s.createdAt
  o.status = s.status
  if (s.decided) o.decided = { by: orderedAuthor(s.decided.by), at: s.decided.at }
  if (s.span !== undefined) o.span = s.span
  return o as unknown as Suggestion
}

const SPEC_KEYS = ['format', 'version', 'threads', 'suggestions', 'figures', 'alt', 'export']

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/**
 * The text of a sidecar file after `next` replaces what the file holds now. `raw` is the file parsed as plain JSON (null
 * when there is no file). Threads and suggestions are written from `next`. Figures and the export settings are
 * written from `next` only when they differ from what the file holds, so an entry this version cannot read, alt text
 * and any field a later version added stay exactly as they are: Press never drops what another writer put there. Keys
 * follow the spec's order, with two-space indent and a final newline. Null means there is nothing to keep, so the file
 * should be deleted.
 */
export function sidecarAfter(raw: Record<string, unknown> | null, next: Sidecar): string | null {
  const src = raw ?? {}
  const cur = validateSidecar(raw).sidecar
  const figures = same(next.figures, cur.figures) && obj(src.figures) ? obj(src.figures)! : next.figures
  const exportOut = same(next.export, cur.export) && src.export !== undefined ? src.export : next.export
  const alt = obj(src.alt)
  const extra = Object.keys(src).filter((k) => !SPEC_KEYS.includes(k))
  const kept = !!next.threads.length || !!next.suggestions.length || !!Object.keys(figures).length || !!(alt && Object.keys(alt).length) || exportOut !== undefined || !!extra.length
  if (!kept) return null
  const out: Ordered = {
    format: 'press-sidecar',
    version: 1,
    threads: next.threads.map(orderedThread),
    suggestions: next.suggestions.map(orderedSuggestion),
    figures
  }
  if (alt && Object.keys(alt).length) out.alt = alt
  if (exportOut !== undefined) out.export = exportOut
  for (const k of extra) out[k] = src[k]
  return JSON.stringify(out, null, 2) + '\n'
}

/**
 * What a writer that read the sidecar as `before` and produced `after` changes, applied to the sidecar as it is now
 * (`current`). The one way an agent tool's result reaches the file. Threads and suggestions are taken by id: the ones
 * the writer added or changed are applied, the ones it removed are removed, and every other entry stays as `current`
 * has it, so a thread, a decision or a suggestion written meanwhile is never undone. Figures and the export settings
 * are taken whole, and only when the writer changed them.
 */
export function mergeChanges(before: Sidecar, after: Sidecar, current: Sidecar): Sidecar {
  const pick = <T>(b: T, a: T, c: T): T => (same(b, a) ? c : a)
  const out: Sidecar = {
    ...current,
    threads: mergeById(before.threads, after.threads, current.threads),
    suggestions: mergeById(before.suggestions, after.suggestions, current.suggestions),
    figures: pick(before.figures, after.figures, current.figures)
  }
  const exp = pick(before.export, after.export, current.export)
  if (exp === undefined) delete out.export
  else out.export = exp
  return out
}

/** `current` with the entries `after` added or changed against `before` applied, and the ones it dropped removed. */
function mergeById<T extends { id: string }>(before: T[], after: T[], current: T[]): T[] {
  const was = new Map(before.map((x) => [x.id, x]))
  const now = new Map(after.map((x) => [x.id, x]))
  const have = new Set(current.map((x) => x.id))
  const kept = current
    .filter((x) => !(was.has(x.id) && !now.has(x.id)))
    .map((x) => {
      const n = now.get(x.id)
      return n && !same(n, was.get(x.id)) ? n : x
    })
  return [...kept, ...after.filter((x) => !was.has(x.id) && !have.has(x.id))]
}
