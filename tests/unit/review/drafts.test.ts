import { describe, expect, it } from 'vitest'
import {
  discardDraft, dropDraftsFor, emptyReview, persisted, postDraft, setDraftText, startEditDraft, startReplyDraft, startThreadDraft, threadLink
} from '@shared/review/drafts'
import { emptySidecar, parseSidecar, sidecarAfter, validateSidecar, type Author, type Sidecar } from '@shared/review/sidecar'
import { addThread, resolveThread } from '@shared/review/threads'

const sam: Author = { id: 'u1', name: 'Sam', color: '#f2c14e', kind: 'person' }
const ana: Author = { id: 'u2', name: 'Ana', color: '#4ea3f2', kind: 'person' }
const anchor = { quote: 'the quick fox', prefix: 'Say ', suffix: ' jumps', label: '1-2' }
const NOW = '2026-10-18T10:00:00.000Z'

/** What the app writes to disk for this review state. */
const withParts = (parts: Partial<Sidecar>): Sidecar => ({ ...emptySidecar(), ...parts })
const onDisk = (s: ReturnType<typeof emptyReview>): string | null => sidecarAfter(null, withParts(persisted(s)))

describe('a draft comment (#39)', () => {
  it('is not in the sidecar until it is posted, however much is typed', () => {
    const s = emptyReview()
    const d = startThreadDraft(s, anchor)
    setDraftText(s, d.id, 'Half a thought')
    expect(s.drafts).toHaveLength(1)
    expect(s.threads).toEqual([])
    // Nothing to keep: no file at all.
    expect(onDisk(s)).toBeNull()
    // With another thread in the sidecar, the draft's words still don't reach it.
    addThread(s, anchor, ana, 'Already posted', [], NOW)
    const text = onDisk(s)!
    expect(text).toContain('Already posted')
    expect(text).not.toContain('Half a thought')
    expect(persisted(s)).not.toHaveProperty('drafts')
  })

  it('becomes a thread when posted, and the draft is gone', () => {
    const s = emptyReview()
    const d = startThreadDraft(s, anchor)
    setDraftText(s, d.id, 'Check this wording @Ana')
    const posted = postDraft(s, d.id, sam, [{ id: 'u2', name: 'Ana', kind: 'person' }], NOW)!
    expect(s.drafts).toEqual([])
    expect(s.threads).toHaveLength(1)
    expect(posted.thread.anchor).toEqual(anchor)
    expect(posted.comment).toMatchObject({ text: 'Check this wording @Ana', mentions: ['u2'], createdAt: NOW })
    expect(onDisk(s)).toContain('Check this wording @Ana')
  })

  it('keeps blank drafts out: posting nothing changes nothing', () => {
    const s = emptyReview()
    const d = startThreadDraft(s, anchor)
    setDraftText(s, d.id, '   \n ')
    expect(postDraft(s, d.id, sam, [], NOW)).toBeNull()
    expect(s.threads).toEqual([])
    expect(s.drafts).toHaveLength(1)
  })

  it('discarding a draft leaves the threads as they were', () => {
    const s = emptyReview()
    const t = addThread(s, anchor, ana, 'Posted', [], NOW)
    const d = startReplyDraft(s, t.id)!
    setDraftText(s, d.id, 'never mind')
    expect(discardDraft(s, d.id)).toBe(true)
    expect(discardDraft(s, d.id)).toBe(false)
    expect(s.threads[0].comments).toHaveLength(1)
    expect(onDisk(s)).not.toContain('never mind')
  })

  it('has one reply draft per thread, and a reply draft needs its thread', () => {
    const s = emptyReview()
    const t = addThread(s, anchor, ana, 'Posted', [], NOW)
    const a = startReplyDraft(s, t.id)!
    expect(startReplyDraft(s, t.id)).toBe(a)
    expect(startReplyDraft(s, 'gone')).toBeNull()
    setDraftText(s, a.id, 'Agreed')
    const posted = postDraft(s, a.id, sam, [], NOW)!
    expect(posted.thread.comments.map((c) => c.text)).toEqual(['Posted', 'Agreed'])
    expect(s.drafts).toEqual([])
  })

  it('an edit is a draft too: the comment keeps its words until Post, and only its author can post it', () => {
    const s = emptyReview()
    const t = addThread(s, anchor, ana, 'First words', [], NOW)
    const c = t.comments[0]
    const d = startEditDraft(s, t.id, c.id)!
    expect(d.text).toBe('First words')
    setDraftText(s, d.id, 'Second words')
    expect(onDisk(s)).toContain('First words')
    expect(onDisk(s)).not.toContain('Second words')
    // Not the author: refused, and the writer keeps the draft.
    expect(postDraft(s, d.id, sam, [], NOW)).toBeNull()
    expect(s.drafts).toHaveLength(1)
    postDraft(s, d.id, ana, [], '2026-10-18T11:00:00.000Z')
    expect(c.text).toBe('Second words')
    expect(c.editedAt).toBe('2026-10-18T11:00:00.000Z')
    expect(s.drafts).toEqual([])
  })

  it("drops a thread's drafts when the thread goes", () => {
    const s = emptyReview()
    const t = addThread(s, anchor, ana, 'Posted', [], NOW)
    startReplyDraft(s, t.id)
    startThreadDraft(s, anchor)
    dropDraftsFor(s, t.id)
    expect(s.drafts.map((d) => d.kind)).toEqual(['thread'])
  })
})

describe('the sidecar LeafWorks writes', () => {
  it('passes validateSidecar with no warnings, with keys in the spec order, two-space indent and a final newline', () => {
    const s = emptyReview()
    const t = addThread(s, anchor, ana, 'Please check', [], NOW)
    t.comments[0].mentions = ['claude']
    resolveThread(s, t.id, sam, '2026-10-18T12:00:00.000Z')
    addThread(s, { document: true }, sam, 'Whole document', [], NOW)
    const text = onDisk(s)!
    expect(text.endsWith('}\n')).toBe(true)
    expect(text.startsWith('{\n  "format": "press-sidecar",\n  "version": 1,\n  "threads": [')).toBe(true)
    const { sidecar, warnings } = parseSidecar(text)
    expect(warnings).toEqual([])
    expect(sidecar.threads).toHaveLength(2)
    expect(sidecar.threads[0]).toMatchObject({ anchor, resolved: { by: sam, at: '2026-10-18T12:00:00.000Z' } })
    // Same text read and written again: nothing moves.
    expect(sidecarAfter(JSON.parse(text), sidecar)).toBe(text)
    const first = JSON.parse(text).threads[0]
    expect(Object.keys(first)).toEqual(['id', 'anchor', 'comments', 'resolved'])
    expect(Object.keys(first.anchor)).toEqual(['quote', 'prefix', 'suffix', 'label'])
    expect(Object.keys(first.comments[0])).toEqual(['id', 'author', 'text', 'createdAt', 'mentions'])
    expect(Object.keys(first.comments[0].author)).toEqual(['id', 'name', 'color', 'kind'])
  })

  it('writes an edited and a deleted comment with the spec order of keys', () => {
    const s = emptyReview()
    const t = addThread(s, anchor, ana, 'One', [], NOW)
    t.comments[0].editedAt = '2026-10-18T10:05:00.000Z'
    t.comments.push({ id: 'c_x', author: sam, text: '', createdAt: NOW, deleted: true, mentions: [] })
    const c = JSON.parse(onDisk(s)!).threads[0].comments
    expect(Object.keys(c[0])).toEqual(['id', 'author', 'text', 'createdAt', 'editedAt', 'mentions'])
    expect(Object.keys(c[1])).toEqual(['id', 'author', 'text', 'createdAt', 'deleted', 'mentions'])
  })

  it('keeps what else the file holds: figures, alt text, export settings and fields it does not know', () => {
    const raw = {
      format: 'press-sidecar',
      version: 1,
      threads: [],
      suggestions: [],
      figures: { 'figures/a.png': { app: 'planner', board: 'b', frame: 'f' } },
      alt: { 'figures/a.png': 'A route' },
      export: { style: 'opord' },
      later: { kept: true }
    }
    const s = emptyReview()
    addThread(s, anchor, ana, 'One', [], NOW)
    // What the writer does: take the file as it is, replace the threads.
    const now = validateSidecar(raw).sidecar
    const out = JSON.parse(sidecarAfter(raw, { ...now, ...persisted(s) })!)
    expect(Object.keys(out)).toEqual(['format', 'version', 'threads', 'suggestions', 'figures', 'alt', 'export', 'later'])
    expect(out.figures).toEqual(raw.figures)
    expect(out.alt).toEqual(raw.alt)
    expect(out.later).toEqual({ kept: true })
    // Without threads the file stays, because the figure sources are still worth keeping.
    const none = sidecarAfter(raw, { ...now, threads: [] })
    expect(none).not.toBeNull()
    expect(JSON.parse(none!).threads).toEqual([])
  })

  it('is deleted when it holds nothing', () => {
    expect(sidecarAfter(null, withParts({}))).toBeNull()
    const raw = { format: 'press-sidecar', version: 1, threads: [{ id: 't' }], suggestions: [], figures: {} }
    expect(sidecarAfter(raw, withParts({}))).toBeNull()
    // Resolving the last comment is not deleting it: the thread stays.
    const s = emptyReview()
    addThread(s, anchor, ana, 'One', [], NOW)
    resolveThread(s, s.threads[0].id, sam, NOW)
    expect(sidecarAfter(null, withParts(persisted(s)))).not.toBeNull()
  })

  it('reads back through validateSidecar without warnings when suggestions are present too', () => {
    const suggestion = {
      id: 's1', author: ana, kind: 'replace' as const, anchor, markdown: 'new words', runId: 'r1', createdAt: NOW, status: 'open' as const
    }
    const text = sidecarAfter(null, withParts({ suggestions: [suggestion] }))!
    expect(Object.keys(JSON.parse(text).suggestions[0])).toEqual(['id', 'author', 'kind', 'anchor', 'markdown', 'runId', 'createdAt', 'status'])
    expect(validateSidecar(JSON.parse(text)).warnings).toEqual([])
  })
})

describe('the link to a thread', () => {
  it('is leafworks://open with the path and the thread id, encoded', () => {
    expect(threadLink('C:\\Docs\\Order & plan.md', 't_ab12')).toBe('leafworks://open?path=C%3A%5CDocs%5COrder%20%26%20plan.md&thread=t_ab12')
  })
})
