import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { type Anchor, editDistance, resolve } from '@shared/ops/anchors'
import type { Block } from '@shared/tg/model'
import { TG, guideText, read } from '../helpers'

const guide = parseTg(guideText())
const at = (a: Anchor): Block => {
  const r = resolve(guide, a)
  if ('error' in r) throw new Error(r.error)
  expect(guide.blocks[r.index].id).toBe(r.id)
  return guide.blocks[r.index]
}
const err = (a: Anchor, doc = guide): string => {
  const r = resolve(doc, a)
  if (!('error' in r)) throw new Error(`resolved to ${r.id}`)
  return r.error
}

describe('resolve: each form', () => {
  it('by id', () => {
    const b = guide.blocks[5]
    expect(at({ id: b.id })).toBe(b)
  })

  it('by label: paragraphs, tables, figures, chapters, appendixes, front parts, sections', () => {
    expect(at({ label: '1-23' })).toMatchObject({ type: 'para', label: '1-23' })
    expect(at({ label: 'P-1' })).toMatchObject({ type: 'para', label: 'P-1' })
    expect(at({ label: 'Table I-1' })).toMatchObject({ type: 'table', caption: { number: 'I-1' } })
    expect(at({ label: 'Figure 3-1' })).toMatchObject({ type: 'figure', caption: { number: '3-1' } })
    expect(at({ label: 'Chapter 4' })).toMatchObject({ type: 'part', num: '4', title: 'The Cut Page' })
    expect(at({ label: 'Appendix B' })).toMatchObject({ type: 'part', num: 'B' })
    expect(at({ label: 'Preface' })).toMatchObject({ type: 'front', which: 'Preface' })
    expect(at({ label: 'Introduction' })).toMatchObject({ type: 'front', which: 'Introduction' })
    expect(at({ label: 'Section 2-III' })).toMatchObject({ type: 'band', numeral: 'III' })
  })

  it('by label, forgiving case, spacing and a leading "paragraph"', () => {
    expect(at({ label: 'table i-1' })).toMatchObject({ type: 'table' })
    expect(at({ label: '  chapter   4 ' })).toMatchObject({ type: 'part', num: '4' })
    expect(at({ label: 'paragraph 3-2' })).toMatchObject({ label: '3-2' })
  })

  it('by heading: bands with or without "Section II -", subheads, part titles, case-insensitive', () => {
    expect(at({ heading: 'Section II - First Start and the System Check' })).toMatchObject({ type: 'band', numeral: 'II' })
    expect(at({ heading: 'first start and the system check' })).toMatchObject({ type: 'band', numeral: 'II' })
    expect(at({ heading: 'Getting Started' })).toMatchObject({ type: 'part', num: '1' })
    expect(at({ heading: 'Chapter 1 - Getting Started' })).toMatchObject({ type: 'part', num: '1' })
    const d = parseTg('### A Subhead\n\nText.\n')
    expect(resolve(d, { heading: 'a subhead' })).toEqual({ index: 0, id: d.blocks[0].id })
  })

  it('by quote, in plain text or in the Markdown', () => {
    expect(at({ quote: 'Bifrost Studio does not save automatically, so save often' })).toMatchObject({ label: 'I-4' })
    expect(at({ quote: '1-21. No autosave.' })).toMatchObject({ label: '1-21' })
    expect(at({ quote: '**No autosave.** Bifrost Studio' })).toMatchObject({ label: '1-21' })
    expect(at({ quote: 'Assemble an edit quickly from source clips' })).toMatchObject({ type: 'table' })
  })

  it('by quote with an occurrence', () => {
    expect(at({ quote: '(paragraph 1-23)', occurrence: 1 })).toMatchObject({ type: 'bullet' })
    expect(at({ quote: '(paragraph 1-23)', occurrence: 2 })).toMatchObject({ type: 'para', numbered: false })
    expect(at({ quote: 'save often', occurrence: 1 })).toMatchObject({ label: 'I-4' }) // "Save often" in 1-21 differs in case
  })

  it('start and end', () => {
    expect(at('start')).toBe(guide.blocks[0])
    expect(at('end')).toBe(guide.blocks.at(-1))
  })
})

describe('resolve: errors name the closest matches', () => {
  it('a paragraph past the end of its part', () => {
    expect(err({ label: '3-40' })).toBe('No paragraph 3-40. Chapter 3 has 3-1 to 3-5.')
    expect(err({ label: '1-25' })).toBe('No paragraph 1-25. Chapter 1 has 1-1 to 1-24.')
    expect(err({ label: 'P-9' })).toBe('No paragraph P-9. The Preface has P-1 to P-4.')
  })

  it('a paragraph in a part that does not exist', () => {
    expect(err({ label: '12-4' })).toBe('No paragraph 12-4. There is no Chapter 12. Closest: 1-4, 2-4, 10-4, P-4 and I-4.')
  })

  it('tables, figures, chapters, appendixes, sections and front parts', () => {
    expect(err({ label: 'Table 2-9' })).toBe('No Table 2-9. Chapter 2 has Table 2-1 to Table 2-3.')
    expect(err({ label: 'Figure 1-1' })).toBe('No Figure 1-1. Chapter 1 has no figures.')
    expect(err({ label: 'Figure 2-2' })).toBe('No Figure 2-2. Chapter 2 has only Figure 2-1.')
    expect(err({ label: 'Chapter 12' })).toBe('No Chapter 12. The chapters are 1 to 10.')
    expect(err({ label: 'Appendix C' })).toBe('No Appendix C. The appendixes are A to B.')
    expect(err({ label: 'Section 2-IX' })).toBe('No Section 2-IX. Chapter 2 has Section 2-I to Section 2-IV.')
    expect(err({ label: 'Preface' }, parseTg('# Introduction\n'))).toBe('This document has no Preface.')
    expect(err({ label: 'Chapter 1' }, parseTg('# Preface\n'))).toBe('No Chapter 1. This document has no chapters.')
  })

  it('something that is not a label', () => {
    expect(err({ label: 'Tabel 1-1' })).toBe(
      '"Tabel 1-1" is not a label in this document. Labels look like 3-12, Table 2-1, Figure 3-2, Chapter 4, Appendix B, Section 2-III or Preface. Closest: Table 1-1, Table I-1, Table 1-2, Table 1-3 and Table 1-4.')
  })

  it('a label used twice', () => {
    const d = parseTg('# Chapter 1 - X\n<!-- header: X -->\n\n1-1. A.\n\n1-1. B.\n')
    expect(err({ label: '1-1' }, d)).toMatch(/^Label 1-1 is on 2 blocks; renumber the document, or use an id \(b_.+, b_.+\)\.$/)
  })

  it('an ambiguous quote asks for an occurrence', () => {
    expect(err({ quote: '(paragraph 1-23)' })).toBe('Quote "(paragraph 1-23)" appears 2 times; add "occurrence" (1-2) or use a label.')
    expect(err({ quote: '(paragraph 1-23)', occurrence: 3 })).toBe('Quote "(paragraph 1-23)" appears 2 times; "occurrence" must be 1-2, not 3.')
    expect(err({ quote: 'save often', occurrence: 2 })).toBe('Quote "save often" appears once; "occurrence" must be 1, not 2.')
    expect(err({ quote: 'ffmpeg' })).toMatch(/^Quote "ffmpeg" appears \d+ times; add "occurrence" \(1-\d+\) or use a label\.$/)
  })

  it('a quote that is not there names near misses', () => {
    expect(err({ quote: 'SAVE OFTEN' })).toBe('Quote "SAVE OFTEN" not found exactly. Closest (case or spacing differs): I-4: "save often"; 1-21: "Save often".')
    // Rarer words weigh more: "autosave" puts 1-21 first.
    expect(err({ quote: 'autosave never happens' })).toBe('Quote "autosave never happens" not found. Closest: 1-21: "No autosave. Bifrost Studio does not save automatically o..."; 1-24: "Updates. Each time it starts, Bifrost Studio checks its r..."; 3-3: "Adjust. The INSPECTOR sliders change the photo; the origi..."; 9-11: "Add a job. The summary line shows the codec, size, format...".')
    expect(err({ quote: '' })).toBe('The quote is empty; give some exact text from the document.')
  })

  it('a heading that is not there, or matches several', () => {
    expect(err({ heading: 'Sction II - First Start and the System Check' })).toMatch(/^No heading "Sction II - First Start and the System Check"\. Closest: "Section II - First Start and the System Check"/)
    expect(err({ heading: 'Nodes' })).toBe('Heading "Nodes" matches 2 blocks (Section 6-II, Section 7-I); use a label or an id.')
  })

  it('an id that is not there', () => {
    expect(err({ id: 'b_nope' })).toMatch(/^No block with id "b_nope"\. Closest: /)
  })

  it('start and end in an empty document, and a malformed anchor', () => {
    expect(err('start', parseTg(''))).toBe('The document has no blocks yet.')
    expect(err({} as Anchor)).toBe('An anchor is {id}, {label}, {heading}, {quote}, "start" or "end".')
  })

  it('works on documents with wrong numbers, as written', () => {
    const d = parseTg(read(join(TG, 'wrong-numbers.md')))
    expect(resolve(d, { label: '4-1' })).toMatchObject({ index: 8 })
    expect(err({ label: '1-1' }, d)).toBe('No paragraph 1-1. There is no Chapter 1. Closest: 4-1, 3-1, P-2, 2-5 and 2-7.')
  })
})

describe('editDistance', () => {
  it('counts insertions, deletions and substitutions', () => {
    expect(editDistance('kitten', 'sitting')).toBe(3)
    expect(editDistance('', 'abc')).toBe(3)
    expect(editDistance('same', 'same')).toBe(0)
  })
})
