/**
 * Review state of each open document: its threads (as read from the sidecar), the comment drafts that are not saved
 * anywhere, where each thread is in the text now, and what the Comments panel shows. Suggestions are not kept here:
 * agents write them and the Suggestions list reads them from main.
 *
 * - Threads are written to the sidecar on every save and 1 s after they change. Main applies them to the file through
 *   the same writer as the agents, replacing only the threads, so suggestions, figure sources and anything else in it
 *   stay. A draft is never written (#39).
 * - A tool call from an AI app on an open document works on these threads (the executor passes them in and takes
 *   the result back with `adoptThreads`), so a comment is never lost between the window and the file.
 * - Where a thread is in the text is worked out again after every change to the document, once the typing pauses, and
 *   on every change to the threads (`locateThreads`, src/shared/review/quote.ts). A thread whose words are gone is
 *   detached: kept, listed under Detached, and attached again to a new selection.
 */
import { produce } from 'immer'
import { create } from 'zustand'
import type { Located } from '@shared/review/quote'
import { refreshAnchor } from '@shared/review/quote'
import {
  discardDraft, dropDraftsFor, emptyReview, persisted, postDraft, setDraftText, startEditDraft, startReplyDraft, startThreadDraft, threadLink,
  type Draft, type ReviewState
} from '@shared/review/drafts'
import type { Author, QuoteAnchor, Thread } from '@shared/review/sidecar'
import { addThread, deleteComment, locateThreads, mentionTargets, reattachThread, reopenThread, resolveThread, type Mentionable } from '@shared/review/threads'
import { locatedRange, selectionAnchor, setCommentMarks, setCommentPick, type CommentMark } from '../editor/decorations/comments'
import { currentDoc, onDocEvents, session, useDocs } from './documents'
import { notify } from './notices'
import { useSettings } from './settings'

export type Where = Located | 'document' | null

export interface DocReview extends ReviewState {
  /** Whether the sidecar has been read (a new document has nothing to read). */
  loaded: boolean
  /** Where each thread is in the text now; null is detached. */
  where: Record<string, Where>
  /** A number that sorts the threads in the order of their words in the document. */
  order: Record<string, number>
}

export type Filter = 'open' | 'mine' | 'mentions' | 'agents' | 'resolved'

interface ReviewStore {
  docs: Record<string, DocReview>
  /** The thread the panel and the editor have picked. */
  selected: string | null
  /** The Comments panel beside the editor is shown. */
  panelOpen: boolean
  filter: Filter
  /** Set to a draft's id when the panel should put the caret in its box. */
  focusDraft: string | null
}

export const useReview = create<ReviewStore>(() => ({ docs: {}, selected: null, panelOpen: false, filter: 'open', focusDraft: null }))

const blank = (): DocReview => ({ ...emptyReview(), loaded: false, where: {}, order: {} })

export const reviewOf = (id: string | null | undefined): DocReview | undefined => (id ? useReview.getState().docs[id] : undefined)

/** The person who writes comments here: the profile. */
export function me(): Author {
  const p = useSettings.getState().settings.profile
  return { id: p.clientId || 'press-user', name: p.name.trim() || 'LeafWorks user', color: p.color, kind: 'person' }
}

/** Who a comment can mention in this document: you, the sidecar's authors, and the agents. */
export function mentionables(id: string): Mentionable[] {
  return mentionTargets(me(), reviewOf(id) ?? emptyReview())
}

// ---------------------------------------------------------------- changing a document's review

function set(id: string, fn: (r: DocReview) => void): void {
  useReview.setState((s) => ({ docs: { ...s.docs, [id]: produce(s.docs[id] ?? blank(), fn) } }))
}

/** After the threads or drafts changed: draw them again and write the sidecar soon. */
function changed(id: string, opts: { write?: boolean } = {}): void {
  relocateNow(id)
  if (opts.write !== false) scheduleWrite(id)
}

// ---------------------------------------------------------------- the sidecar

const WRITE_DELAY = 1000
const writeTimers = new Map<string, ReturnType<typeof setTimeout>>()
const writing = new Set<Promise<unknown>>()
const told = new Set<string>()

function scheduleWrite(id: string): void {
  const t = writeTimers.get(id)
  if (t) clearTimeout(t)
  writeTimers.set(id, setTimeout(() => void writeNow(id), WRITE_DELAY))
}

async function writeNow(id: string): Promise<void> {
  const t = writeTimers.get(id)
  if (t) clearTimeout(t)
  writeTimers.delete(id)
  const path = session(id)?.path
  const r = reviewOf(id)
  if (!path || !r) return
  const job = window.press.review.writeThreads(path, persisted(r).threads).then(
    () => undefined,
    (e: unknown) => {
      if (told.has(path)) return
      told.add(path)
      notify('error', e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    }
  )
  writing.add(job)
  await job
  writing.delete(job)
}

/** Writes every sidecar that is waiting, and waits for the writes in flight. Tests and quitting use it. */
export async function flushReviewWrites(): Promise<void> {
  await Promise.all([...writeTimers.keys()].map((id) => writeNow(id)))
  await Promise.all([...writing])
}

async function load(id: string): Promise<void> {
  const path = session(id)?.path
  if (!path) {
    set(id, (r) => void (r.loaded = true))
    return
  }
  try {
    const got = await window.press.review.read(path)
    set(id, (r) => {
      r.threads = got.threads
      r.loaded = true
    })
    if (got.warnings.length) notify('warn', `${got.warnings[0]} The other comments were kept.`)
  } catch {
    set(id, (r) => void (r.loaded = true))
  }
  changed(id, { write: false })
}

// ---------------------------------------------------------------- where the threads are

const RELOCATE_DELAY = 150
const relocateTimers = new Map<string, ReturnType<typeof setTimeout>>()

function scheduleRelocate(id: string): void {
  const r = reviewOf(id)
  if (!r || (!r.threads.length && !r.drafts.length)) return
  const t = relocateTimers.get(id)
  if (t) clearTimeout(t)
  relocateTimers.set(id, setTimeout(() => relocateNow(id), RELOCATE_DELAY))
}

function relocateNow(id: string): void {
  const t = relocateTimers.get(id)
  if (t) clearTimeout(t)
  relocateTimers.delete(id)
  const r = reviewOf(id)
  const s = session(id)
  const doc = currentDoc(id)
  if (!r || !s || !doc) return
  const where = locateThreads(doc, r.threads)
  const map: Record<string, Where> = {}
  const order: Record<string, number> = {}
  const index = new Map(doc.blocks.map((b, i) => [b.id, i]))
  r.threads.forEach((th, i) => {
    const w = where[i]
    map[th.id] = w
    order[th.id] = w && w !== 'document' ? (index.get(w.blockId) ?? 0) * 1e6 + w.from : -1
  })
  const same = Object.keys(map).length === Object.keys(r.where).length && Object.entries(map).every(([k, v]) => JSON.stringify(r.where[k]) === JSON.stringify(v) && r.order[k] === order[k])
  if (!same) {
    set(id, (d) => {
      d.where = map
      d.order = order
    })
  }
  pushMarks(id, map)
}

function pushMarks(id: string, where: Record<string, Where>): void {
  const s = session(id)
  const r = reviewOf(id)
  if (!s || !r || !s.editor.view) return
  const selected = useReview.getState().selected
  const marks: CommentMark[] = []
  for (const th of r.threads) {
    const w = where[th.id]
    if (th.resolved || !w || w === 'document') continue
    const range = locatedRange(s.editor.state.doc, w)
    if (range) marks.push({ id: th.id, ...range, kind: th.id === selected ? 'selected' : 'open' })
  }
  // The words a comment being written is about.
  const doc = currentDoc(id)
  for (const d of r.drafts) {
    if (d.kind !== 'thread' || 'document' in d.anchor || !doc) continue
    const w = locateThreads(doc, [{ id: d.id, anchor: d.anchor, comments: [] }])[0]
    const range = w && w !== 'document' ? locatedRange(s.editor.state.doc, w) : null
    if (range) marks.push({ id: 'draft', ...range, kind: 'draft' })
  }
  setCommentMarks(s.editor, marks)
}

// ---------------------------------------------------------------- what the writer does

function focusedId(): string | null {
  return useDocs.getState().focused
}

/** Opens the Comments panel beside the editor. */
export function showPanel(open = true): void {
  useReview.setState({ panelOpen: open })
}

/** Ctrl+Alt+M: starts a comment on the selected words. The comment is a draft until it is posted. */
export function addComment(): boolean {
  const id = focusedId()
  const s = session(id)
  if (!id || !s) return false
  const got = selectionAnchor(s.editor)
  if ('error' in got) {
    notify('info', got.error)
    return false
  }
  let draft: Draft | null = null
  set(id, (r) => void (draft = startThreadDraft(r, got.anchor)))
  useReview.setState({ panelOpen: true, filter: 'open', focusDraft: (draft as Draft | null)?.id ?? null })
  changed(id, { write: false })
  return true
}

export function startReply(id: string, threadId: string): void {
  let draft: Draft | null = null
  set(id, (r) => void (draft = startReplyDraft(r, threadId)))
  useReview.setState({ selected: threadId, focusDraft: (draft as Draft | null)?.id ?? null })
}

export function startEdit(id: string, threadId: string, commentId: string): void {
  let draft: Draft | null = null
  set(id, (r) => void (draft = startEditDraft(r, threadId, commentId)))
  useReview.setState({ focusDraft: (draft as Draft | null)?.id ?? null })
}

export function typeDraft(id: string, draftId: string, text: string): void {
  set(id, (r) => void setDraftText(r, draftId, text))
}

export function dropDraft(id: string, draftId: string): void {
  set(id, (r) => void discardDraft(r, draftId))
  changed(id, { write: false })
}

export interface PostedComment {
  docId: string
  threadId: string
  commentId: string
}

let onPosted: ((p: PostedComment) => void) | null = null

/** Calls `fn` after a new comment (a thread or a reply, not an edit) is posted. @mention runs of the Agent panel use it. */
export function onCommentPosted(fn: (p: PostedComment) => void): void {
  onPosted = fn
}

/** Post: the draft becomes a comment, and the sidecar is written soon. Returns the thread's id. */
export function post(id: string, draftId: string): string | null {
  const known = mentionables(id)
  const kind = reviewOf(id)?.drafts.find((d) => d.id === draftId)?.kind
  let threadId: string | null = null
  let commentId: string | null = null
  set(id, (r) => {
    const posted = postDraft(r, draftId, me(), known)
    threadId = posted?.thread.id ?? null
    commentId = posted?.comment.id ?? null
  })
  if (threadId === null) return null
  useReview.setState({ selected: threadId, focusDraft: null })
  changed(id)
  if (kind !== 'edit' && commentId !== null) onPosted?.({ docId: id, threadId, commentId })
  return threadId
}

/**
 * Adds comments made by a tool rather than typed in the box (Convert's "condense harder" notes): one thread for each
 * anchor, posted in the profile's name. They are written to the sidecar like any thread, on the first save for a
 * document that has no file yet. Returns how many were added.
 */
export function addComments(id: string, items: { anchor: QuoteAnchor; text: string }[]): number {
  if (!items.length || !session(id)) return 0
  const known = mentionables(id)
  const author = me()
  set(id, (r) => {
    for (const it of items) addThread(r, it.anchor, author, it.text, known)
  })
  changed(id)
  return items.length
}

/** Writes this document's waiting threads to the sidecar now. */
export function writeThreadsNow(id: string): Promise<void> {
  return writeNow(id)
}

/** The threads an AI app's tool call works on: the window's own, saved or not. Null when they are not read yet. */
export function liveThreads(id: string): Thread[] | null {
  const r = reviewOf(id)
  return r?.loaded ? r.threads : null
}

/** Takes the threads a tool call produced (a comment or reply by an agent). Main writes them; nothing is written from here. */
export function adoptThreads(id: string, threads: Thread[]): void {
  const r = reviewOf(id)
  if (!r?.loaded || JSON.stringify(r.threads) === JSON.stringify(threads)) return
  set(id, (d) => void (d.threads = threads))
  changed(id, { write: false })
}

export function deleteOwn(id: string, threadId: string, commentId: string): void {
  set(id, (r) => {
    deleteComment(r, threadId, commentId, me().id)
    if (!r.threads.some((t) => t.id === threadId)) dropDraftsFor(r, threadId)
  })
  changed(id)
}

export function resolve(id: string, threadId: string, done: boolean): void {
  set(id, (r) => void (done ? resolveThread(r, threadId, me()) : reopenThread(r, threadId)))
  changed(id)
}

/** Attaches a detached thread to the words now selected in the editor. */
export function reattach(id: string, threadId: string): boolean {
  const s = session(id)
  if (!s) return false
  const got = selectionAnchor(s.editor)
  if ('error' in got) {
    notify('info', 'Select the new words for this comment first, then attach it.')
    return false
  }
  set(id, (r) => void reattachThread(r, threadId, got.anchor))
  changed(id)
  return true
}

export async function copyLink(id: string, threadId: string): Promise<void> {
  const path = session(id)?.path
  if (!path) {
    notify('info', 'Save the document first: a link names its file.')
    return
  }
  await window.press.pdf.copyText(threadLink(path, threadId))
  notify('ok', 'Copied the link to this comment.')
}

/** Picks a thread: its words are marked in the editor. */
export function selectThread(threadId: string | null): void {
  useReview.setState({ selected: threadId })
  const id = focusedId()
  if (id) relocateNow(id)
}

/** Selects a thread's words in the editor and scrolls to them. */
export function revealThread(threadId: string): void {
  const id = focusedId()
  const s = session(id)
  const r = reviewOf(id)
  if (!id || !s || !r) return
  selectThread(threadId)
  const w = r.where[threadId]
  if (!w || w === 'document') return
  const range = locatedRange(s.editor.state.doc, w)
  if (!range) return
  s.editor.chain().setTextSelection(range).run()
  const el = s.editor.view.nodeDOM(s.editor.state.doc.resolve(range.from).before(1)) as HTMLElement | null
  el?.scrollIntoView({ block: 'center' })
}

/** The threads the panel lists for a filter, open ones first in document order, detached ones last. */
export function visibleThreads(r: DocReview, filter: Filter, myId: string): { shown: string[]; detached: string[]; counts: Record<Filter, number> } {
  const live = (t: DocReview['threads'][number]): boolean => t.comments.some((c) => !c.deleted)
  const agentsIn = (t: DocReview['threads'][number]): boolean => t.comments.some((c) => c.author.kind === 'agent' || c.mentions.some((m) => m === 'claude' || m === 'codex'))
  const mentionsMe = (t: DocReview['threads'][number]): boolean => t.comments.some((c) => !c.deleted && c.mentions.includes(myId))
  const match: Record<Filter, (t: DocReview['threads'][number]) => boolean> = {
    open: (t) => !t.resolved,
    mine: (t) => !t.resolved && t.comments[0]?.author.id === myId,
    mentions: (t) => !t.resolved && mentionsMe(t),
    agents: (t) => !t.resolved && agentsIn(t),
    resolved: (t) => !!t.resolved
  }
  const threads = r.threads.filter(live)
  const counts = Object.fromEntries((Object.keys(match) as Filter[]).map((f) => [f, threads.filter(match[f]).length])) as Record<Filter, number>
  const chosen = threads.filter(match[filter]).sort((a, b) => (r.order[a.id] ?? 0) - (r.order[b.id] ?? 0))
  const detached = chosen.filter((t) => r.where[t.id] === null).map((t) => t.id)
  const shown = chosen.filter((t) => r.where[t.id] !== null).map((t) => t.id)
  return { shown, detached, counts }
}

// ---------------------------------------------------------------- following the documents

let installed = false

export function installReview(): void {
  if (installed) return
  installed = true
  setCommentPick((threadId) => {
    useReview.setState({ selected: threadId, panelOpen: true })
    const id = focusedId()
    if (id) relocateNow(id)
  })
  onDocEvents({
    open: (id) => {
      set(id, () => undefined)
      void load(id)
    },
    change: (id) => scheduleRelocate(id),
    save: (id) => {
      void saveReview(id)
    },
    reload: (id) => {
      // The file changed on disk: the sidecar may have too (a pull brings both). Anything not yet written is written first.
      if (writeTimers.has(id)) void writeNow(id).then(() => load(id))
      else void load(id)
    },
    close: (id) => {
      void writeNow(id).then(() => {
        useReview.setState((s) => {
          const docs = { ...s.docs }
          delete docs[id]
          return { docs }
        })
      })
    }
  })
  // The marks follow the picked thread; the panel's filter and the document in front do not change which are drawn.
  useDocs.subscribe((s, prev) => {
    if (s.focused !== prev.focused && s.focused) relocateNow(s.focused)
  })
}

/** A save: the anchors take their context from the text as it is written, then the sidecar is written at once. */
async function saveReview(id: string): Promise<void> {
  const r = reviewOf(id)
  const doc = currentDoc(id)
  if (r && doc && r.threads.length) {
    const fresh: Record<string, QuoteAnchor | null> = {}
    for (const t of r.threads) if (!('document' in t.anchor)) fresh[t.id] = refreshAnchor(doc, t.anchor)
    const stale = r.threads.some((t) => fresh[t.id] && JSON.stringify(fresh[t.id]) !== JSON.stringify(t.anchor))
    if (stale) {
      set(id, (d) => {
        for (const t of d.threads) {
          const a = fresh[t.id]
          if (a) t.anchor = a
        }
      })
    }
  }
  await writeNow(id)
}
