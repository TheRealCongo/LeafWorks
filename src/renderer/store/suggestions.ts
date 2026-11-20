/**
 * The suggestions of each open document: the list from its sidecar, where each open one sits in the text now, the
 * markup switch, and the one picked (hover, Alt+F8). Main writes the sidecar; every decision goes there at once, and
 * the detaching that follows edits goes there 1 s after the edits stop.
 *
 * Accepting applies through the ops as one undo step. An undone accept opens the suggestion again, and a redone one
 * accepts it again: each accept remembers the text before and after it.
 */
import { create } from 'zustand'
import type { EditorView } from '@tiptap/pm/view'
import type { Node as PmNode } from '@tiptap/pm/model'
import type { Suggestion } from '@shared/review/sidecar'
import { OpError } from '@shared/ops/docOps'
import {
  GONE, anchorChanges, applyAll, applySuggestion, matchesFilter, ownText, placeAll, reanchor, stepSuggestion,
  type Placed, type SuggestionChange, type SuggestionFilter
} from '@shared/review/suggestions'
import { goToMark, hidePopover, movePopover, setSuggestionMarks, suggestionHooks, type MarkInfo, type Markup } from '../editor/decorations/suggestions'
import { apply, currentDoc, session, useDocs } from './documents'
import { notify } from './notices'
import { setPage, usePages } from './pages'

export type { Markup }

export const KIND_LABEL: Record<Suggestion['kind'], string> = { text: 'Change words', insert: 'Add', replace: 'Replace', delete: 'Remove' }

interface SuggestionsState {
  /** The sidecar's suggestions, by document id. */
  lists: Record<string, Suggestion[]>
  /** The open ones placed in the text, in document order, by document id. */
  placed: Record<string, Placed[]>
  markup: Markup
  /** The suggestion picked last (hover, Alt+F8, Accept and Reject moving on). */
  current: string | null
  filter: SuggestionFilter
}

export const useSuggestions = create<SuggestionsState>(() => ({ lists: {}, placed: {}, markup: 'all', current: null, filter: { by: 'all' } }))

/** Each document's accepts, newest last, so an undo or redo can follow. */
const accepts = new Map<string, { ids: string[]; before: PmNode; after: PmNode }[]>()
/** Detach and attach changes waiting for the 1 s pause, by document id. */
const pending = new Map<string, ReturnType<typeof setTimeout>>()
const placing = new Map<string, ReturnType<typeof setTimeout>>()
/** The path each list was read from, by document id. */
const loadedFrom = new Map<string, string>()

const live = (s: Suggestion): boolean => s.status === 'open' || s.status === 'detached'

function pathOf(docId: string): string | null {
  return session(docId)?.path ?? null
}

function docOfView(view: EditorView): string | null {
  for (const d of useDocs.getState().docs) if (session(d.id)?.editor.view === view) return d.id
  return null
}

function infoOf(list: Suggestion[]): Record<string, MarkInfo> {
  const out: Record<string, MarkInfo> = {}
  for (const s of list) out[s.id] = { color: s.author.color, author: s.author.name, kind: KIND_LABEL[s.kind], quote: s.anchor.quote, ...(s.note ? { note: s.note } : {}) }
  return out
}

/** Puts the marks for one document in its editor. */
function draw(docId: string): void {
  const s = session(docId)
  if (!s) return
  const st = useSuggestions.getState()
  setSuggestionMarks(s.editor.view, { placed: st.placed[docId] ?? [], info: infoOf(st.lists[docId] ?? []), markup: st.markup, current: st.current })
}

/** Places the document's suggestions in its text again, and notes which lost (or found again) their words. */
export function place(docId: string): void {
  clearTimeout(placing.get(docId))
  placing.delete(docId)
  const doc = currentDoc(docId)
  const list = useSuggestions.getState().lists[docId] ?? []
  if (!doc) return
  followUndo(docId)
  const had = (useSuggestions.getState().placed[docId] ?? []).length > 0
  const { placed } = list.some(live) ? placeAll(doc, list) : { placed: [] as Placed[] }
  useSuggestions.setState((st) => ({ placed: { ...st.placed, [docId]: placed } }))
  if (had || placed.length) draw(docId)
  const changes = anchorChanges(doc, list)
  clearTimeout(pending.get(docId))
  if (changes.length) pending.set(docId, setTimeout(() => void change(docId, changes), 1000))
}

/** An undone accept opens its suggestions again; a redone one accepts them again. */
function followUndo(docId: string): void {
  const recs = accepts.get(docId)
  const s = session(docId)
  if (!recs?.length || !s) return
  const now = s.editor.state.doc
  const list = useSuggestions.getState().lists[docId] ?? []
  const status = (id: string): string | undefined => list.find((x) => x.id === id)?.status
  for (const r of recs) {
    if (now.eq(r.before)) {
      const back = r.ids.filter((id) => status(id) === 'accepted')
      if (back.length) void change(docId, back.map((id) => ({ id, status: 'open' })))
      return
    }
    if (now.eq(r.after)) {
      const again = r.ids.filter((id) => status(id) === 'open')
      if (again.length) void change(docId, again.map((id) => ({ id, status: 'accepted' })))
      return
    }
  }
}

/** Reads the document's suggestions from its sidecar. */
export async function load(docId: string): Promise<void> {
  const path = pathOf(docId)
  if (!path) return
  loadedFrom.set(docId, path)
  const list = await window.press.review.suggestions(path).catch(() => [] as Suggestion[])
  if (!session(docId)) return
  useSuggestions.setState((st) => ({ lists: { ...st.lists, [docId]: list } }))
  place(docId)
}

/** Sends changes to main, which writes the sidecar, and takes the list it returns. */
async function change(docId: string, changes: SuggestionChange[]): Promise<boolean> {
  const path = pathOf(docId)
  if (!path || !changes.length) return false
  try {
    const list = await window.press.review.change(path, changes)
    useSuggestions.setState((st) => ({ lists: { ...st.lists, [docId]: list } }))
    place(docId)
    return true
  } catch (e) {
    notify('error', e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    return false
  }
}

function remember(docId: string, ids: string[], before: PmNode): void {
  const s = session(docId)
  if (!s) return
  const recs = [...(accepts.get(docId) ?? []), { ids, before, after: s.editor.state.doc }].slice(-20)
  accepts.set(docId, recs)
}

/** The next open suggestion after `id` in the document, for Accept and Reject to move on to. */
function nextAfter(docId: string, id: string): string | null {
  const placed = useSuggestions.getState().placed[docId] ?? []
  const k = placed.findIndex((p) => p.id === id)
  const rest = placed.filter((p) => p.id !== id)
  if (!rest.length) return null
  return (k >= 0 && k < rest.length ? rest[k] : rest[0]).id
}

function moveOn(docId: string, next: string | null): void {
  useSuggestions.setState({ current: next })
  draw(docId)
  const view = session(docId)?.editor.view
  if (view) movePopover(view, next)
}

/** Accepts one suggestion: applies it through the ops (one undo step), marks it accepted, moves on to the next. */
export async function accept(docId: string, id: string): Promise<boolean> {
  const s = useSuggestions.getState().lists[docId]?.find((x) => x.id === id)
  const sess = session(docId)
  if (!s || !sess) return false
  if (s.status === 'detached') {
    notify('warn', GONE)
    return false
  }
  if (s.status !== 'open') return false
  const next = nextAfter(docId, id)
  const before = sess.editor.state.doc
  const r = apply(docId, (d) => applySuggestion(d, s))
  if (!r) {
    await change(docId, [{ id, status: 'detached' }])
    return false
  }
  remember(docId, [id], before)
  const ok = await change(docId, [{ id, status: 'accepted' }])
  moveOn(docId, next)
  return ok
}

/** Rejects one suggestion (the text stays as it is) and moves on to the next. */
export async function reject(docId: string, id: string): Promise<boolean> {
  const next = nextAfter(docId, id)
  const ok = await change(docId, [{ id, status: 'rejected' }])
  moveOn(docId, next)
  return ok
}

/** The suggestions the list shows: open and detached ones that match the filter. */
export function shownOf(docId: string): Suggestion[] {
  const st = useSuggestions.getState()
  return (st.lists[docId] ?? []).filter((s) => live(s) && matchesFilter(s, st.filter))
}

/** Accepts every open suggestion in `ids` (default: the ones shown) as one undo step. */
export async function acceptAll(docId: string, ids?: string[]): Promise<number> {
  const sess = session(docId)
  const list = (useSuggestions.getState().lists[docId] ?? []).filter((s) => s.status === 'open' && (ids ? ids.includes(s.id) : shownOf(docId).includes(s)))
  if (!sess || !list.length) return 0
  const before = sess.editor.state.doc
  let out: ReturnType<typeof applyAll> | null = null
  const r = apply(docId, (d) => {
    out = applyAll(d, list)
    if (!out.result) throw new OpError('anchor', GONE)
    return out.result
  })
  const done = out as ReturnType<typeof applyAll> | null
  if (!done) return 0
  const changes: SuggestionChange[] = [...done.failed.map((id) => ({ id, status: 'detached' as const }))]
  if (r) {
    remember(docId, done.accepted, before)
    changes.push(...done.accepted.map((id) => ({ id, status: 'accepted' as const })))
  }
  await change(docId, changes)
  const n = r ? done.accepted.length : 0
  if (n) notify('ok', `Accepted ${n} suggestion${n === 1 ? '' : 's'}.${done.failed.length ? ` ${done.failed.length} could not be applied because another one changed their words; they are listed as detached.` : ''}`)
  moveOn(docId, null)
  return n
}

/** Rejects every open or detached suggestion in `ids` (default: the ones shown) in one write. */
export async function rejectAll(docId: string, ids?: string[]): Promise<number> {
  const list = (useSuggestions.getState().lists[docId] ?? []).filter((s) => live(s) && (ids ? ids.includes(s.id) : shownOf(docId).includes(s)))
  if (!list.length) return 0
  await change(docId, list.map((s) => ({ id: s.id, status: 'rejected' })))
  moveOn(docId, null)
  return list.length
}

/** The open documents' suggestions made by one agent run, with the document each is in. */
export function ofRun(runId: string): { docId: string; s: Suggestion }[] {
  const out: { docId: string; s: Suggestion }[] = []
  for (const [docId, list] of Object.entries(useSuggestions.getState().lists)) for (const s of list) if (s.runId === runId) out.push({ docId, s })
  return out
}

/** Rejects what one agent run suggested and is still open, in every open document. */
export async function rejectRun(runId: string): Promise<number> {
  let n = 0
  const docs = new Set(ofRun(runId).filter((x) => live(x.s)).map((x) => x.docId))
  for (const docId of docs) n += await rejectAll(docId, ofRun(runId).filter((x) => x.docId === docId && live(x.s)).map((x) => x.s.id))
  if (n) notify('ok', `Rejected ${n} suggestion${n === 1 ? '' : 's'} from this run.`)
  return n
}

/** Attaches a detached suggestion to what is selected in the editor now. */
export async function attachToSelection(docId: string, id: string): Promise<boolean> {
  const sess = session(docId)
  const doc = currentDoc(docId)
  const s = useSuggestions.getState().lists[docId]?.find((x) => x.id === id)
  if (!sess || !doc || !s) return false
  const { from, to, $from } = sess.editor.state.selection
  const top = $from.depth > 0 ? $from.node(1) : null
  const index = top ? doc.blocks.findIndex((b) => b.id === top.attrs.id) : -1
  if (index < 0) {
    notify('warn', 'Select the words this suggestion belongs to in the document first.')
    return false
  }
  // The selection as offsets in the block's own text.
  const start = $from.before(1) + 1
  const own = ownText(doc.blocks[index])
  const picked = sess.editor.state.doc.textBetween(from, Math.min(to, $from.after(1) - 1), '')
  const guess = sess.editor.state.doc.textBetween(start, from, '').length
  const at = picked ? (own.slice(guess, guess + picked.length) === picked ? guess : own.indexOf(picked)) : guess
  try {
    const anchor = reanchor(doc, s, index, Math.max(0, at), Math.max(0, at) + picked.length)
    return await change(docId, [{ id, status: 'open', anchor }])
  } catch (e) {
    notify('warn', e instanceof Error ? e.message : String(e))
    return false
  }
}

/** Alt+F8 and Alt+Shift+F8: goes to the next or previous suggestion in Write and shows its popover. */
export function step(dir: 1 | -1): void {
  const docId = useDocs.getState().focused
  const sess = session(docId)
  if (!docId || !sess) return
  const placed = useSuggestions.getState().placed[docId] ?? []
  if (!placed.length) {
    notify('info', 'No open suggestions in this document.')
    return
  }
  const id = stepSuggestion(placed, useSuggestions.getState().current, dir)
  if (!id) return
  setPage('write')
  useSuggestions.setState({ current: id })
  draw(docId)
  goToMark(sess.editor.view, id)
}

export function setMarkup(m: Markup): void {
  useSuggestions.setState({ markup: m })
  for (const d of useDocs.getState().docs) if ((useSuggestions.getState().lists[d.id] ?? []).length) draw(d.id)
}

export function setFilter(f: SuggestionFilter): void {
  useSuggestions.setState({ filter: f })
}

let wired = false

/** Follows the open documents, their sidecars and their editors. Safe to call more than once. */
export function wireSuggestions(): void {
  if (wired) return
  wired = true
  suggestionHooks.changed = (view) => {
    const docId = docOfView(view)
    if (!docId) return
    const list = useSuggestions.getState().lists[docId]
    if (!list?.some(live) && !accepts.get(docId)?.length) return
    clearTimeout(placing.get(docId))
    placing.set(docId, setTimeout(() => place(docId), 250))
  }
  suggestionHooks.accept = (view, id) => {
    const docId = docOfView(view)
    if (docId) void accept(docId, id)
  }
  suggestionHooks.reject = (view, id) => {
    const docId = docOfView(view)
    if (docId) void reject(docId, id)
  }
  suggestionHooks.hover = (view, id) => {
    const docId = docOfView(view)
    if (!docId || useSuggestions.getState().current === id) return
    useSuggestions.setState({ current: id })
  }
  const follow = (): void => {
    const docs = useDocs.getState().docs
    for (const d of docs) {
      const path = pathOf(d.id)
      if (path && loadedFrom.get(d.id) !== path) void load(d.id)
    }
    const open = new Set(docs.map((d) => d.id))
    const gone = Object.keys(useSuggestions.getState().lists).filter((id) => !open.has(id))
    if (gone.length) {
      for (const id of gone) {
        accepts.delete(id)
        loadedFrom.delete(id)
        clearTimeout(pending.get(id))
        clearTimeout(placing.get(id))
      }
      useSuggestions.setState((st) => ({
        lists: Object.fromEntries(Object.entries(st.lists).filter(([id]) => open.has(id))),
        placed: Object.fromEntries(Object.entries(st.placed).filter(([id]) => open.has(id)))
      }))
    }
  }
  useDocs.subscribe((st, prev) => {
    if (st.docs !== prev.docs) follow()
  })
  usePages.subscribe((st, prev) => {
    if (st.page !== prev.page) hidePopover()
  })
  follow()
  window.press.review.onChanged((p) => {
    for (const d of useDocs.getState().docs) if (pathOf(d.id)?.toLowerCase() === p.toLowerCase()) void load(d.id)
  })
}
