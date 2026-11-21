import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { parseTg } from '../../../src/shared/tg/parse'
import { gotoTargets, headingTargets, labelTargets } from '../../../src/renderer/ui/goto'

const GUIDE = readFileSync(join(__dirname, '../../fixtures/studio-guide/ClipWorks User Guide.md'), 'utf8')
const doc = parseTg(GUIDE)

describe('go to', () => {
  it('finds a paragraph by its label, with a few words from it', () => {
    const t = labelTargets(doc, '5-12')
    expect(t).toHaveLength(1)
    expect(t[0].label).toBe('Paragraph 5-12')
    expect(t[0].detail.length).toBeGreaterThan(5)
    expect(doc.blocks.some((b) => b.id === t[0].id)).toBe(true)
    expect(labelTargets(doc, ' paragraph 5-12 ')[0].id).toBe(t[0].id)
  })

  it('finds a table by its number, typed bare or with the word', () => {
    const tables = doc.blocks.filter((b) => b.type === 'table')
    expect(tables.length).toBeGreaterThan(0)
    const first = tables[0] as Extract<(typeof doc.blocks)[number], { type: 'table' }>
    const n = first.caption!.number!
    expect(labelTargets(doc, `Table ${n}`).map((x) => x.id)).toContain(first.id)
    expect(labelTargets(doc, `table ${n}`).map((x) => x.id)).toContain(first.id)
    // Bare, it names the paragraph with that number first when there is one, then the table.
    expect(labelTargets(doc, n).map((x) => x.id)).toContain(first.id)
  })

  it('finds a part, and names nothing for a label the document does not have', () => {
    expect(labelTargets(doc, 'Chapter 2')).toHaveLength(1)
    expect(labelTargets(doc, '9-99')).toEqual([])
    expect(labelTargets(doc, 'hello there')).toEqual([])
    expect(labelTargets(doc, '')).toEqual([])
  })

  it('finds headings by any words of them, in document order, and not for one character', () => {
    const some = headingTargets(doc, 'install')
    expect(some.length).toBeGreaterThan(0)
    for (const t of some) expect(t.label.toLowerCase()).toContain('install')
    const order = doc.blocks.map((b) => b.id)
    expect(some.map((t) => order.indexOf(t.id))).toEqual([...some.map((t) => order.indexOf(t.id))].sort((a, b) => a - b))
    expect(headingTargets(doc, 'i')).toEqual([])
    expect(headingTargets(doc, 'zzzz nothing')).toEqual([])
    expect(headingTargets(doc, 'e', 3)).toEqual([])
  })

  it('keeps a block that is named by its label out of the headings', () => {
    const r = gotoTargets(doc, 'Preface')
    expect(r.labels.length).toBe(1)
    expect(r.headings.map((h) => h.id)).not.toContain(r.labels[0].id)
  })
})
