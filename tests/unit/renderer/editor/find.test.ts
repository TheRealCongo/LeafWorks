// @vitest-environment jsdom
// Find: the scope ("In"), $1 to $9 in regular-expression replacements, and Replace never touching labels.
import { describe, expect, it } from 'vitest'
import type { BlockOf } from '@shared/tg/model'
import { EMPTY_FIND, expandReplacement, findMatches, matchCounts, replaceAll, replaceCurrent, setFind, findState, type FindOptions } from '@renderer/editor/find'
import { caretIn, docOf, makeEditor, textOf } from './harness'

const SRC = [
  '# Chapter 1 - One', '<!-- header: One -->', '',
  '1-1. Alpha beta. See paragraph 1-1 and Table 1-1.', '',
  '- beta in a bullet', '',
  '> A beta note', '',
  '### Beta subhead', '',
  '| Name | Note |', '| --- | --- |', '| beta | one |', '| gamma | beta two |', 'Table: Table 1-1. A beta table.', '',
  '![Figure 1-1. A beta figure.](figures/b.png)', '',
  '# Chapter 2 - Two', '<!-- header: Two -->', '',
  '2-1. More beta.', ''
].join('\n')

const opts = (o: Partial<FindOptions>): FindOptions => ({ ...EMPTY_FIND, query: 'beta', ...o })
const count = (e: ReturnType<typeof makeEditor>, o: Partial<FindOptions>): number => findMatches(e.state.doc, opts(o)).matches.length

describe('scope', () => {
  const e = makeEditor(SRC)

  it('looks in the whole document by default, case-blind', () => {
    // paragraph 1-1, bullet, note, subhead, two cells, table caption, figure caption, 2-1.
    expect(count(e, {})).toBe(9)
    expect(count(e, { matchCase: true })).toBe(8)
  })

  it('looks in one kind of block', () => {
    expect(count(e, { scope: 'para' })).toBe(2)
    expect(count(e, { scope: 'bullet' })).toBe(1)
    expect(count(e, { scope: 'note' })).toBe(1)
    expect(count(e, { scope: 'subhead' })).toBe(1)
    expect(count(e, { scope: 'band' })).toBe(0)
    expect(count(e, { scope: 'table' })).toBe(3)
    expect(count(e, { scope: 'figure' })).toBe(1)
  })

  it('looks in a range for the selection scope, and nowhere without one', () => {
    const doc = e.state.doc
    let from = 0
    let to = 0
    doc.forEach((n, pos) => {
      if (n.type.name === 'tgBullet') from = pos
      if (n.type.name === 'tgSubhead') to = pos + n.nodeSize
    })
    expect(findMatches(doc, opts({ scope: 'selection', range: { from, to } })).matches).toHaveLength(3)
    expect(findMatches(doc, opts({ scope: 'selection', range: null })).matches).toHaveLength(0)
    // A match cut by the range doesn't count.
    expect(findMatches(doc, opts({ scope: 'selection', range: { from: from + 1, to: from + 4 } })).matches).toHaveLength(0)
  })

  it('has the selection scope follow the text when matches are replaced', () => {
    const f = makeEditor(SRC)
    let from = 0
    let to = 0
    f.state.doc.forEach((n, pos) => {
      if (n.type.name === 'tgBullet') from = pos
      if (n.type.name === 'tgSubhead') to = pos + n.nodeSize
    })
    setFind(f, opts({ scope: 'selection', range: { from, to } }))
    expect(findState(f.state)!.matches).toHaveLength(3)
    expect(replaceAll(f, 'a much longer word')).toBe(3)
    // Replaced, so nothing is left in the range, and the other betas were not touched.
    expect(findState(f.state)!.matches).toHaveLength(0)
    expect(textOf(f)).toContain('- a much longer word in a bullet')
    expect(textOf(f)).toContain('1-1. Alpha beta. See')
    expect(textOf(f)).toContain('2-1. More beta.')
    expect(textOf(f)).toContain('### a much longer word subhead')
  })

  it('counts matches by top-level block for the Outline', () => {
    const f = makeEditor(SRC)
    setFind(f, opts({}))
    const counts = matchCounts(f.state)
    const byType = new Map<string, number>()
    for (const b of docOf(f).blocks) if (counts.has(b.id)) byType.set(`${b.type}${b.type === 'para' ? (b as BlockOf<'para'>).label : ''}`, counts.get(b.id)!)
    expect(Object.fromEntries(byType)).toEqual({ 'para1-1': 1, bullet: 1, note: 1, subhead: 1, table: 3, figure: 1, 'para2-1': 1 })
    setFind(f, opts({ query: '' }))
    expect(matchCounts(f.state).size).toBe(0)
  })
})

describe('groups in the replacement', () => {
  const m = { text: 'ab-12', groups: ['ab', '12', undefined] as (string | undefined)[] }

  it('expands $1 to $9, $& and $$', () => {
    expect(expandReplacement('$2:$1', m)).toBe('12:ab')
    expect(expandReplacement('[$&]', m)).toBe('[ab-12]')
    expect(expandReplacement('US$$5', m)).toBe('US$5')
    expect(expandReplacement('$1$1', m)).toBe('abab')
  })

  it('leaves a group the pattern does not have, and empties one that did not take part', () => {
    expect(expandReplacement('$4 $9', m)).toBe('$4 $9')
    expect(expandReplacement('<$3>', m)).toBe('<>')
    expect(expandReplacement('$0 $x $', m)).toBe('$0 $x $')
  })

  it('replaces with groups when regular expression is on, in one undo step', () => {
    const e = makeEditor('# Chapter 1 - One\n<!-- header: One -->\n\n1-1. Mail ann@example.com and bob@test.org today.\n')
    const before = textOf(e)
    setFind(e, { ...EMPTY_FIND, query: '(\\w+)@(\\w+)\\.(\\w+)', regex: true })
    expect(replaceAll(e, '$2.$3 ($1)')).toBe(2)
    expect(textOf(e)).toContain('1-1. Mail example.com (ann) and test.org (bob) today.')
    e.commands.undo()
    expect(textOf(e)).toBe(before)
  })

  it('reads a replacement as typed when regular expression is off', () => {
    const e = makeEditor('# Chapter 1 - One\n<!-- header: One -->\n\n1-1. Price: 5 dollars.\n')
    setFind(e, { ...EMPTY_FIND, query: 'dollars' })
    replaceAll(e, '$1 and $&')
    expect(textOf(e)).toContain('1-1. Price: 5 $1 and $&.')
  })

  it('works with lookbehind and anchors, which see the whole line', () => {
    const e = makeEditor('# Chapter 1 - One\n<!-- header: One -->\n\n1-1. Table 3 and Table 4.\n')
    setFind(e, { ...EMPTY_FIND, query: '(?<=Table )(\\d)', regex: true })
    replaceAll(e, '[$1]')
    expect(textOf(e)).toContain('1-1. Table [3] and Table [4].')
    const f = makeEditor('# Chapter 1 - One\n<!-- header: One -->\n\n1-1. one two\n')
    setFind(f, { ...EMPTY_FIND, query: '^one', regex: true, scope: 'para' })
    // The label is not text, so the start of the line is the text's own start.
    expect(findState(f.state)!.matches).toHaveLength(1)
  })

  it('replaces the current match with groups, then moves on', () => {
    const e = makeEditor('# Chapter 1 - One\n<!-- header: One -->\n\n1-1. a1 b2\n')
    setFind(e, { ...EMPTY_FIND, query: '([a-z])(\\d)', regex: true })
    replaceCurrent(e, '$2$1')
    expect(textOf(e)).toContain('1-1. 1a b2')
    expect(findState(e.state)!.matches).toHaveLength(1)
  })

  it('reports a regular expression that does not compile', () => {
    const e = makeEditor(SRC)
    setFind(e, { ...EMPTY_FIND, query: '(', regex: true })
    expect(findState(e.state)!.error).toMatch(/doesn't work/)
    expect(findState(e.state)!.matches).toEqual([])
  })
})

describe('labels are not text', () => {
  const doc = [
    '# Chapter 1 - One', '<!-- header: One -->', '',
    '## Section I - One', '',
    '1-1. See paragraph 1-1 and Table 1-1 here.', '',
    '| A | B |', '| --- | --- |', '| 1 | 2 |', 'Table: Table 1-1. Numbers.', ''
  ].join('\n')

  it('never finds a label, numeral or caption number', () => {
    const e = makeEditor(doc)
    // "1-1", "I" and the Table 1-1 caption number exist only as attributes in the editor; the paragraph text has two 1-1s.
    expect(findMatches(e.state.doc, { ...EMPTY_FIND, query: '1-1' }).matches).toHaveLength(2)
    expect(findMatches(e.state.doc, { ...EMPTY_FIND, query: 'Section', matchCase: true }).matches).toHaveLength(0)
    expect(findMatches(e.state.doc, { ...EMPTY_FIND, query: '^.', regex: true, scope: 'band' }).matches).toHaveLength(1)
  })

  it('replaces text only: labels, numerals and caption numbers stay as they were', () => {
    const e = makeEditor(doc)
    setFind(e, { ...EMPTY_FIND, query: '\\d', regex: true })
    replaceAll(e, 'N')
    const para = docOf(e).blocks.find((b) => b.type === 'para') as BlockOf<'para'>
    const band = docOf(e).blocks.find((b) => b.type === 'band') as BlockOf<'band'>
    const table = docOf(e).blocks.find((b) => b.type === 'table') as BlockOf<'table'>
    expect(para.label).toBe('1-1')
    expect(band.numeral).toBe('I')
    expect(table.caption!.number).toBe('1-1')
    const out = textOf(e)
    expect(out).toContain('## Section I - One')
    expect(out).toContain('1-1. See paragraph N-N and Table N-N here.')
    expect(out).toContain('| N | N |')
    expect(out).toContain('Table: Table 1-1. Numbers.')
    // The chapter number, also derived, is still there.
    expect(out).toContain('# Chapter 1 - One')
  })

  it('replaces a word in a table caption without touching its number, and with scope table', () => {
    const e = makeEditor(doc)
    setFind(e, { ...EMPTY_FIND, query: 'Numbers', scope: 'table' })
    replaceAll(e, 'Digits')
    expect(textOf(e)).toContain('Table: Table 1-1. Digits.')
    caretIn(e, '1-1')
    expect(textOf(e)).toContain('1-1. See paragraph 1-1')
  })
})
