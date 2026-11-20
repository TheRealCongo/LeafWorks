// Planner's thread tests (tests/unit/shared/threads.test.ts, 2.2.5), kept for the operations that were ported, with
// anchors that are quotes or the whole document; its board-point and node cases are replaced by the cases for finding
// where a quote is now, and by the ones for attaching a thread to new text.

import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { deleteBlocks, insertMarkdown } from '@shared/ops/docOps'
import { makeQuote } from '@shared/review/quote'
import { type Author, type QuoteAnchor, type Sidecar, emptySidecar } from '@shared/review/sidecar'
import {
  AGENT_MENTIONS,
  type Mentionable,
  addReply,
  addThread,
  commentsMarkdown,
  deleteComment,
  detachedThreads,
  editComment,
  mentionTargets,
  mentionText,
  mentionedAgents,
  parseMentions,
  reattachThread,
  reopenThread,
  resolveThread,
  threadLocation,
  locateThreads,
  threadsAt
} from '@shared/review/threads'

const sam: Author = { id: 'u1', name: 'Sam', color: '#f2c14e', kind: 'person' }
const ana: Author = { id: 'u2', name: 'Ana', color: '#4ea3f2', kind: 'person' }
const scout: Mentionable = { id: 'scout', name: 'Scout', kind: 'agent' }
const planner: Mentionable = { id: 'planner', name: 'Planner', kind: 'agent' }
const twoWords: Mentionable = { id: 'tw', name: 'Two Words', kind: 'person' }

const here: QuoteAnchor = { quote: 'words', prefix: 'some ', suffix: ' here' }
const whole = { document: true } as const

const sidecar = (): Sidecar => emptySidecar()

describe('addThread', () => {
  it('creates a thread with a first comment by the author', () => {
    const b = sidecar()
    const t = addThread(b, here, sam, 'Check this', [])
    expect(b.threads).toHaveLength(1)
    expect(t.id).toBeTruthy()
    expect(t.resolved).toBeUndefined()
    expect(t.comments).toHaveLength(1)
    expect(t.comments[0].author).toEqual(sam)
    expect(t.comments[0].text).toBe('Check this')
    expect(t.comments[0].createdAt).toBeTruthy()
  })

  it('parses mentions in the first comment', () => {
    const b = sidecar()
    const t = addThread(b, whole, sam, 'Hi @Planner', [planner])
    expect(t.comments[0].mentions).toEqual(['planner'])
  })

  it('copies the anchor so later edits do not alias', () => {
    const b = sidecar()
    const anchor: QuoteAnchor = { quote: 'words', prefix: 'a ', suffix: ' b', label: '1-2' }
    addThread(b, anchor, sam, 'x', [])
    anchor.quote = 'changed'
    expect(b.threads[0].anchor).toEqual({ quote: 'words', prefix: 'a ', suffix: ' b', label: '1-2' })
  })

  it('uses the provided time when given', () => {
    const b = sidecar()
    const t = addThread(b, whole, sam, 'x', [], '2026-01-01T00:00:00.000Z')
    expect(t.comments[0].createdAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('anchors a thread to the whole document', () => {
    const b = sidecar()
    const t = addThread(b, whole, ana, 'General note', [])
    expect(t.anchor).toEqual({ document: true })
  })

  it('gives every thread and comment its own id', () => {
    const b = sidecar()
    const t1 = addThread(b, whole, sam, 'a', [])
    const t2 = addThread(b, whole, sam, 'b', [])
    const c = addReply(b, t1.id, ana, 'c', [])!
    expect(new Set([t1.id, t2.id, t1.comments[0].id, t2.comments[0].id, c.id]).size).toBe(5)
  })
})

describe('addReply', () => {
  it('appends a comment and returns it', () => {
    const b = sidecar()
    addThread(b, whole, sam, 'hello', [])
    const c = addReply(b, b.threads[0].id, ana, 'done', [])
    expect(c).toBeTruthy()
    expect(b.threads[0].comments).toHaveLength(2)
    expect(c!.author).toEqual(ana)
  })

  it('returns null for an unknown thread', () => {
    const b = sidecar()
    expect(addReply(b, 'missing', sam, 'x', [])).toBeNull()
  })

  it('parses mentions in the reply', () => {
    const b = sidecar()
    const t = addThread(b, whole, sam, 'hello', [])
    expect(addReply(b, t.id, ana, '@Scout look', [scout])!.mentions).toEqual(['scout'])
  })
})

describe('editComment', () => {
  it('updates text, mentions and editedAt for the author', () => {
    const b = sidecar()
    const t = addThread(b, whole, sam, 'first', [])
    const ok = editComment(b, t.id, t.comments[0].id, 'u1', 'first @Planner', [planner], '2026-02-02T00:00:00.000Z')
    expect(ok).toBe(true)
    expect(t.comments[0].text).toBe('first @Planner')
    expect(t.comments[0].mentions).toEqual(['planner'])
    expect(t.comments[0].editedAt).toBe('2026-02-02T00:00:00.000Z')
  })

  it('refuses a different author', () => {
    const b = sidecar()
    const t = addThread(b, whole, sam, 'first', [])
    expect(editComment(b, t.id, t.comments[0].id, 'u2', 'hijack', [])).toBe(false)
    expect(t.comments[0].text).toBe('first')
  })

  it('refuses a deleted comment', () => {
    const b = sidecar()
    const t = addThread(b, whole, sam, 'first', [])
    addReply(b, t.id, ana, 'keeps the thread', [])
    deleteComment(b, t.id, t.comments[0].id, 'u1')
    expect(editComment(b, t.id, t.comments[0].id, 'u1', 'nope', [])).toBe(false)
  })

  it('refuses an unknown thread or comment', () => {
    const b = sidecar()
    const t = addThread(b, whole, sam, 'first', [])
    expect(editComment(b, 'gone', t.comments[0].id, 'u1', 'x', [])).toBe(false)
    expect(editComment(b, t.id, 'gone', 'u1', 'x', [])).toBe(false)
  })

  it('does not touch editedAt when it refuses', () => {
    const b = sidecar()
    const t = addThread(b, whole, sam, 'first', [])
    editComment(b, t.id, t.comments[0].id, 'u2', 'hijack', [])
    expect(t.comments[0].editedAt).toBeUndefined()
  })
})

describe('deleteComment', () => {
  it('soft deletes: marks deleted and clears text', () => {
    const b = sidecar()
    const t = addThread(b, whole, sam, 'first @Planner', [planner])
    addReply(b, t.id, ana, 'second', [])
    expect(deleteComment(b, t.id, t.comments[0].id, 'u1')).toBe(true)
    expect(t.comments[0].deleted).toBe(true)
    expect(t.comments[0].text).toBe('')
    expect(t.comments[0].mentions).toEqual([])
  })

  it('removes the thread when no live comments remain', () => {
    const b = sidecar()
    const t = addThread(b, whole, sam, 'first', [])
    deleteComment(b, t.id, t.comments[0].id, 'u1')
    expect(b.threads).toHaveLength(0)
  })

  it('keeps the thread when other live comments remain', () => {
    const b = sidecar()
    const t = addThread(b, whole, sam, 'first', [])
    addReply(b, t.id, ana, 'second', [])
    deleteComment(b, t.id, t.comments[0].id, 'u1')
    expect(b.threads).toHaveLength(1)
    expect(b.threads[0].comments).toHaveLength(2)
  })

  it('refuses a non-author', () => {
    const b = sidecar()
    const t = addThread(b, whole, sam, 'first', [])
    expect(deleteComment(b, t.id, t.comments[0].id, 'u2')).toBe(false)
    expect(t.comments[0].deleted).toBeUndefined()
  })

  it('refuses a comment that is already deleted', () => {
    const b = sidecar()
    const t = addThread(b, whole, sam, 'first', [])
    addReply(b, t.id, ana, 'second', [])
    expect(deleteComment(b, t.id, t.comments[0].id, 'u1')).toBe(true)
    expect(deleteComment(b, t.id, t.comments[0].id, 'u1')).toBe(false)
  })
})

describe('resolveThread / reopenThread', () => {
  it('resolves a thread and records who did it and when', () => {
    const b = sidecar()
    const t = addThread(b, whole, sam, 'x', [])
    expect(resolveThread(b, t.id, ana, '2026-03-03T00:00:00.000Z')).toBe(true)
    expect(t.resolved).toEqual({ by: ana, at: '2026-03-03T00:00:00.000Z' })
  })

  it('reopens a thread and clears who resolved it', () => {
    const b = sidecar()
    const t = addThread(b, whole, sam, 'x', [])
    resolveThread(b, t.id, ana)
    expect(reopenThread(b, t.id)).toBe(true)
    expect(t.resolved).toBeUndefined()
    expect('resolved' in t).toBe(false)
  })

  it('returns false for an unknown thread', () => {
    const b = sidecar()
    expect(resolveThread(b, 'gone', sam)).toBe(false)
    expect(reopenThread(b, 'gone')).toBe(false)
  })

  it('copies the resolver so later edits do not alias', () => {
    const b = sidecar()
    const t = addThread(b, whole, sam, 'x', [])
    const me = { ...ana }
    resolveThread(b, t.id, me)
    me.name = 'Changed'
    expect(t.resolved!.by.name).toBe('Ana')
  })
})

describe('parseMentions', () => {
  it('matches a plain name', () => {
    expect(parseMentions('see @Planner soon', [planner])).toEqual(['planner'])
  })

  it('matches case-insensitively', () => {
    expect(parseMentions('@planner and @PLANNER', [planner])).toEqual(['planner'])
  })

  it('matches quoted names with spaces', () => {
    expect(parseMentions('ask @"Two Words"', [twoWords])).toEqual(['tw'])
  })

  it('ignores unknown names', () => {
    expect(parseMentions('hi @nobody', [planner])).toEqual([])
  })

  it('returns ids, not names', () => {
    expect(parseMentions('@Scout', [{ id: 'scout', name: 'Scout', kind: 'agent' }])).toEqual(['scout'])
  })

  it('deduplicates repeated mentions', () => {
    expect(parseMentions('@Planner again @Planner', [planner])).toEqual(['planner'])
  })

  it('keeps first-appearance order', () => {
    expect(parseMentions('@Ana then @Sam', [sam, ana])).toEqual(['u2', 'u1'])
  })

  it('stops a plain name at punctuation', () => {
    expect(parseMentions('@Planner, please', [planner])).toEqual(['planner'])
  })

  it('returns empty for no mentions', () => {
    expect(parseMentions('nothing here', [planner])).toEqual([])
  })

  it('handles empty text', () => {
    expect(parseMentions('', [planner])).toEqual([])
  })

  it('matches several names in one text', () => {
    expect(parseMentions('@Scout and @Planner', [scout, planner])).toEqual(['scout', 'planner'])
  })

  it('matches the agents by their lower-case names', () => {
    expect(parseMentions('@claude please check, then @codex', AGENT_MENTIONS)).toEqual(['claude', 'codex'])
  })
})

describe('mentions: who can be mentioned, and which comments start an agent', () => {
  it('offers the profile, every author in the sidecar, the teammates and the agents, once each', () => {
    const b = sidecar()
    const t = addThread(b, whole, ana, 'x', [])
    addReply(b, t.id, sam, 'y', [])
    addReply(b, t.id, ana, 'again', [])
    const team: Mentionable[] = [{ id: 'u3', name: 'Cy', kind: 'person' }, { id: 'u1', name: 'Sam', kind: 'person' }]
    const got = mentionTargets(sam, b, team)
    expect(got.map((m) => m.id)).toEqual(['u1', 'u2', 'u3', 'claude', 'codex'])
    expect(got[3]).toEqual({ id: 'claude', name: 'claude', kind: 'agent' })
  })

  it('offers just you and the agents for a document with no comments', () => {
    expect(mentionTargets(ana, sidecar()).map((m) => m.name)).toEqual(['Ana', 'claude', 'codex'])
  })

  it('finds the agents a comment mentions', () => {
    const b = sidecar()
    const t = addThread(b, here, sam, '@claude and @Ana, and @codex', [...AGENT_MENTIONS, ana])
    expect(t.comments[0].mentions).toEqual(['claude', 'u2', 'codex'])
    expect(mentionedAgents(t.comments[0])).toEqual(['claude', 'codex'])
    expect(mentionedAgents({ mentions: ['u2'] })).toEqual([])
  })

  it('writes a name as a mention, quoted when it has spaces', () => {
    expect(mentionText('Sam')).toBe('@Sam')
    expect(mentionText('Two Words')).toBe('@"Two Words"')
  })
})

describe('threadsAt', () => {
  it('filters open threads', () => {
    const b = sidecar()
    const t1 = addThread(b, whole, sam, 'a', [])
    const t2 = addThread(b, whole, sam, 'b', [])
    resolveThread(b, t2.id, sam)
    expect(threadsAt(b, { open: true }).map((t) => t.id)).toEqual([t1.id])
  })

  it('filters resolved threads', () => {
    const b = sidecar()
    addThread(b, whole, sam, 'a', [])
    const t2 = addThread(b, whole, sam, 'b', [])
    resolveThread(b, t2.id, sam)
    expect(threadsAt(b, { open: false }).map((t) => t.id)).toEqual([t2.id])
  })

  it('filters by mention', () => {
    const b = sidecar()
    const t1 = addThread(b, whole, sam, '@planner', [planner])
    addThread(b, whole, sam, 'nothing', [])
    expect(threadsAt(b, { mentions: 'planner' }).map((t) => t.id)).toEqual([t1.id])
  })

  it('does not count a mention in a deleted comment', () => {
    const b = sidecar()
    const t = addThread(b, whole, sam, '@planner', [planner])
    addReply(b, t.id, ana, 'still here', [])
    deleteComment(b, t.id, t.comments[0].id, 'u1')
    expect(threadsAt(b, { mentions: 'planner' })).toEqual([])
  })

  it('filters by first-comment author', () => {
    const b = sidecar()
    const t1 = addThread(b, whole, sam, 'mine', [])
    const t2 = addThread(b, whole, ana, 'theirs', [])
    addReply(b, t2.id, sam, 'replied', [])
    expect(threadsAt(b, { authorId: 'u1' }).map((t) => t.id)).toEqual([t1.id])
  })

  it('returns everything with no filter', () => {
    const b = sidecar()
    addThread(b, whole, sam, 'a', [])
    addThread(b, here, ana, 'b', [])
    expect(threadsAt(b)).toHaveLength(2)
  })
})

describe('where a thread is (it replaces Planner\'s threadPoint and onNodesDeleted)', () => {
  const doc = parseTg('# Chapter 1 - T\n<!-- header: T -->\n\n1-1. **One.** The first words are here.\n\n1-2. **Two.** The second words are there.\n')
  const quote = (label: string, text: string): QuoteAnchor => {
    const b = doc.blocks.find((x) => x.type === 'para' && x.label === label)!
    const t = b.type === 'para' ? b.text.map((r) => r.text).join('') : ''
    const at = t.indexOf(text)
    return makeQuote(doc, b.id, at, at + text.length)
  }

  it('follows the words when a paragraph is added above them', () => {
    const b = sidecar()
    const t = addThread(b, quote('1-2', 'second words'), sam, 'x', [])
    const r = insertMarkdown(doc, { label: '1-1' }, 'before', '0-0. **New.** Above.')
    const at = threadLocation(r.doc, t)
    expect(at).toMatchObject({ blockId: doc.blocks[doc.blocks.length - 1].id })
    expect(at).not.toBe('document')
  })

  it('has no place for a thread on the whole document, and does not count it as detached', () => {
    const b = sidecar()
    const t = addThread(b, whole, sam, 'x', [])
    expect(threadLocation(doc, t)).toBe('document')
    expect(detachedThreads(doc, b)).toEqual([])
  })

  it('is detached once the words are deleted, and is kept', () => {
    const b = sidecar()
    const kept = addThread(b, quote('1-1', 'first words'), sam, 'stays', [])
    const lost = addThread(b, quote('1-2', 'second words'), sam, 'goes', [])
    addThread(b, whole, ana, 'general', [])
    const r = deleteBlocks(doc, { label: '1-2' }, null)
    expect(threadLocation(r.doc, lost)).toBeNull()
    expect(threadLocation(r.doc, kept)).not.toBeNull()
    expect(detachedThreads(r.doc, b).map((t) => t.id)).toEqual([lost.id])
    expect(b.threads).toHaveLength(3)
    expect(lost.anchor).toMatchObject({ quote: 'second words' })
  })

  it('finds every thread in one pass', () => {
    const b = sidecar()
    addThread(b, quote('1-1', 'first'), sam, 'a', [])
    addThread(b, whole, sam, 'b', [])
    addThread(b, { quote: 'nowhere', prefix: '', suffix: '' }, sam, 'c', [])
    const where = locateThreads(doc, b.threads)
    expect(where[0]).toMatchObject({ from: expect.any(Number) })
    expect(where[1]).toBe('document')
    expect(where[2]).toBeNull()
  })

  it('attaches a detached thread to new words (or to the whole document)', () => {
    const b = sidecar()
    const t = addThread(b, { quote: 'nowhere', prefix: '', suffix: '' }, sam, 'c', [])
    expect(threadLocation(doc, t)).toBeNull()
    expect(reattachThread(b, t.id, quote('1-1', 'The first'))).toBe(true)
    expect(threadLocation(doc, t)).toMatchObject({ blockId: doc.blocks[1].id })
    expect(reattachThread(b, t.id, whole)).toBe(true)
    expect(t.anchor).toEqual({ document: true })
    expect(reattachThread(b, 'gone', whole)).toBe(false)
  })
})

describe('commentsMarkdown', () => {
  it('lists threads with their quote and marks resolved ones', () => {
    const b = sidecar()
    const t1 = addThread(b, { quote: 'Move the RP', prefix: '', suffix: '' }, sam, 'Move the RP\nnorth', [], '2026-10-14T01:00:00Z')
    const t2 = addThread(b, whole, sam, 'ok', [], '2026-10-14T02:00:00Z')
    resolveThread(b, t2.id, sam)
    const t3 = addThread(b, whole, sam, 'gone', [], '2026-10-14T03:00:00Z')
    addReply(b, t3.id, ana, 'kept', [], '2026-10-14T04:00:00Z')
    deleteComment(b, t3.id, t3.comments[0].id, 'u1')
    const md = commentsMarkdown(b)
    expect(md).toContain('## Comments')
    expect(md).toContain('> **On "Move the RP"**')
    expect(md).toContain('> **Sam** (2026-10-14): Move the RP\n> north')
    expect(md).toContain('> **On the document** (resolved)')
    expect(md).not.toContain('gone')
    expect(md).toContain('> **Ana** (2026-10-14): kept')
    expect(t1.id).toBeTruthy()
    expect(commentsMarkdown(sidecar())).toBe('')
  })

  it('shortens a long quote', () => {
    const b = sidecar()
    addThread(b, { quote: 'x'.repeat(100), prefix: '', suffix: '' }, sam, 'long', [])
    expect(commentsMarkdown(b)).toContain(`> **On "${'x'.repeat(57)}..."**`)
  })
})
