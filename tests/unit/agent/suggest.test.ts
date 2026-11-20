import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { OpError, deleteBlocks, insertMarkdown, replaceBlocks, replaceText } from '@shared/ops/docOps'
import { previewOf, suggestEdit, suggestFromDiff, suggestionOp, type SuggestContext } from '@shared/agent/suggest'
import type { Author } from '@shared/review/sidecar'

const agent: Author = { id: 'agent:test', name: 'Test agent', color: '#8a94a6', kind: 'agent' }
let n = 0
const ctx = (): SuggestContext => ({ author: agent, runId: 'r_1', now: '2026-10-18T10:00:00.000Z', newId: () => `id${++n}` })

const CH = '# Chapter 1 - One\n<!-- header: One -->\n\n'
const DOC = `${CH}1-1. **First.** The unit moves at dawn.\n\n1-2. **Second.** See paragraph 1-1 for the time.\n\n1-3. **Third.** The route is north.\n\n1-4. **Fourth.** Report by radio.\n`
const doc = () => parseTg(DOC)

describe('suggest mode: what an op changed becomes suggestions', () => {
  it('changed words in one paragraph become a text suggestion anchored by a quote of the old words', () => {
    const before = doc()
    const after = replaceText(before, 'moves at dawn', 'moves at dusk').doc
    const s = suggestFromDiff(before, after, ctx())
    expect(s).toHaveLength(1)
    expect(s[0]).toMatchObject({ kind: 'text', status: 'open', runId: 'r_1', author: agent, createdAt: '2026-10-18T10:00:00.000Z' })
    expect(s[0].anchor.quote).toContain('dawn')
    expect(s[0].markdown).toContain('dusk')
    expect(s[0].id).toMatch(/^s_id\d+$/)
  })

  it('new paragraphs become an insert suggestion, anchored to the paragraph they follow, with the Markdown', () => {
    const before = doc()
    const after = insertMarkdown(before, { label: '1-2' }, 'after', '0-0. **New.** A new paragraph.').doc
    const s = suggestFromDiff(before, after, ctx())
    expect(s).toHaveLength(1)
    expect(s[0].kind).toBe('insert')
    expect(s[0].anchor.label).toBe('1-2')
    expect(s[0].markdown).toContain('**New.** A new paragraph.')
    // Renumbering the paragraphs after it is a consequence, not a suggestion of its own.
    expect(s.some((x) => x.kind === 'text' || x.kind === 'replace')).toBe(false)
  })

  it('removed paragraphs become a delete suggestion that says how many blocks it covers', () => {
    const before = doc()
    const one = suggestFromDiff(before, deleteBlocks(before, { label: '1-3' }, null).doc, ctx())
    expect(one).toHaveLength(1)
    expect(one[0]).toMatchObject({ kind: 'delete', markdown: '' })
    expect(one[0].anchor.label).toBe('1-3')
    expect(one[0].span).toBeUndefined()
    const two = suggestFromDiff(before, deleteBlocks(before, { label: '1-3' }, { label: '1-4' }).doc, ctx())
    expect(two).toHaveLength(1)
    expect(two[0].span).toBe(2)
  })

  it('words changed inside one paragraph stay a text suggestion even when most of it is new', () => {
    const before = doc()
    const after = replaceBlocks(before, { label: '1-3' }, null, '0-0. **Third.** Take the southern road, then turn east at the bridge.').doc
    const s = suggestFromDiff(before, after, ctx())
    expect(s).toHaveLength(1)
    expect(s[0].kind).toBe('text')
    expect(s[0].markdown).toContain('southern road')
  })

  it('a paragraph that becomes a table is a replace suggestion with the new Markdown', () => {
    const before = doc()
    const after = replaceBlocks(before, { label: '1-3' }, null, '| Route | Time |\n| --- | --- |\n| North | 0600 |\nTable: Table 0-0. Routes.').doc
    const s = suggestFromDiff(before, after, ctx())
    expect(s).toHaveLength(1)
    expect(s[0].kind).toBe('replace')
    expect(s[0].markdown).toContain('| North | 0600 |')
    expect(s[0].anchor.label).toBe('1-3')
  })

  it('a change that touches nothing makes no suggestion, and the preview lists the changes', () => {
    const before = doc()
    expect(suggestFromDiff(before, before, ctx())).toEqual([])
    const after = deleteBlocks(replaceText(before, 'at dawn', 'at dusk').doc, { label: '1-4' }, null).doc
    const s = suggestFromDiff(before, after, ctx())
    expect(s.map((x) => x.kind).sort()).toEqual(['delete', 'text'])
    const preview = previewOf(s)
    expect(preview).toContain('dusk')
    expect(preview).toContain('deleted')
  })
})

describe('accepting a suggestion applies it through the ops', () => {
  it('gives the same document as the op the agent asked for', () => {
    const before = doc()
    const cases = [
      replaceText(before, 'moves at dawn', 'moves at dusk').doc,
      insertMarkdown(before, { label: '1-2' }, 'after', '0-0. **New.** A new paragraph.').doc,
      deleteBlocks(before, { label: '1-3' }, null).doc,
      replaceBlocks(before, { label: '1-3' }, null, '0-0. **Third.** Take the southern road.').doc
    ]
    for (const wanted of cases) {
      const [s] = suggestFromDiff(before, wanted, ctx())
      const got = suggestionOp(s)(before).doc
      expect(serializeTg(got)).toBe(serializeTg(wanted))
    }
  })

  it('refuses, saying why, when the text it points at has changed or is gone', () => {
    const before = doc()
    const [s] = suggestFromDiff(before, replaceText(before, 'moves at dawn', 'moves at dusk').doc, ctx())
    const changed = replaceText(before, 'The unit moves at dawn.', 'Nothing here now.').doc
    expect(() => suggestionOp(s)(changed)).toThrow(OpError)
    expect(() => suggestionOp(s)(changed)).toThrow(/can't be applied/)
  })
})

describe('suggest_edit', () => {
  it('makes one suggestion of the kind asked for at an anchor', () => {
    const s = suggestEdit(doc(), { at: { label: '1-4' }, kind: 'replace', markdown: '0-0. **Fourth.** Report by runner.', note: 'Radios fail.' }, ctx())
    expect(s).toMatchObject({ kind: 'replace', note: 'Radios fail.', status: 'open' })
    expect(s.anchor.label).toBe('1-4')
    expect(serializeTg(suggestionOp(s)(doc()).doc)).toContain('Report by runner.')
  })

  it('says what to do when the anchor does not exist', () => {
    expect(() => suggestEdit(doc(), { at: { label: '9-9' }, kind: 'delete', markdown: '' }, ctx())).toThrow(/9-9/)
  })
})
