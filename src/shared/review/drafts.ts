// Comment drafts. Whatever a writer types in the comment box is a draft until Post. A
// draft lives beside the threads in the review state but is never part of what is written to the sidecar, so a
// half-written comment cannot be committed with the document.

import { nowIso, newId } from '../ids'
import { addReply, addThread, editComment, type Mentionable, type ThreadHolder } from './threads'
import type { Author, Comment, QuoteAnchor, Thread } from './sidecar'

export type Draft =
  | { id: string; kind: 'thread'; anchor: QuoteAnchor | { document: true }; text: string }
  | { id: string; kind: 'reply'; threadId: string; text: string }
  | { id: string; kind: 'edit'; threadId: string; commentId: string; text: string }

/** What the window holds for one document: the threads (saved) and the drafts (not saved). Suggestions are not here: agents write them and the Suggestions list reads them. */
export interface ReviewState extends ThreadHolder {
  drafts: Draft[]
}

export function emptyReview(): ReviewState {
  return { threads: [], drafts: [] }
}

/** Starts a comment on some text (or the whole document). Nothing is added to the threads yet. */
export function startThreadDraft(s: ReviewState, anchor: QuoteAnchor | { document: true }, text = ''): Draft {
  const d: Draft = { id: newId('dr_'), kind: 'thread', anchor: { ...anchor }, text }
  s.drafts.push(d)
  return d
}

/** Starts a reply, or returns the reply already being written to that thread. Null when the thread is gone. */
export function startReplyDraft(s: ReviewState, threadId: string): Draft | null {
  if (!s.threads.some((t) => t.id === threadId)) return null
  const open = s.drafts.find((d) => d.kind === 'reply' && d.threadId === threadId)
  if (open) return open
  const d: Draft = { id: newId('dr_'), kind: 'reply', threadId, text: '' }
  s.drafts.push(d)
  return d
}

/** Starts editing a comment: the draft holds its text until Post. Null when the comment is gone or deleted. */
export function startEditDraft(s: ReviewState, threadId: string, commentId: string): Draft | null {
  const c = s.threads.find((t) => t.id === threadId)?.comments.find((x) => x.id === commentId)
  if (!c || c.deleted) return null
  const open = s.drafts.find((d) => d.kind === 'edit' && d.commentId === commentId)
  if (open) return open
  const d: Draft = { id: newId('dr_'), kind: 'edit', threadId, commentId, text: c.text }
  s.drafts.push(d)
  return d
}

export function setDraftText(s: ReviewState, draftId: string, text: string): boolean {
  const d = s.drafts.find((x) => x.id === draftId)
  if (!d) return false
  d.text = text
  return true
}

export function discardDraft(s: ReviewState, draftId: string): boolean {
  const n = s.drafts.length
  s.drafts = s.drafts.filter((d) => d.id !== draftId)
  return s.drafts.length !== n
}

/** Drops the drafts that belong to a thread that is gone (deleted, or its last comment deleted). */
export function dropDraftsFor(s: ReviewState, threadId: string): void {
  s.drafts = s.drafts.filter((d) => d.kind === 'thread' || d.threadId !== threadId)
}

export interface Posted {
  thread: Thread
  comment: Comment
}

/**
 * Posts a draft: the text becomes a comment (a new thread, a reply, or the new text of an edited comment) and the
 * draft is removed. Nothing happens when the text is blank, when the thread is gone, or when an edit is not the
 * author's; the draft stays then so the writer keeps the words.
 */
export function postDraft(s: ReviewState, draftId: string, author: Author, known: Mentionable[], now: string = nowIso()): Posted | null {
  const d = s.drafts.find((x) => x.id === draftId)
  if (!d) return null
  const text = d.text.trim()
  if (!text) return null
  let posted: Posted | null = null
  if (d.kind === 'thread') {
    const thread = addThread(s, d.anchor, author, text, known, now)
    posted = { thread, comment: thread.comments[0] }
  } else if (d.kind === 'reply') {
    const comment = addReply(s, d.threadId, author, text, known, now)
    const thread = s.threads.find((t) => t.id === d.threadId)
    if (comment && thread) posted = { thread, comment }
  } else if (editComment(s, d.threadId, d.commentId, author.id, text, known, now)) {
    const thread = s.threads.find((t) => t.id === d.threadId)
    const comment = thread?.comments.find((c) => c.id === d.commentId)
    if (thread && comment) posted = { thread, comment }
  }
  if (posted) discardDraft(s, draftId)
  return posted
}

/** What the window writes to the sidecar: the threads, never a draft and never the suggestions. */
export function persisted(s: ReviewState): { threads: Thread[] } {
  return { threads: s.threads }
}

/** The link that opens a thread: `leafworks://open?path=...&thread=<id>`. */
export function threadLink(docPath: string, threadId: string): string {
  return `leafworks://open?path=${encodeURIComponent(docPath)}&thread=${encodeURIComponent(threadId)}`
}
