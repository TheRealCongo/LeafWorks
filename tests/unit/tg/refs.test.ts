import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { findRefs, keyLabel, refsInText, replaceSpans, rewriteRefs } from '@shared/tg/refs'
import { plainText, parseInline } from '@shared/tg/inline'
import { serializeTg } from '@shared/tg/serialize'
import { deleteBlocks } from '@shared/ops/docOps'
import { preflightSource } from '@shared/preflight/source'
import type { BlockOf } from '@shared/tg/model'
import { guideText } from '../helpers'

const labels = (s: string): string[] => refsInText(s, 'text').map((r) => r.key)

describe('reference patterns', () => {
  it('finds single references of each kind', () => {
    expect(labels('see paragraph 1-23, Chapter 10, Appendix B, Figure 3-2 and Table I-1.')).toEqual(
      ['1-23', 'Chapter 10', 'Appendix B', 'Figure 3-2', 'Table I-1'])
  })

  it('finds lists and ranges of paragraphs', () => {
    expect(labels('paragraphs 1-21 and 1-22')).toEqual(['1-21', '1-22'])
    expect(labels('paragraphs 1-21, 1-22, and 1-23')).toEqual(['1-21', '1-22', '1-23'])
    expect(labels('paragraphs 1-21, 1-22 or 1-23')).toEqual(['1-21', '1-22', '1-23'])
    expect(labels('paragraphs 2-3 through 2-9')).toEqual(['2-3', '2-9'])
    expect(labels('paragraphs A-1 to A-4')).toEqual(['A-1', 'A-4'])
    expect(labels('Paragraph P-2 says so')).toEqual(['P-2'])
  })

  it('finds chapter ranges', () => {
    expect(labels('Chapters 2 through 9 each cover one page')).toEqual(['Chapter 2', 'Chapter 9'])
    expect(labels('Chapters 2 and 3')).toEqual(['Chapter 2', 'Chapter 3'])
    expect(labels('Chapters 2 to 4')).toEqual(['Chapter 2', 'Chapter 4'])
  })

  it('needs a whole label', () => {
    expect(labels('paragraph 1-234 and paragraph 1-2a, subparagraph 1-2, Tables 1-1, Appendix Bravo')).toEqual(['1-234'])
  })

  it('records spans: the label and the whole phrase', () => {
    const [a, b] = refsInText('See paragraphs 1-21 and 1-22.', 'text')
    expect([a.start, a.end, b.start, b.end]).toEqual([15, 19, 24, 28])
    expect(a.phrase).toEqual({ start: 4, end: 28 })
    expect(a.phrase).toBe(b.phrase)
  })

  it('leaves outside citations alone: a sentence with ATP, TC, FM, ADP, AR or GTA and a digit', () => {
    expect(labels('See paragraph 2-3 of FM 3-21.8.')).toEqual([])
    expect(labels('FM 3-21.8, paragraph 2-3 covers it.')).toEqual([])
    expect(labels('Per AR 25-50, see Table 1-1. Then see paragraph 1-2.')).toEqual(['1-2'])
    expect(labels('Under TC3-21 see Chapter 2.')).toEqual([])
    expect(labels('The FMA unit, see Chapter 2.')).toEqual(['Chapter 2'])
  })
})

describe('findRefs on the guide', () => {
  const doc = parseTg(guideText())
  const refs = findRefs(doc)

  it('resolves every reference', () => {
    expect(refs.filter((r) => r.target === null)).toEqual([])
    expect(refs).toHaveLength(146)
  })

  it('does not count captions as references to themselves', () => {
    const t = doc.blocks.find((b): b is BlockOf<'table'> => b.type === 'table')!
    expect(refs.filter((r) => r.id === t.id && r.field === 'caption')).toEqual([])
  })

  it('finds references in table cells', () => {
    const cell = refs.find((r) => r.label === '1-24')!
    expect(typeof cell.field).toBe('object')
    expect(doc.blocks.find((b) => b.id === cell.target)).toMatchObject({ label: '1-24' })
  })
})

describe('rewriteRefs', () => {
  it('changes only the labels, and keeps marks around them', () => {
    const doc = parseTg('# Chapter 1 - X\n<!-- header: X -->\n\n1-1. See **paragraph 1-2** and paragraphs 1-1 and 1-2.\n\n1-2. Two.\n')
    const r = rewriteRefs(doc, new Map([['1-2', '1-3']]))
    expect(r.changed).toEqual([doc.blocks[1].id])
    expect(serializeTg(r.doc)).toBe('# Chapter 1 - X\n<!-- header: X -->\n\n1-1. See **paragraph 1-3** and paragraphs 1-1 and 1-3.\n\n1-2. Two.\n')
  })

  it('rewrites references inside a hand-wrapped paragraph without unwrapping it', () => {
    const src = '# Chapter 1 - X\n<!-- header: X -->\n\n1-1. A reference to paragraph\n1-2 split over two lines,\nand Table 1-1.\n'
    const r = rewriteRefs(parseTg(src), new Map([['1-2', '1-7'], ['Table 1-1', 'Table 1-4']]))
    expect(serializeTg(r.doc)).toBe('# Chapter 1 - X\n<!-- header: X -->\n\n1-1. A reference to paragraph\n1-7 split over two lines,\nand Table 1-4.\n')
  })

  it('does not guess: a label that now names another block is marked dangling and left as written', () => {
    const doc = parseTg('# Chapter 1 - X\n<!-- header: X -->\n\n1-1. See paragraph 1-3.\n\n1-2. Two.\n')
    // 1-3 never existed; renumbering gave the old 1-2 the label 1-3.
    const r = rewriteRefs(doc, new Map([['1-1', '1-1'], ['1-2', '1-3']]))
    const p = r.doc.blocks[1] as BlockOf<'para'>
    expect(plainText(p.text)).toBe('See paragraph 1-3.')
    expect(p.danglingRefs).toEqual(['1-3'])
    // The mark goes once the reference is gone.
    const edited = { ...r.doc, blocks: r.doc.blocks.map((b) => (b.id === p.id ? { ...p, text: parseInline('See nothing.') } : b)) }
    expect((rewriteRefs(edited, new Map()).doc.blocks[1] as BlockOf<'para'>).danglingRefs).toBeUndefined()
  })

  it('a reference to a deleted paragraph becomes broken-reference and is not rewritten', () => {
    const src = '# Chapter 1 - X\n<!-- header: X -->\n\n1-1. See paragraph 1-2.\n\n1-2. Goes.\n\n1-3. Stays.\n\n- As paragraph 1-3 says.\n'
    const r = deleteBlocks(parseTg(src), { label: '1-2' }, null)
    const out = serializeTg(r.doc)
    // 1-3 became 1-2 and the reference to it followed; the reference to the deleted 1-2 is left as written...
    expect(out).toBe('# Chapter 1 - X\n<!-- header: X -->\n\n1-1. See paragraph 1-2.\n\n1-2. Stays.\n\n- As paragraph 1-2 says.\n')
    // ...and preflight says it is broken, at paragraph 1-1 only.
    const issues = preflightSource(r.doc).issues.filter((i) => i.code === 'broken-reference')
    expect(issues.map((i) => [i.at.label, i.message])).toEqual([[
      '1-1', 'paragraph 1-2 pointed at something that was deleted or renumbered, and that label now belongs to another block. Check the reference and correct it.'
    ]])
  })

  it('reports a dangling label once per block, even next to a correct reference with the same label', () => {
    const src = '# Chapter 1 - X\n<!-- header: X -->\n\n1-1. See paragraph 1-2 and paragraph 1-3.\n\n1-2. Goes.\n\n1-3. Stays.\n'
    const r = deleteBlocks(parseTg(src), { label: '1-2' }, null)
    expect(serializeTg(r.doc)).toContain('1-1. See paragraph 1-2 and paragraph 1-2.')
    expect(preflightSource(r.doc).issues.filter((i) => i.code === 'broken-reference')).toHaveLength(1)
  })

  it('a reference to the deleted last paragraph is simply broken', () => {
    const src = '# Chapter 1 - X\n<!-- header: X -->\n\n1-1. See paragraph 1-2.\n\n1-2. Goes.\n'
    const r = deleteBlocks(parseTg(src), { label: '1-2' }, null)
    expect(serializeTg(r.doc)).toBe('# Chapter 1 - X\n<!-- header: X -->\n\n1-1. See paragraph 1-2.\n')
    expect(preflightSource(r.doc).issues.filter((i) => i.code === 'broken-reference').map((i) => i.message)).toEqual([
      "paragraph 1-2 doesn't exist; correct or remove the reference."
    ])
  })

  it('leaves outside citations alone when rewriting', () => {
    const doc = parseTg('# Chapter 1 - X\n<!-- header: X -->\n\n1-1. Paragraph 1-1 of FM 3-21 differs.\n')
    expect(rewriteRefs(doc, new Map([['1-1', '1-9']])).changed).toEqual([])
  })
})

describe('ref helpers', () => {
  it('keyLabel strips the kind', () => {
    expect(['Chapter 4', 'Appendix B', 'Table 2-1', 'Figure 3-2', 'Section 2-III', '1-23'].map(keyLabel)).toEqual(['4', 'B', '2-1', '3-2', '2-III', '1-23'])
  })
  it('replaceSpans refuses a span across runs', () => {
    expect(replaceSpans(parseInline('a **b**'), [{ start: 1, end: 3, text: 'x' }])).toBeNull()
    expect(replaceSpans(parseInline('a **bc**'), [{ start: 2, end: 3, text: 'x' }])).toEqual(parseInline('a **xc**'))
  })
})
