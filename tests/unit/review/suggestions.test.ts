import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { OpError, deleteBlocks, insertMarkdown, replaceBlocks, replaceText } from '@shared/ops/docOps'
import { suggestFromDiff, type SuggestContext } from '@shared/agent/suggest'
import { locate } from '@shared/review/quote'
import { emptySidecar, mergeChanges, parseSidecar, serializeSidecar, type Author, type Suggestion } from '@shared/review/sidecar'
import {
  anchorChanges, applyAll, applySuggestion, blockAnchor, changeSuggestions, locateBlock, matchesFilter, overlaps, place, placeAll, reanchor, stepSuggestion
} from '@shared/review/suggestions'

const agent: Author = { id: 'agent:test', name: 'Test agent', color: '#d97757', kind: 'agent' }
const me: Author = { id: 'me', name: 'Riley', color: '#4f86c6', kind: 'person' }
const AT = '2026-10-18T12:00:00.000Z'
let n = 0
const ctx = (runId = 'r_1'): SuggestContext => ({ author: agent, runId, now: '2026-10-18T10:00:00.000Z', newId: () => `id${++n}` })

const CH = '# Chapter 1 - One\n<!-- header: One -->\n\n'
const DOC = `${CH}1-1. **First.** The unit moves at dawn.\n\n1-2. **Second.** See paragraph 1-1 for the time.\n\n1-3. **Third.** The route is north.\n\n1-4. **Fourth.** Report by radio.\n`
const doc = () => parseTg(DOC)
const text = (d: ReturnType<typeof doc>) => serializeTg(d)

/** The one suggestion an op on the fixture makes in Suggest mode. */
function one(op: (d: ReturnType<typeof doc>) => ReturnType<typeof doc>, runId = 'r_1'): Suggestion {
  const before = doc()
  const s = suggestFromDiff(before, op(before), ctx(runId))
  expect(s).toHaveLength(1)
  return s[0]
}

/** A replace of 1-3 and 1-4 by one paragraph, as the review side stores it (two blocks from the anchored one). */
function replaceTwo(): Suggestion {
  const d = doc()
  const i = d.blocks.findIndex((b) => b.type === 'para' && b.label === '1-3')
  const after = replaceBlocks(d, { label: '1-3' }, { label: '1-4' }, '0-0. **Both.** One paragraph for two.').doc
  expect(after.blocks).toHaveLength(d.blocks.length - 1)
  return { id: `s_r${++n}`, author: agent, kind: 'replace', anchor: blockAnchor(d, i), markdown: '0-0. **Both.** One paragraph for two.', runId: 'r_1', createdAt: AT, status: 'open', span: 2 }
}

const KINDS: [string, () => Suggestion, string][] = [
  ['text', () => one((d) => replaceText(d, 'moves at dawn', 'moves at dusk').doc), 'moves at dusk'],
  ['insert', () => one((d) => insertMarkdown(d, { label: '1-2' }, 'after', '0-0. **New.** A new paragraph.').doc), '1-3. **New.** A new paragraph.'],
  ['replace', () => replaceTwo(), '1-3. **Both.** One paragraph for two.'],
  ['delete', () => one((d) => deleteBlocks(d, { label: '1-2' }, { label: '1-3' }).doc), '1-2. **Fourth.** Report by radio.']
]

describe('suggestions: apply and reject every kind', () => {
  for (const [kind, make, expected] of KINDS) {
    it(`accepting a ${kind} suggestion applies it with the ops and records who and when`, () => {
      const s = make()
      expect(s.kind).toBe(kind)
      const r = applySuggestion(doc(), s)
      expect(text(r.doc)).toContain(expected)
      const list = changeSuggestions([s], [{ id: s.id, status: 'accepted' }], me, AT)
      expect(list[0]).toMatchObject({ status: 'accepted', decided: { by: me, at: AT } })
    })

    it(`rejecting a ${kind} suggestion leaves the document alone and records who and when`, () => {
      const s = make()
      const d = doc()
      const list = changeSuggestions([s], [{ id: s.id, status: 'rejected' }], me, AT)
      expect(list[0]).toMatchObject({ status: 'rejected', decided: { by: me, at: AT } })
      expect(text(d)).toBe(text(doc()))
      // A decided one is not placed in the editor any more.
      expect(placeAll(d, list).placed).toHaveLength(0)
    })
  }

  it('an insert at the start of the document goes before the first block', () => {
    const s: Suggestion = { id: 's_start', author: agent, kind: 'insert', anchor: { quote: '', prefix: '', suffix: '' }, markdown: 'Opening words.', createdAt: AT, status: 'open' }
    expect(text(applySuggestion(doc(), s).doc).startsWith('Opening words.')).toBe(true)
    expect(place(doc(), s)).toMatchObject({ after: 'start', adds: ['Opening words.'] })
  })

  it('a suggestion whose words are gone throws the reason and is detached; it comes back when the words do', () => {
    const s = KINDS[0][1]()
    const changed = replaceText(doc(), 'moves at dawn', 'leaves at noon').doc
    expect(() => applySuggestion(changed, s)).toThrow(OpError)
    expect(() => applySuggestion(changed, s)).toThrow(/can't be applied/)
    expect(anchorChanges(changed, [s])).toEqual([{ id: s.id, status: 'detached' }])
    const detached = changeSuggestions([s], anchorChanges(changed, [s]), me, AT)
    expect(detached[0].status).toBe('detached')
    expect(detached[0].decided).toBeUndefined()
    // The words are back (an undo, an edit on disk): it is open again.
    expect(anchorChanges(doc(), detached)).toEqual([{ id: s.id, status: 'open' }])
  })

  it('a detached suggestion can be rejected or attached again, never accepted', () => {
    const s = { ...KINDS[0][1](), status: 'detached' as const }
    expect(changeSuggestions([s], [{ id: s.id, status: 'accepted' }], me, AT)[0].status).toBe('detached')
    expect(changeSuggestions([s], [{ id: s.id, status: 'rejected' }], me, AT)[0].status).toBe('rejected')
    // Attached to new words: the selection's words, with their context and label.
    const d = replaceText(doc(), 'moves at dawn', 'departs at dawn').doc
    const i = d.blocks.findIndex((b) => b.type === 'para' && b.label === '1-1')
    const own = 'First. The unit departs at dawn.'
    const anchor = reanchor(d, s, i, own.indexOf('departs'), own.indexOf('departs') + 'departs'.length)
    expect(anchor).toMatchObject({ quote: 'departs', label: '1-1' })
    const back = changeSuggestions([s], [{ id: s.id, status: 'open', anchor }], me, AT)[0]
    expect(back).toMatchObject({ status: 'open', anchor: { quote: 'departs' } })
    expect(() => reanchor(d, s, i, 3, 3)).toThrow(/Select the words/)
  })

  it('a decision keeps the keys in the spec order and the sidecar reads back without warnings', () => {
    const s = { ...one((d) => deleteBlocks(d, { label: '1-3' }, { label: '1-4' }).doc), note: 'Too long.' }
    const [d] = changeSuggestions([s], [{ id: s.id, status: 'accepted' }], me, AT)
    expect(Object.keys(d)).toEqual(['id', 'author', 'kind', 'anchor', 'markdown', 'note', 'runId', 'createdAt', 'status', 'decided', 'span'])
    const text = serializeSidecar({ ...emptySidecar(), suggestions: [d] })
    const back = parseSidecar(text)
    expect(back.warnings).toEqual([])
    expect(serializeSidecar(back.sidecar)).toBe(text)
  })

  it('a decided suggestion only opens again (an undone accept), which clears who decided', () => {
    const s = KINDS[0][1]()
    const accepted = changeSuggestions([s], [{ id: s.id, status: 'accepted' }], me, AT)
    expect(changeSuggestions(accepted, [{ id: s.id, status: 'rejected' }], me, AT)[0].status).toBe('accepted')
    const reopened = changeSuggestions(accepted, [{ id: s.id, status: 'open' }], me, AT)[0]
    expect(reopened.status).toBe('open')
    expect(reopened.decided).toBeUndefined()
  })
})

describe('suggestions: placing them in the document', () => {
  it('places each kind on the blocks and words it changes, in document order', () => {
    const [t, ins, rep, del] = KINDS.map(([, make]) => make())
    const d = doc()
    const id = (label: string) => d.blocks.find((b) => b.type === 'para' && b.label === label)!.id
    const { placed, missing } = placeAll(d, [del, rep, ins, t])
    expect(missing).toEqual([])
    expect(placed.map((p) => p.kind)).toEqual(['text', 'delete', 'insert', 'replace'])
    const pt = placed[0]
    expect(pt.blocks).toEqual([id('1-1')])
    expect('First. The unit moves at dawn.'.slice(pt.from, pt.to)).toBe(t.anchor.quote)
    expect(pt.adds[0]).toContain('dusk')
    expect(placed[1].blocks).toEqual([id('1-2'), id('1-3')])
    expect(placed[2]).toMatchObject({ after: id('1-2'), blocks: [], adds: ['New. A new paragraph.'] })
    expect(placed[3]).toMatchObject({ blocks: [id('1-3'), id('1-4')], after: id('1-4') })
  })

  it('the anchor lookup prefers the occurrence whose context and label match', () => {
    const d = parseTg(`${CH}1-1. **First.** Move north now.\n\n1-2. **Second.** Then move north again.\n`)
    expect(locateBlock(d, { quote: 'north', prefix: 'Then move ', suffix: '' })).toBe(2)
    expect(locateBlock(d, { quote: 'north', prefix: '', suffix: '', label: '1-1' })).toBe(1)
    expect(locateBlock(d, { quote: 'south', prefix: '', suffix: '' })).toBeNull()
  })

  it('there is one anchor lookup: the editor, the list and the ops find an anchor where quote.ts does', () => {
    const d = parseTg(`${CH}1-1. **First.** Move north now.\n\n1-2. **Second.** Then move north again.\n`)
    const anchor = { quote: 'north', prefix: 'Then move ', suffix: ' again.' }
    const at = locate(d, anchor)!
    const s: Suggestion = { ...KINDS[0][1](), anchor, markdown: 'south', kind: 'text' }
    expect(locateBlock(d, anchor)).toBe(d.blocks.findIndex((b) => b.id === at.blockId))
    expect(place(d, s)).toMatchObject({ blocks: [at.blockId], from: at.from, to: at.to })
  })

  it('Alt+F8 order: next and previous go round the placed ones', () => {
    const placed = placeAll(doc(), KINDS.map(([, make]) => make())).placed
    const ids = placed.map((p) => p.id)
    expect(stepSuggestion(placed, null, 1)).toBe(ids[0])
    expect(stepSuggestion(placed, null, -1)).toBe(ids[3])
    expect(stepSuggestion(placed, ids[1], 1)).toBe(ids[2])
    expect(stepSuggestion(placed, ids[3], 1)).toBe(ids[0])
    expect(stepSuggestion(placed, ids[0], -1)).toBe(ids[3])
    expect(stepSuggestion([], null, 1)).toBeNull()
  })

  it('filters by author and by agent run', () => {
    const a = KINDS[0][1]()
    const b = { ...KINDS[1][1](), author: me, runId: undefined }
    expect([a, b].filter((s) => matchesFilter(s, { by: 'author', id: me.id }))).toEqual([b])
    expect([a, b].filter((s) => matchesFilter(s, { by: 'run', id: 'r_1' }))).toEqual([a])
    expect([a, b].filter((s) => matchesFilter(s, { by: 'all' }))).toHaveLength(2)
  })
})

describe('suggestions: overlapping ones', () => {
  it('two suggestions on the same words overlap; on different words of one block they do not', () => {
    const dusk = one((d) => replaceText(d, 'moves at dawn', 'moves at dusk').doc)
    const unit = one((d) => replaceText(d, 'The unit moves', 'The patrol moves').doc)
    const sixAm = one((d) => replaceText(d, 'moves at dawn', 'moves at six').doc)
    const del = one((d) => deleteBlocks(d, { label: '1-1' }, null).doc)
    const map = overlaps(placeAll(doc(), [dusk, unit, sixAm, del]).placed)
    expect(map.get(dusk.id)?.sort()).toEqual([del.id, sixAm.id].sort())
    expect(map.get(unit.id)).toEqual([del.id])
    expect(map.get(del.id)?.length).toBe(3)
  })

  it('accepting one of two overlapping suggestions detaches the other; both on different words apply', () => {
    const dusk = one((d) => replaceText(d, 'moves at dawn', 'moves at dusk').doc)
    const sixAm = one((d) => replaceText(d, 'moves at dawn', 'moves at six').doc)
    const after = applySuggestion(doc(), dusk).doc
    expect(anchorChanges(after, [sixAm])).toEqual([{ id: sixAm.id, status: 'detached' }])
    expect(() => applySuggestion(after, sixAm)).toThrow(/can't be applied/)

    const route = one((d) => replaceText(d, 'route is north', 'route is south').doc)
    const radio = one((d) => replaceText(d, 'by radio', 'by runner').doc)
    const both = applySuggestion(applySuggestion(doc(), route).doc, radio).doc
    expect(text(both)).toContain('route is south')
    expect(text(both)).toContain('by runner')
  })

  it('accept all applies the shown ones in document order as one result and lists the ones an overlap left out', () => {
    const dusk = one((d) => replaceText(d, 'moves at dawn', 'moves at dusk').doc)
    const sixAm = one((d) => replaceText(d, 'moves at dawn', 'moves at six').doc)
    const ins = KINDS[1][1]()
    const del = one((d) => deleteBlocks(d, { label: '1-4' }, null).doc)
    const r = applyAll(doc(), [del, sixAm, ins, dusk])
    expect(r.accepted).toEqual([sixAm.id, ins.id, del.id])
    expect(r.failed).toEqual([dusk.id])
    const out = text(r.result!.doc)
    expect(out).toContain('moves at six')
    expect(out).toContain('**New.** A new paragraph.')
    expect(out).not.toContain('Report by radio')
    expect(applyAll(doc(), [{ ...dusk, status: 'rejected' }]).result).toBeNull()
  })
})

describe('suggestions: an agent tool writes only the suggestions it changed', () => {
  const thread = { id: 't_1', anchor: { document: true as const }, comments: [] }

  it('keeps a thread written meanwhile, a decision made meanwhile, and adds the new suggestion', () => {
    const old = KINDS[0][1]()
    const fresh = KINDS[1][1]()
    const base = { ...emptySidecar(), suggestions: [old] }
    const next = { ...base, suggestions: [old, fresh] }
    const decidedMeanwhile = changeSuggestions([old], [{ id: old.id, status: 'rejected' }], me, AT)[0]
    const latest = { ...emptySidecar(), threads: [thread], suggestions: [decidedMeanwhile] }
    const out = mergeChanges(base, next, latest)
    expect(out.threads).toEqual([thread])
    expect(out.suggestions.map((s) => [s.id, s.status])).toEqual([[old.id, 'rejected'], [fresh.id, 'open']])
  })

  it('a tool that added a thread adds only that thread and keeps a suggestion written meanwhile', () => {
    const base = emptySidecar()
    const next = { ...emptySidecar(), threads: [thread] }
    const kept = KINDS[0][1]()
    const out = mergeChanges(base, next, { ...emptySidecar(), suggestions: [kept] })
    expect(out.threads).toEqual([thread])
    expect(out.suggestions).toEqual([kept])
  })
})
