import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import type { PressDoc } from '@shared/tg/model'
import { deleteBlocks, insertMarkdown, moveBlocks, replaceText } from '@shared/ops/docOps'
import { blockPlainText, docText } from '@shared/review/blockText'
import { type Located, locate, locateMany, makeQuote, makeRangeQuote, refreshAnchor } from '@shared/review/quote'
import { guideText } from '../helpers'

const SRC = [
  '# Chapter 1 - First',
  '<!-- header: First -->',
  '',
  '1-1. **Alpha.** The quick brown fox jumps over the lazy dog.',
  '',
  '1-2. **Beta.** Save often and keep a backup of every project file.',
  '',
  '1-3. **Gamma.** Nothing repeats here; the plan is simple.',
  '',
  '1-4. **Delta.** Save often, then save again.',
  '',
  '1-5. **Epsilon.** The end of the chapter.',
  ''
].join('\n')

const doc = (src = SRC): PressDoc => parseTg(src)
const idOf = (d: PressDoc, label: string): string => d.blocks.find((b) => b.type === 'para' && b.label === label)!.id
const textOf = (d: PressDoc, id: string): string => blockPlainText(d.blocks.find((b) => b.id === id)!)
/** The words a located anchor covers, whichever block it starts in. */
const words = (d: PressDoc, at: Located): string => {
  const first = d.blocks.findIndex((b) => b.id === at.blockId)
  const last = d.blocks.findIndex((b) => b.id === (at.endBlockId ?? at.blockId))
  const texts = d.blocks.slice(first, last + 1).map(blockPlainText)
  texts[texts.length - 1] = texts[texts.length - 1].slice(0, at.to)
  texts[0] = texts[0].slice(at.from)
  return texts.join('\n')
}
const quoteIn = (d: PressDoc, label: string, quote: string): ReturnType<typeof makeQuote> => {
  const id = idOf(d, label)
  const at = textOf(d, id).indexOf(quote)
  if (at < 0) throw new Error(`"${quote}" is not in ${label}`)
  return makeQuote(d, id, at, at + quote.length)
}

describe('makeQuote', () => {
  it('quotes the words, with the label of the block and the text around them', () => {
    const d = doc()
    const a = quoteIn(d, '1-2', 'backup of every')
    expect(a).toEqual({
      quote: 'backup of every',
      prefix: 'og.\nBeta. Save often and keep a ',
      suffix: ' project file.\nGamma. Nothing re',
      label: '1-2'
    })
  })

  it('takes the prefix and suffix across block boundaries, in document order, up to 32 characters', () => {
    const d = doc()
    const a = quoteIn(d, '1-2', 'Beta.')
    // Beta. starts its block, so the prefix is the end of the block before it, then a line break.
    expect(a.prefix).toBe('wn fox jumps over the lazy dog.\n')
    expect(a.prefix).toHaveLength(32)
    const b = quoteIn(d, '1-2', 'project file.')
    expect(b.suffix).toBe('\nGamma. Nothing repeats here; th')
    expect(b.suffix).toHaveLength(32)
    const c = quoteIn(d, '1-3', 'Nothing')
    expect(c.prefix).toBe('p of every project file.\nGamma. ')
    expect(c.prefix).toHaveLength(32)
  })

  it('caps the prefix and the suffix at 32 characters', () => {
    const d = doc()
    const a = quoteIn(d, '1-2', 'every')
    expect(a.prefix).toHaveLength(32)
    expect(a.prefix).toBe('Save often and keep a backup of ')
    expect(a.suffix).toBe(' project file.\nGamma. Nothing re')
  })

  it('has no prefix at the very start of the document and no suffix at the very end', () => {
    const d = doc()
    const first = d.blocks[0]
    const a = makeQuote(d, first.id, 0, 5)
    expect(a.prefix).toBe('')
    // The heading's text is its title, then its header; the suffix runs on into the next block.
    expect(a.suffix).toBe('\nFirst\nAlpha. The quick brown fo')
    expect(a.suffix).toHaveLength(32)
    const last = idOf(d, '1-5')
    const t = textOf(d, last)
    expect(makeQuote(d, last, t.length - 3, t.length).suffix).toBe('')
  })

  it('has a label only for a block that has one', () => {
    const d = doc()
    expect(makeQuote(d, d.blocks[0].id, 0, 5).label).toBe('Chapter 1')
    const plain = parseTg('# Chapter 1 - X\n<!-- header: X -->\n\nJust a paragraph without a label.\n')
    expect('label' in makeQuote(plain, plain.blocks[1].id, 0, 4)).toBe(false)
  })

  it('works inside table cells, a caption and a heading', () => {
    const d = parseTg('# Chapter 1 - T\n<!-- header: T -->\n\n| Name | Role |\n| --- | --- |\n| Ana | Writer |\nTable: Table 1-1. The team.\n')
    const t = d.blocks[1]
    expect(blockPlainText(t)).toBe('Name\nRole\nAna\nWriter\nThe team.')
    const a = makeQuote(d, t.id, 'Name\nRole\nAna\nWriter\n'.length, 'Name\nRole\nAna\nWriter\nThe team.'.length)
    expect(a.quote).toBe('The team.')
    expect(a.label).toBe('Table 1-1')
    expect(words(d, locate(d, a)!)).toBe('The team.')
  })

  it('throws for a block that is not there, or an empty range', () => {
    const d = doc()
    expect(() => makeQuote(d, 'b_nope', 0, 1)).toThrow('There is no block b_nope')
    expect(() => makeQuote(d, d.blocks[1].id, 3, 3)).toThrow('The quote is empty')
  })

  it('clamps offsets to the block and accepts them in either order', () => {
    const d = doc()
    const id = idOf(d, '1-5')
    const t = textOf(d, id)
    expect(makeQuote(d, id, 5, -10).quote).toBe(t.slice(0, 5))
    expect(makeQuote(d, id, t.length - 3, t.length + 50).quote).toBe(t.slice(-3))
  })

  it('names a range of whole blocks', () => {
    const d = doc()
    const a = makeRangeQuote(d, idOf(d, '1-2'), idOf(d, '1-3'))
    expect(a.quote).toBe('Beta. Save often and keep a backup of every project file.\nGamma. Nothing repeats here; the plan is simple.')
    expect(a.label).toBe('1-2')
    expect(() => makeRangeQuote(d, idOf(d, '1-3'), idOf(d, '1-2'))).toThrow('backwards')
    expect(() => makeRangeQuote(d, 'b_x', idOf(d, '1-2'))).toThrow('b_x')
  })
})

describe('locate', () => {
  it('finds a quote where it was made', () => {
    const d = doc()
    const a = quoteIn(d, '1-3', 'Nothing repeats')
    const at = locate(d, a)!
    expect(at.blockId).toBe(idOf(d, '1-3'))
    expect(words(d, at)).toBe('Nothing repeats')
    expect(at.endBlockId).toBeUndefined()
  })

  it('finds a quote after an edit before it (a paragraph inserted above, everything renumbered)', () => {
    const d = doc()
    const a = quoteIn(d, '1-3', 'the plan is simple')
    const r = insertMarkdown(d, { label: '1-1' }, 'before', '0-0. **New.** Added above.')
    expect(r.doc.blocks.find((b) => b.id === idOf(d, '1-3'))).toMatchObject({ label: '1-4' })
    const at = locate(r.doc, a)!
    expect(at.blockId).toBe(idOf(d, '1-3'))
    expect(words(r.doc, at)).toBe('the plan is simple')
  })

  it('finds a quote after an edit inside the quote\'s block', () => {
    const d = doc()
    const a = quoteIn(d, '1-2', 'backup of every')
    const r = replaceText(d, 'Save often', 'Always save', { within: { id: idOf(d, '1-2') } })
    expect(textOf(r.doc, idOf(d, '1-2'))).toContain('Always save')
    const at = locate(r.doc, a)!
    expect(at.blockId).toBe(idOf(d, '1-2'))
    expect(words(r.doc, at)).toBe('backup of every')
    expect(at.from).toBe(textOf(r.doc, idOf(d, '1-2')).indexOf('backup of every'))
  })

  it('finds a quote when the words next to it were rewritten', () => {
    const d = doc()
    const a = quoteIn(d, '1-2', 'backup of every')
    const r = replaceText(d, 'keep a', 'make and keep one', { within: { id: idOf(d, '1-2') } })
    const r2 = replaceText(r.doc, 'project file', 'file in the project', { within: { id: idOf(d, '1-2') } })
    expect(words(r2.doc, locate(r2.doc, a)!)).toBe('backup of every')
  })

  it('finds a quote after its block moves', () => {
    const d = doc()
    const a = quoteIn(d, '1-2', 'keep a backup')
    const r = moveBlocks(d, { label: '1-2' }, null, { label: '1-5' }, 'after')
    const at = locate(r.doc, a)!
    expect(at.blockId).toBe(idOf(d, '1-2'))
    expect(r.doc.blocks.findIndex((b) => b.id === at.blockId)).toBe(r.doc.blocks.length - 1)
    expect(words(r.doc, at)).toBe('keep a backup')
  })

  it('finds a quote at the start of a block after the block moves (its prefix is the old neighbour, no longer there)', () => {
    const d = doc()
    const a = quoteIn(d, '1-3', 'Gamma.')
    const r = moveBlocks(d, { label: '1-3' }, null, { label: '1-5' }, 'after')
    expect(words(r.doc, locate(r.doc, a)!)).toBe('Gamma.')
  })

  it('finds a quote after the file was rewritten by another program (parsed again: new ids)', () => {
    const d = doc()
    const a = quoteIn(d, '1-3', 'Nothing repeats here')
    const edited = SRC
      .replace('1-1. **Alpha.**', '1-1. **A new first paragraph.** Added by an editor.\n\n1-2. **Alpha.**')
      .replace('The quick brown fox', 'The slow brown fox')
    const d2 = parseTg(edited)
    expect(d2.blocks.map((b) => b.id)).not.toContain(idOf(d, '1-3'))
    const at = locate(d2, a)!
    expect(textOf(d2, at.blockId)).toContain('Nothing repeats here')
    expect(words(d2, at)).toBe('Nothing repeats here')
  })

  it('finds a quote after the file was saved with other line endings and a different spacing', () => {
    const d = doc()
    const a = quoteIn(d, '1-5', 'The end of the chapter.')
    const d2 = parseTg(SRC.replace(/\n/g, '\r\n') + '\r\n\r\n')
    expect(words(d2, locate(d2, a)!)).toBe('The end of the chapter.')
  })

  it('is detached (null) once the quote is deleted', () => {
    const d = doc()
    const a = quoteIn(d, '1-3', 'Nothing repeats here')
    expect(locate(deleteBlocks(d, { label: '1-3' }, null).doc, a)).toBeNull()
    const r = replaceText(d, 'Nothing repeats here', 'Something else', {})
    expect(locate(r.doc, a)).toBeNull()
  })

  it('is detached when the document is empty, and for an empty quote', () => {
    const d = doc()
    expect(locate(parseTg(''), quoteIn(d, '1-3', 'Nothing'))).toBeNull()
    expect(locate(d, { quote: '', prefix: '', suffix: '' })).toBeNull()
  })

  it('picks the right one of two occurrences from the text around it', () => {
    const d = doc()
    // "Save often" is in 1-2 and in 1-4.
    const second = quoteIn(d, '1-4', 'Save often')
    const first = quoteIn(d, '1-2', 'Save often')
    expect(locate(d, second)!.blockId).toBe(idOf(d, '1-4'))
    expect(locate(d, first)!.blockId).toBe(idOf(d, '1-2'))
    // After the blocks swap places, each anchor still goes with its own paragraph.
    const r = moveBlocks(d, { label: '1-4' }, null, { label: '1-1' }, 'before')
    expect(locate(r.doc, second)!.blockId).toBe(idOf(d, '1-4'))
    expect(locate(r.doc, first)!.blockId).toBe(idOf(d, '1-2'))
  })

  it('uses the label to choose when the text around it no longer helps', () => {
    const d = doc()
    const a = { quote: 'Save often', prefix: 'zzz', suffix: 'zzz', label: '1-4' }
    expect(locate(d, a)!.blockId).toBe(idOf(d, '1-4'))
    expect(locate(d, { ...a, label: '1-2' })!.blockId).toBe(idOf(d, '1-2'))
    // No label, no context: the first one.
    expect(locate(d, { quote: 'Save often', prefix: '', suffix: '' })!.blockId).toBe(idOf(d, '1-2'))
  })

  it('weighs matching context above the label', () => {
    const d = doc()
    const good = quoteIn(d, '1-4', 'Save often')
    // Its text around it is the one in 1-4, but it says it was in 1-2 (the labels shifted).
    expect(locate(d, { ...good, label: '1-2' })!.blockId).toBe(idOf(d, '1-4'))
  })

  it('finds a quote that is several blocks (a range): the first block, and where it ends', () => {
    const d = doc()
    const a = makeRangeQuote(d, idOf(d, '1-2'), idOf(d, '1-4'))
    const at = locate(d, a)!
    expect(at.blockId).toBe(idOf(d, '1-2'))
    expect(at.endBlockId).toBe(idOf(d, '1-4'))
    expect(at.from).toBe(0)
    expect(at.to).toBe(textOf(d, idOf(d, '1-4')).length)
    expect(words(d, at)).toBe(a.quote)
  })

  it('finds a quote that is a piece of a block, ending in the next block\'s start', () => {
    const d = doc()
    const t2 = textOf(d, idOf(d, '1-2'))
    const a = { quote: `${t2.slice(-5)}\nGamma.`, prefix: '', suffix: '' }
    const at = locate(d, a)!
    expect(at.blockId).toBe(idOf(d, '1-2'))
    expect(at.endBlockId).toBe(idOf(d, '1-3'))
    expect(at.from).toBe(t2.length - 5)
    expect(at.to).toBe('Gamma.'.length)
  })

  it('does not match across the label: the text of a numbered paragraph has no "1-2." in it', () => {
    const d = doc()
    expect(docText(d).text).not.toContain('1-2.')
    expect(locate(d, { quote: '1-2. Beta', prefix: '', suffix: '' })).toBeNull()
  })

  it('locates many anchors in one pass, the same as one at a time', () => {
    const d = doc()
    const anchors = [quoteIn(d, '1-2', 'backup'), quoteIn(d, '1-3', 'simple'), { quote: 'gone', prefix: '', suffix: '' }]
    const many = locateMany(d, anchors)
    expect(many).toEqual(anchors.map((a) => locate(d, a)))
    expect(many[2]).toBeNull()
    expect(locateMany(d, [])).toEqual([])
  })
})

describe('refreshAnchor', () => {
  it('makes the anchor again from where the quote is now, so its context follows the document', () => {
    const d = doc()
    const a = quoteIn(d, '1-2', 'backup of every')
    const r = insertMarkdown(d, { label: '1-1' }, 'before', '0-0. **New.** Added above.')
    const r2 = replaceText(r.doc, 'keep a', 'keep one', {})
    const fresh = refreshAnchor(r2.doc, a)!
    expect(fresh.quote).toBe('backup of every')
    expect(fresh.prefix).toBe('.\nBeta. Save often and keep one ')
    expect(fresh.label).toBe('1-3')
    expect(refreshAnchor(r2.doc, { quote: 'gone', prefix: '', suffix: '' })).toBeNull()
  })
})

describe('on the Studio guide', () => {
  const src = guideText()
  const guide = parseTg(src)
  const para = (d: PressDoc, label: string): string => textOf(d, idOf(d, label))

  it('survives a program that inserts a paragraph, edits words elsewhere and rewrites every line ending', () => {
    const at = para(guide, '1-21').indexOf('If you close the window')
    const a = makeQuote(guide, idOf(guide, '1-21'), at, at + 'If you close the window'.length)
    expect(a.label).toBe('1-21')
    const edited = src
      .replace('1-1. **Before you start.**', '1-1. **A paragraph from outside.** Written elsewhere.\n\n1-1. **Before you start.**')
      .replace('Install the program, choose', 'Install the program, then choose')
      .replace(/\r?\n/g, '\r\n')
    const d2 = parseTg(edited)
    expect(d2.blocks.length).toBe(guide.blocks.length + 1)
    const found = locate(d2, a)!
    expect(textOf(d2, found.blockId)).toBe(para(guide, '1-21'))
    expect(words(d2, found)).toBe('If you close the window')
  })

  it('tells the two "ave often" apart (the introduction and paragraph 1-21) after an edit before both', () => {
    const intro = idOf(guide, 'I-4')
    const iAt = para(guide, 'I-4').indexOf('ave often')
    const inIntro = makeQuote(guide, intro, iAt, iAt + 'ave often'.length)
    const cAt = para(guide, '1-21').indexOf('ave often')
    const in121 = makeQuote(guide, idOf(guide, '1-21'), cAt, cAt + 'ave often'.length)
    const d2 = parseTg(src.replace('P-1. **Purpose.**', 'P-1. **Why.** A new first paragraph.\n\nP-2. **Purpose.**'))
    expect(textOf(d2, locate(d2, inIntro)!.blockId)).toBe(para(guide, 'I-4'))
    expect(textOf(d2, locate(d2, in121)!.blockId)).toBe(para(guide, '1-21'))
  })

  it('is detached when the sentence is deleted from the file', () => {
    const at = para(guide, '1-21').indexOf('If you close the window')
    const a = makeQuote(guide, idOf(guide, '1-21'), at, at + 'If you close the window'.length)
    const d2 = parseTg(src.replace('If you close the window with unsaved changes, UNSAVED CHANGES offers CANCEL, DON\'T SAVE, and SAVE.', 'Nothing else.'))
    expect(locate(d2, a)).toBeNull()
  })

  it('still reads back byte for byte: making quotes never changes the document', () => {
    makeQuote(guide, idOf(guide, '1-21'), 0, 10)
    locate(guide, { quote: 'Save often', prefix: '', suffix: '' })
    expect(serializeTg(guide)).toBe(src)
  })

  it('locates a few hundred anchors at once in a moment, each in its own paragraph', () => {
    const paras = guide.blocks.filter((b) => b.type === 'para').slice(0, 300)
    const anchors = paras.map((b) => makeQuote(guide, b.id, 0, Math.min(30, blockPlainText(b).length)))
    const t = Date.now()
    const at = locateMany(guide, anchors)
    expect(Date.now() - t).toBeLessThan(3000)
    // Each paragraph starts with its own lead-in, so each anchor goes back to its own paragraph.
    expect(at.map((x) => x?.blockId)).toEqual(paras.map((b) => b.id))
  })
})
