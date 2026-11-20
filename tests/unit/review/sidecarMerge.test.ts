import { describe, expect, it } from 'vitest'
import { emptySidecar, mergeChanges, sidecarAfter, type Author, type Sidecar, type Suggestion, type Thread } from '@shared/review/sidecar'

const ana: Author = { id: 'u2', name: 'Ana', color: '#4ea3f2', kind: 'person' }
const thread = (id: string): Thread => ({ id, anchor: { document: true }, comments: [{ id: `c_${id}`, author: ana, text: 'x', createdAt: '2026-10-18T10:00:00.000Z', mentions: [] }] })
const suggestion = (id: string): Suggestion => ({
  id, author: ana, kind: 'delete', anchor: { quote: 'q', prefix: '', suffix: '' }, markdown: '', createdAt: '2026-10-18T10:00:00.000Z', status: 'open'
})
const sc = (parts: Partial<Sidecar> = {}): Sidecar => ({ ...emptySidecar(), ...parts })

describe('mergeChanges', () => {
  it('takes the entries the writer added and leaves what the file has now', () => {
    const before = sc()
    const current = sc({ threads: [thread('t_new')], suggestions: [suggestion('s_old')], figures: { 'a.png': { app: 'planner', board: 'b', frame: 'f' } } })
    const agent = mergeChanges(before, sc({ suggestions: [suggestion('s_agent')] }), current)
    expect(agent.threads.map((t) => t.id)).toEqual(['t_new'])
    expect(agent.suggestions.map((s) => s.id)).toEqual(['s_old', 's_agent'])
    expect(Object.keys(agent.figures)).toEqual(['a.png'])
    const talk = mergeChanges(before, sc({ threads: [thread('t_mine')] }), current)
    expect(talk.threads.map((t) => t.id)).toEqual(['t_new', 't_mine'])
    expect(talk.suggestions.map((s) => s.id)).toEqual(['s_old'])
  })

  it('applies a changed entry by id and keeps a decision made on another one meanwhile', () => {
    const open = [suggestion('s_1'), suggestion('s_2')]
    const before = sc({ threads: [thread('t_1')], suggestions: open })
    const reply = { ...thread('t_1'), comments: [...thread('t_1').comments, { ...thread('t_1').comments[0], id: 'c_reply', text: 'done' }] }
    const decidedMeanwhile = { ...open[1], status: 'rejected' as const }
    const current = sc({ threads: [thread('t_1')], suggestions: [open[0], decidedMeanwhile] })
    const out = mergeChanges(before, sc({ threads: [reply], suggestions: open }), current)
    expect(out.threads[0].comments.map((c) => c.id)).toEqual(['c_t_1', 'c_reply'])
    expect(out.suggestions.map((s) => [s.id, s.status])).toEqual([['s_1', 'open'], ['s_2', 'rejected']])
  })

  it('drops an entry the writer removed, and does not bring back one deleted meanwhile', () => {
    const before = sc({ suggestions: [suggestion('s_1'), suggestion('s_2')] })
    const removed = mergeChanges(before, sc({ suggestions: [suggestion('s_2')] }), before)
    expect(removed.suggestions.map((s) => s.id)).toEqual(['s_2'])
    const gone = mergeChanges(before, sc({ suggestions: [suggestion('s_1'), suggestion('s_2'), suggestion('s_3')] }), sc({ suggestions: [suggestion('s_2')] }))
    expect(gone.suggestions.map((s) => s.id)).toEqual(['s_2', 's_3'])
  })

  it('takes figures and the export settings only when the writer changed them', () => {
    const before = sc({ threads: [thread('t_1')], export: { style: 'opord' } })
    const none = mergeChanges(before, sc({ threads: [thread('t_1'), thread('t_2')], export: { style: 'opord' } }), sc({ threads: [thread('t_1')], export: { style: 'other' } }))
    expect(none.export).toEqual({ style: 'other' })
    expect(none.threads.map((t) => t.id)).toEqual(['t_1', 't_2'])
    const dropped = mergeChanges(before, sc({ threads: [thread('t_1')] }), before)
    expect(dropped.export).toBeUndefined()
    expect('export' in dropped).toBe(false)
  })
})

describe('sidecarAfter', () => {
  it('writes figures and export settings as the file has them unless they changed', () => {
    const raw = { format: 'press-sidecar', version: 1, threads: [], suggestions: [], figures: { 'a.png': { app: 'planner', board: 'b', frame: 'f', extra: 1 }, 'b.png': { nope: true } }, export: { style: 'x', more: 2 } }
    const kept = JSON.parse(sidecarAfter(raw, sc({ threads: [thread('t_1')], figures: { 'a.png': { app: 'planner', board: 'b', frame: 'f' } }, export: { style: 'x' } }))!)
    expect(kept.figures).toEqual(raw.figures)
    expect(kept.export).toEqual(raw.export)
    const changed = JSON.parse(sidecarAfter(raw, sc({ figures: { 'c.png': { app: 'studio', project: 'p', timecode: '00:00:01:00' } } }))!)
    expect(Object.keys(changed.figures)).toEqual(['c.png'])
    expect(changed.export).toBeUndefined()
  })
})
