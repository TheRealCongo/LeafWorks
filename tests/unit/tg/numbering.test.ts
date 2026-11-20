import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { appendixLetter, blockLabels, renumber, roman, seriesOf } from '@shared/tg/numbering'
import { rewriteRefs } from '@shared/tg/refs'
import type { Block } from '@shared/tg/model'
import { TG, guideText, read } from '../helpers'

const labelsOf = (blocks: Block[]): string[] => {
  const doc = { version: 1 as const, path: null, eol: '\n' as const, bom: false, finalNewline: true, meta: [], metaSrc: null, blocks }
  return [...blockLabels(doc).values()]
}

describe('renumber', () => {
  const src = read(join(TG, 'wrong-numbers.md'))
  const doc = parseTg(src)
  const r = renumber(doc)

  it('sets every derived number from the structure', () => {
    expect(labelsOf(r.doc.blocks)).toEqual([
      'Preface', 'P-1', 'Chapter 1', 'Section 1-I', '1-1', '1-2', 'Table 1-1', 'Section 1-II', '1-3', 'Figure 1-1',
      'Chapter 2', '2-1', 'Appendix A', 'A-1'
    ])
  })

  it('maps every old label to its new one, in every form', () => {
    expect(Object.fromEntries(r.map)).toEqual({
      'P-2': 'P-1',
      'Chapter 2': 'Chapter 1',
      'Section 2-III': 'Section 1-I',
      '2-5': '1-1',
      '2-7': '1-2',
      'Table 2-4': 'Table 1-1',
      'Section 2-I': 'Section 1-II',
      '4-1': '1-3',
      'Figure 2-9': 'Figure 1-1',
      'Chapter 3': 'Chapter 2',
      '3-1': '2-1',
      'Appendix C': 'Appendix A',
      'C-4': 'A-1'
    })
  })

  it('reports the blocks it changed and never changes its input', () => {
    expect(r.changed).toHaveLength(13) // every numbered block: none of them was right
    expect(serializeTg(doc)).toBe(src)
    expect(doc.blocks.find((b) => b.type === 'para')).toMatchObject({ label: 'P-2' })
  })

  it('is idempotent', () => {
    const again = renumber(r.doc)
    expect(again.changed).toEqual([])
    expect([...again.map].every(([k, v]) => k === v)).toBe(true)
  })

  it('rewrites references through the map and writes only the changed spans', () => {
    const w = rewriteRefs(r.doc, r.map)
    const out = serializeTg(w.doc)
    expect(out).toBe(src
      .replace('P-2. **Off by one.** The Preface starts at P-2; see paragraph 2-5 and Chapter 3.', 'P-1. **Off by one.** The Preface starts at P-2; see paragraph 1-1 and Chapter 2.')
      .replace('# Chapter 2 - First', '# Chapter 1 - First')
      .replace('## Section III - Opening', '## Section I - Opening')
      .replace('2-5. **First paragraph.** See paragraphs 2-7 and 2-9, and Table 2-4.', '1-1. **First paragraph.** See paragraphs 1-2 and 2-9, and Table 1-1.')
      .replace('2-7. **Second paragraph.** Table 2-4 lists things:', '1-2. **Second paragraph.** Table 1-1 lists things:')
      .replace('Table: Table 2-4. Things.', 'Table: Table 1-1. Things.')
      .replace('## Section I - Middle', '## Section II - Middle')
      .replace("4-1. **Wrong series.** Its label has Chapter 4's series. Figure 2-9 shows it.", "1-3. **Wrong series.** Its label has Chapter 4's series. Figure 1-1 shows it.")
      .replace('![Figure 2-9. A figure.]', '![Figure 1-1. A figure.]')
      .replace('# Chapter 3 - Second', '# Chapter 2 - Second')
      .replace('3-1. **Already right.** See paragraph 2-9 and Appendix C.', '2-1. **Already right.** See paragraph 2-9 and Appendix A.')
      .replace('# Appendix C - Extra', '# Appendix A - Extra')
      .replace('C-4. **Appendix paragraph.** Chapters 2 through 3 are above.', 'A-1. **Appendix paragraph.** Chapters 1 through 2 are above.'))
  })

  it('leaves the guide as it is: its numbers are right', () => {
    const g = parseTg(guideText())
    const gr = renumber(g)
    expect(gr.changed).toEqual([])
    expect(gr.doc).toBe(g)
    expect([...gr.map].every(([k, v]) => k === v)).toBe(true)
    const labeled = g.blocks.filter((b) => b.type === 'para' && b.numbered).length
    expect(labeled).toBe(209)
    expect(gr.map.size).toBe(labeled + 12 + 40 + 33 + 8) // paragraphs, parts, sections, tables, figures
  })

  it('numbers new blocks (no label yet) without a map entry for them', () => {
    const d = parseTg('# Chapter 1 - X\n<!-- header: X -->\n\n1-1. A.\n\n0-0. New.\n\n1-2. B.\n')
    const fresh = { ...d, blocks: d.blocks.map((b) => (b.type === 'para' && b.label === '0-0' ? { ...b, label: null } : b)) }
    const out = renumber(fresh)
    expect(labelsOf(out.doc.blocks)).toEqual(['Chapter 1', '1-1', '1-2', '1-3'])
    expect(Object.fromEntries(out.map)).toEqual({ 'Chapter 1': 'Chapter 1', '1-1': '1-1', '1-2': '1-3' })
  })

  it('numbers captions that had no number, and skips tables with no caption', () => {
    const d = parseTg('# Chapter 1 - X\n<!-- header: X -->\n\n| a |\n| --- |\n\n| b |\n| --- |\nTable: B.\n\n![C.](c.png)\n')
    const out = serializeTg(renumber(d).doc)
    expect(out).toContain('Table: Table 1-1. B.')
    expect(out).toContain('![Figure 1-1. C.](c.png)')
  })

  it('leaves labels before the first part alone', () => {
    const d = parseTg('3-4. Before any part.\n\n## Section IV - Early\n')
    const out = renumber(d)
    expect(labelsOf(out.doc.blocks)).toEqual(['3-4', 'Section I'])
  })

  it('does nothing for a style without TG numbering', () => {
    expect(renumber(parseTg(read(join(TG, 'wrong-numbers.md'))), { numbering: 'none' }).changed).toEqual([])
  })
})

describe('numbering helpers', () => {
  it('writes roman numerals', () => {
    expect([1, 2, 3, 4, 5, 9, 14, 40, 90, 400, 1994].map(roman)).toEqual(['I', 'II', 'III', 'IV', 'V', 'IX', 'XIV', 'XL', 'XC', 'CD', 'MCMXCIV'])
  })
  it('letters appendixes A to Z only', () => {
    expect([1, 2, 26, 27].map(appendixLetter)).toEqual(['A', 'B', 'Z', null])
  })
  it('finds the series of a label', () => {
    expect(['1-23', 'Table I-1', 'Figure 10-2', 'Section 2-III', 'A-4'].map(seriesOf)).toEqual(['1', 'I', '10', '2', 'A'])
  })
})
