import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { plainText, serializeInline } from '@shared/tg/inline'
import type { Block, PressDoc } from '@shared/tg/model'
import {
  EMPTY_BLOCK, blockFields, blockPlainText, docText, editField, endPos, fieldMarkdown, fieldStarts, fieldStyles, sliceInline, startPos
} from '@shared/review/blockText'

const doc = (src: string): PressDoc => parseTg(src)
const SRC = [
  '# Chapter 1 - First',
  '<!-- header: Intro -->',
  '',
  '## Section I - Setup',
  '',
  '1-1. **Alpha.** The *quick* brown [fox](https://example.com) jumps.',
  '',
  '> A note.',
  '',
  '- Item one',
  '',
  '### A subhead',
  '',
  '<!-- widths: 40 60 -->',
  '| Name | Role |',
  '| --- | --- |',
  '| Ana | Writer |',
  'Table: Table 1-1. The team.',
  '',
  '![Figure 1-1. A view.](figures/a.png)',
  '',
  '<!-- pagebreak -->',
  '',
  '<!-- a remark -->',
  ''
].join('\n')
const d = doc(SRC)
const of = <T extends Block['type']>(type: T): Extract<Block, { type: T }> => d.blocks.find((b) => b.type === type) as Extract<Block, { type: T }>

describe('blockPlainText', () => {
  it('has the text of each kind of block, without labels or caption numbers', () => {
    expect(blockPlainText(of('part'))).toBe('First\nIntro')
    expect(blockPlainText(of('band'))).toBe('Setup')
    expect(blockPlainText(of('para'))).toBe('Alpha. The quick brown fox jumps.')
    expect(blockPlainText(of('note'))).toBe('A note.')
    expect(blockPlainText(of('bullet'))).toBe('Item one')
    expect(blockPlainText(of('subhead'))).toBe('A subhead')
    expect(blockPlainText(of('table'))).toBe('Name\nRole\nAna\nWriter\nThe team.')
    expect(blockPlainText(of('figure'))).toBe('A view.')
    expect(blockPlainText(of('comment'))).toBe('a remark')
    expect(blockPlainText(doc('# Preface\n\nP-1. **A.** B.\n').blocks[0])).toBe('Preface')
  })

  it('stands in for a block with no text (a page break, an empty paragraph) so it can still be named', () => {
    expect(blockPlainText(of('pagebreak'))).toBe(EMPTY_BLOCK)
    const empty: Block = { id: 'b_e', type: 'para', numbered: false, label: null, text: [] }
    expect(blockPlainText(empty)).toBe(EMPTY_BLOCK)
    expect(EMPTY_BLOCK).toHaveLength(1)
  })
})

describe('blockFields', () => {
  it('lists the fields in reading order, with where each starts in the block text', () => {
    const t = of('table')
    const f = blockFields(t)
    expect(f.map((x) => x.text)).toEqual(['Name', 'Role', 'Ana', 'Writer', 'The team.'])
    expect(fieldStarts(f)).toEqual([0, 5, 10, 14, 21])
    expect(blockPlainText(t).slice(21)).toBe('The team.')
    expect(blockFields(of('pagebreak'))).toEqual([])
  })

  it('writes one field back and nothing else', () => {
    const t = of('table')
    const cell = blockFields(t)[3]
    const next = cell.write!(t, 'Editor') as typeof t
    expect(next.rows[1].map(plainText)).toEqual(['Ana', 'Editor'])
    expect(next.widths).toEqual([40, 60])
    expect(next.caption).toEqual(t.caption)
    expect(t.rows[1].map(plainText)).toEqual(['Ana', 'Writer'])
    const part = blockFields(of('part'))
    expect((part[1].write!(of('part'), 'Other') as { header: string }).header).toBe('Other')
    expect(blockFields(doc('# Preface\n\nP-1. **A.** B.\n').blocks[0])[0].write).toBeUndefined()
  })

  it('reads a string as Markdown for an inline field and as the literal text for a plain-string field', () => {
    const p = of('para')
    const [f] = blockFields(p)
    const out = f.write!(p, 'Only **bold** here.') as { text: { text: string; marks?: string[] }[] }
    expect(out.text.map((r) => r.text)).toEqual(['Only ', 'bold', ' here.'])
    expect(out.text[1].marks).toEqual(['bold'])
    const c = of('comment')
    expect((blockFields(c)[0].write!(c, '**not bold**') as { text: string }).text).toBe('**not bold**')
  })
})

describe('sliceInline and editField', () => {
  const p = of('para')

  it('slices runs by plain-text offsets, keeping marks and links', () => {
    expect(serializeInline(sliceInline(p.text, 0, 6))).toBe('**Alpha.**')
    expect(serializeInline(sliceInline(p.text, 7, 16))).toBe('The *quick*')
    expect(serializeInline(sliceInline(p.text, 23, 26))).toBe('[fox](https://example.com)')
    expect(sliceInline(p.text, 5, 5)).toEqual([])
    expect(plainText(sliceInline(p.text, 0, Infinity))).toBe(plainText(p.text))
  })

  it('replaces a range of an inline field with Markdown', () => {
    const [f] = blockFields(p)
    const v = editField(f, 11, 16, 'slow') as typeof p.text
    expect(plainText(v)).toBe('Alpha. The slow brown fox jumps.')
    expect(serializeInline(editField(f, 0, 6, '**First.**') as typeof p.text)).toBe('**First.** The *quick* brown [fox](https://example.com) jumps.')
    expect(plainText(editField(f, 7, 7, 'Oh, ') as typeof p.text)).toBe('Alpha. Oh, The quick brown fox jumps.')
  })

  it('replaces a range of a plain-string field literally', () => {
    const c = of('comment')
    const [f] = blockFields(c)
    expect(editField(f, 2, 8, 'x')).toBe('a x')
    expect(editField(f, 0, 0, '**')).toBe('**a remark')
  })

  it('tells fields apart by their Markdown, and gives each character its style', () => {
    const [f] = blockFields(p)
    expect(fieldMarkdown(f)).toBe('**Alpha.** The *quick* brown [fox](https://example.com) jumps.')
    expect(fieldMarkdown(blockFields(of('comment'))[0])).toBe('a remark')
    const s = fieldStyles(f)
    expect(s).toHaveLength(f.text.length)
    expect(s[0]).toBe('b|')
    expect(s[7]).toBe('|')
    expect(s[11]).toBe('i|')
    expect(s[23]).toBe('|https://example.com')
    expect(fieldStyles(blockFields(of('comment'))[0]).every((x) => x === '')).toBe(true)
  })
})

describe('docText, startPos and endPos', () => {
  it('joins the blocks\' texts with a line break and knows where each starts', () => {
    const t = docText(d)
    expect(t.texts).toEqual(d.blocks.map(blockPlainText))
    expect(t.text).toBe(t.texts.join('\n'))
    t.starts.forEach((s, i) => expect(t.text.slice(s, s + t.texts[i].length)).toBe(t.texts[i]))
  })

  it('maps offsets in the document text to a block and an offset in it', () => {
    const t = docText(d)
    const i = 2
    expect(startPos(t, t.starts[i])).toEqual({ index: i, offset: 0 })
    expect(startPos(t, t.starts[i] + 3)).toEqual({ index: i, offset: 3 })
    expect(endPos(t, t.starts[i] + 3)).toEqual({ index: i, offset: 3 })
    // The end of a block's text, and the line break after it, which starts the next block.
    expect(endPos(t, t.starts[i] + t.texts[i].length)).toEqual({ index: i, offset: t.texts[i].length })
    expect(startPos(t, t.starts[i] + t.texts[i].length)).toEqual({ index: i + 1, offset: 0 })
    expect(endPos(t, t.starts[i + 1] + 1)).toEqual({ index: i + 1, offset: 1 })
    expect(startPos(t, 0)).toEqual({ index: 0, offset: 0 })
    const last = t.texts.length - 1
    expect(endPos(t, t.text.length)).toEqual({ index: last, offset: t.texts[last].length })
  })
})
