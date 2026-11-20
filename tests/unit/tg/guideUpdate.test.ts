// The guide-update scenario on the model: in Chapter 1, add a paragraph before 1-23. Every later
// 1-x label and every reference to them renumbers, and no other line of the file changes.

import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { findRefs } from '@shared/tg/refs'
import { plainText } from '@shared/tg/inline'
import { insertMarkdown } from '@shared/ops/docOps'
import { preflightSource } from '@shared/preflight/source'
import type { BlockOf } from '@shared/tg/model'
import { guideText, lineDiff } from '../helpers'

describe('guide-update: insert a paragraph before 1-23', () => {
  const src = guideText()
  const doc = parseTg(src)
  const chapter1 = (d: typeof doc): BlockOf<'para'>[] => {
    const start = d.blocks.findIndex((b) => b.type === 'part' && b.num === '1')
    const end = d.blocks.findIndex((b, i) => i > start && (b.type === 'part' || b.type === 'front'))
    return d.blocks.slice(start, end).filter((b): b is BlockOf<'para'> => b.type === 'para' && b.numbered)
  }
  const before = chapter1(doc)
  const r = insertMarkdown(doc, { label: '1-23' }, 'before', '0-0. **New.** Text.')
  const out = serializeTg(r.doc)
  const after = chapter1(r.doc)

  it('Chapter 1 ran 1-1 to 1-24 and the guide refers to 1-23 twice and 1-24 once', () => {
    expect(before.map((p) => p.label)).toEqual(Array.from({ length: 24 }, (_, k) => `1-${k + 1}`))
    const refs = findRefs(doc).filter((f) => f.kind === 'paragraph')
    expect(refs.filter((f) => f.label === '1-23')).toHaveLength(2)
    expect(refs.filter((f) => f.label === '1-24')).toHaveLength(1)
  })

  it('the new paragraph is 1-23 and the old 1-23..1-24 are now 1-24..1-25', () => {
    expect(after.map((p) => p.label)).toEqual(Array.from({ length: 25 }, (_, k) => `1-${k + 1}`))
    expect(plainText(after[22].text)).toBe('New. Text.')
    expect(r.added).toEqual([after[22].id])
    const old23 = before[22].id
    const old24 = before[23].id
    expect(after.find((p) => p.id === old23)?.label).toBe('1-24')
    expect(after.find((p) => p.id === old24)?.label).toBe('1-25')
    expect([...r.renumbered]).toEqual([['1-23', '1-24'], ['1-24', '1-25']])
    for (const p of before.slice(0, 22)) expect(after.find((a) => a.id === p.id)?.label).toBe(p.label)
  })

  it('every reference that pointed at them is updated, and nothing else is', () => {
    const refs = findRefs(r.doc).filter((f) => f.kind === 'paragraph')
    expect(refs.filter((f) => f.label === '1-24')).toHaveLength(2)
    expect(refs.filter((f) => f.label === '1-25')).toHaveLength(1)
    expect(refs.filter((f) => f.label === '1-23')).toHaveLength(0)
    expect(refs.every((f) => f.target !== null)).toBe(true)
    expect(preflightSource(r.doc).errors).toBe(0)
  })

  it('no other line of the file changed (line by line)', () => {
    // The expected file, built by hand from the original lines.
    const lines = src.split('\n')
    const at = (n: number): string => lines[n - 1]
    const expected = [...lines]
    const edit = (n: number, from: string, to: string): void => {
      expect(at(n)).toContain(from)
      expected[n - 1] = at(n).replace(from, to)
    }
    edit(24, '(paragraph 1-23)', '(paragraph 1-24)')
    edit(185, '1-23. **Change a shortcut.**', '1-24. **Change a shortcut.**')
    edit(193, '1-24. **Updates.**', '1-25. **Updates.**')
    edit(1184, '(paragraph 1-23)', '(paragraph 1-24)')
    edit(1271, '(paragraph 1-24)', '(paragraph 1-25)')
    expected.splice(184, 0, '1-23. **New.** Text.', '')
    expect(out.split('\n')).toEqual(expected)
    expect(out).toBe(expected.join('\n'))

    // The same as a line diff against the original: five lines edited in place, two lines added.
    const d = lineDiff(src, out)
    expect(d.removed).toEqual([24, 185, 193, 1184, 1271])
    expect(d.added.sort((x, y) => x - y)).toEqual([24, 185, 186, 187, 195, 1186, 1273])
  })

  it('the original document is unchanged and still writes back byte for byte', () => {
    expect(serializeTg(doc)).toBe(src)
  })
})
