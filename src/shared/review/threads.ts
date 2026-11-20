// Ported from RoadWorks src/shared/threads.ts (2.2.5).
// Pure thread operations on a sidecar (or any `{ threads }`), so they work on an Immer draft or a plain object.
// What changed from Planner: a thread is anchored to text (a QuoteAnchor) or to the whole document instead of to a
// board point; `resolved` holds who and when instead of a flag; there are no node pins, and there are functions to
// find where an anchor is now (it may be detached) and to attach it to new text.

import { newId, nowIso } from '../ids'
import type { PressDoc } from '../tg/model'
import { type Located, locateMany } from './quote'
import type { Author, Comment, QuoteAnchor, Thread } from './sidecar'

/** Anything that holds threads: a Sidecar. */
export interface ThreadHolder { threads: Thread[] }

export interface Mentionable {
  id: string
  name: string
  kind: 'person' | 'agent'
}

/** The agents a comment can @mention. */
export const AGENT_MENTIONS: Mentionable[] = [
  { id: 'claude', name: 'claude', kind: 'agent' },
  { id: 'codex', name: 'codex', kind: 'agent' }
]

const QUOTED_MENTION = /@"([^"]+)"/g
const PLAIN_MENTION = /@([A-Za-z0-9_-]+)/g

function makeComment(author: Author, text: string, known: Mentionable[], now: string): Comment {
  return { id: newId('c_'), author, text, mentions: parseMentions(text, known), createdAt: now }
}

/** Creates a thread with a first comment and appends it to the sidecar. */
export function addThread(b: ThreadHolder, anchor: Thread['anchor'], author: Author, text: string, known: Mentionable[], now: string = nowIso()): Thread {
  const t: Thread = {
    id: newId('t_'),
    anchor: { ...anchor },
    comments: [makeComment(author, text, known, now)]
  }
  b.threads.push(t)
  return t
}

/** Appends a reply to a thread. Returns the new comment, or null when the thread is gone. */
export function addReply(b: ThreadHolder, threadId: string, author: Author, text: string, known: Mentionable[], now: string = nowIso()): Comment | null {
  const t = b.threads.find((x) => x.id === threadId)
  if (!t) return null
  const c = makeComment(author, text, known, now)
  t.comments.push(c)
  return c
}

/** Rewrites a comment's text and mentions. Only the original author may edit. */
export function editComment(b: ThreadHolder, threadId: string, commentId: string, authorId: string, text: string, known: Mentionable[], now: string = nowIso()): boolean {
  const c = b.threads.find((x) => x.id === threadId)?.comments.find((x) => x.id === commentId)
  if (!c || c.deleted || c.author.id !== authorId) return false
  c.text = text
  c.mentions = parseMentions(text, known)
  c.editedAt = now
  return true
}

/**
 * Soft-deletes a comment (only by its author): clears its text and marks it deleted. When no
 * live comments remain the whole thread is removed.
 */
export function deleteComment(b: ThreadHolder, threadId: string, commentId: string, authorId: string): boolean {
  const t = b.threads.find((x) => x.id === threadId)
  const c = t?.comments.find((x) => x.id === commentId)
  if (!t || !c || c.deleted || c.author.id !== authorId) return false
  c.deleted = true
  c.text = ''
  c.mentions = []
  if (t.comments.every((x) => x.deleted)) {
    b.threads = b.threads.filter((x) => x.id !== threadId)
  }
  return true
}

export function resolveThread(b: ThreadHolder, threadId: string, by: Author, now: string = nowIso()): boolean {
  const t = b.threads.find((x) => x.id === threadId)
  if (!t) return false
  t.resolved = { by: { ...by }, at: now }
  return true
}

export function reopenThread(b: ThreadHolder, threadId: string): boolean {
  const t = b.threads.find((x) => x.id === threadId)
  if (!t) return false
  delete t.resolved
  return true
}

/**
 * Parses `@name` mentions against a list of known people and agents. Matching is
 * case-insensitive; names with spaces must be quoted (`@"Two Words"`). Unknown names are
 * ignored. Returns the mentioned ids in the order they first appear.
 */
export function parseMentions(text: string, known: Mentionable[]): string[] {
  const byName = new Map<string, Mentionable>()
  for (const k of known) if (!byName.has(k.name.toLowerCase())) byName.set(k.name.toLowerCase(), k)

  const hits: { index: number; name: string }[] = []
  for (const re of [QUOTED_MENTION, PLAIN_MENTION]) {
    let m: RegExpExecArray | null
    re.lastIndex = 0
    while ((m = re.exec(text))) hits.push({ index: m.index, name: m[1] })
  }
  hits.sort((a, b) => a.index - b.index)

  const ids: string[] = []
  const used = new Set<string>()
  for (const h of hits) {
    const k = byName.get(h.name.toLowerCase())
    if (k && !used.has(k.id)) {
      used.add(k.id)
      ids.push(k.id)
    }
  }
  return ids
}

/** How to write a name as a mention: quoted when it has spaces or other punctuation. */
export function mentionText(name: string): string {
  return /^[A-Za-z0-9_-]+$/.test(name) ? `@${name}` : `@"${name}"`
}

/**
 * Everyone who can be @mentioned: the profile, every author seen in this document's sidecar, `extra` (more people a
 * caller offers) and the agents, deduplicated by id in that order.
 */
export function mentionTargets(profile: Author, b: ThreadHolder, extra: Mentionable[] = []): Mentionable[] {
  const out = new Map<string, Mentionable>()
  const add = (m: Mentionable): void => {
    if (!out.has(m.id)) out.set(m.id, { id: m.id, name: m.name, kind: m.kind })
  }
  add(profile)
  for (const t of b.threads) for (const c of t.comments) add(c.author)
  extra.forEach(add)
  AGENT_MENTIONS.forEach(add)
  return [...out.values()]
}

/** The agents a comment mentions, by id (`claude`, `codex`): the comments that start an Agent panel run. */
export function mentionedAgents(c: { mentions: string[] }): string[] {
  return c.mentions.filter((id) => AGENT_MENTIONS.some((a) => a.id === id))
}

/**
 * Filters a sidecar's threads. `open: true` keeps only open threads, `open: false` only
 * resolved ones. `mentions` keeps threads with a live comment mentioning the id; `authorId`
 * keeps threads whose first comment was written by that author.
 */
export function threadsAt(b: ThreadHolder, opts: { open?: boolean; mentions?: string; authorId?: string } = {}): Thread[] {
  return b.threads.filter((t) => {
    if (opts.open === true && t.resolved) return false
    if (opts.open === false && !t.resolved) return false
    if (opts.mentions && !t.comments.some((c) => !c.deleted && c.mentions.includes(opts.mentions as string))) return false
    if (opts.authorId && t.comments[0]?.author.id !== opts.authorId) return false
    return true
  })
}

// ---------------------------------------------------------------- anchors

/** Where each thread is in the document now: a place, 'document' for a whole-document thread, null when detached. */
export function locateThreads(doc: PressDoc, threads: readonly Thread[]): (Located | 'document' | null)[] {
  const quotes = threads.flatMap((t) => ('document' in t.anchor ? [] : [t.anchor]))
  const found = locateMany(doc, quotes)
  let n = 0
  return threads.map((t) => ('document' in t.anchor ? 'document' : found[n++]))
}

/** Where one thread is in the document now, as in locateThreads. */
export function threadLocation(doc: PressDoc, t: Thread): Located | 'document' | null {
  return locateThreads(doc, [t])[0]
}

/** The threads whose quote is gone: listed under "Detached" with their last quote. */
export function detachedThreads(doc: PressDoc, b: ThreadHolder): Thread[] {
  const where = locateThreads(doc, b.threads)
  return b.threads.filter((_t, i) => where[i] === null)
}

/** Attaches a thread to new text (or to the whole document). False when the thread is gone. */
export function reattachThread(b: ThreadHolder, threadId: string, anchor: QuoteAnchor | { document: true }): boolean {
  const t = b.threads.find((x) => x.id === threadId)
  if (!t) return false
  t.anchor = { ...anchor }
  return true
}

// ---------------------------------------------------------------- export

/** Comments as a Markdown section ("## Comments"), or '' when there are none. */
export function commentsMarkdown(b: ThreadHolder): string {
  const threads = b.threads.filter((t) => t.comments.some((c) => !c.deleted))
  if (threads.length === 0) return ''
  const out: string[] = ['## Comments', '']
  for (const t of threads) {
    let on = 'the document'
    if (!('document' in t.anchor)) {
      const q = t.anchor.quote.replace(/\s+/g, ' ')
      on = `"${q.length > 60 ? `${q.slice(0, 57)}...` : q}"`
    }
    out.push(`> **On ${on}**${t.resolved ? ' (resolved)' : ''}`)
    for (const c of t.comments) {
      if (c.deleted) continue
      out.push(`> **${c.author.name}** (${c.createdAt.slice(0, 10)}): ${c.text.replace(/\n/g, '\n> ')}`)
    }
    out.push('')
  }
  return out.join('\n')
}
