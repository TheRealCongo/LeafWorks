import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { analyzeSrc, parseBlocks, parseTg, runsTogether, sourceLines, splitLines } from '@shared/tg/parse'
import { contentKey } from '@shared/tg/keys'
import { getMeta } from '@shared/tg/model'
import type { Block, BlockOf } from '@shared/tg/model'
import { plainText } from '@shared/tg/inline'
import { TG, guideText, read } from '../helpers'

const fixture = (name: string): string => read(join(TG, name))
const only = <T extends Block['type']>(blocks: Block[], t: T): BlockOf<T>[] => blocks.filter((b): b is BlockOf<T> => b.type === t)

describe('parseTg on the Studio guide', () => {
  const doc = parseTg(guideText(), 'C:\\Docs\\ClipWorks User Guide.md')

  it('reads the file settings', () => {
    expect(doc.path).toBe('C:\\Docs\\ClipWorks User Guide.md')
    expect(doc.eol).toBe('\n')
    expect(doc.bom).toBe(false)
    expect(doc.finalNewline).toBe(true)
    expect(getMeta(doc, 'cover_title')).toBe('BIFROST STUDIO | USER GUIDE')
    expect(doc.metaSrc?.startsWith('---\ntitle: Bifrost Studio User Guide\n')).toBe(true)
    expect(doc.metaSrc?.endsWith('\n---')).toBe(true)
    expect(doc.lead).toBe('\n\n')
    expect(doc.tail).toBe('\n')
  })

  it('reads every kind of block the guide has', () => {
    const counts: Record<string, number> = {}
    for (const b of doc.blocks) counts[b.type] = (counts[b.type] ?? 0) + 1
    expect(counts).toEqual({ front: 2, para: 221, bullet: 204, table: 33, part: 12, band: 40, figure: 8 })
  })

  it('keeps numbers as written and splits labels from text', () => {
    const p1 = only(doc.blocks, 'para')[0]
    expect(p1).toMatchObject({ numbered: true, label: 'P-1' })
    expect(plainText(p1.text)).toBe('Purpose. This guide shows how to install Bifrost Studio and use it, from importing footage to delivering the finished file.')
    const ch1 = only(doc.blocks, 'part')[0]
    expect(ch1).toMatchObject({ kind: 'chapter', num: '1', title: 'Getting Started', header: 'Install and Setup' })
    expect(ch1.src).toBe('# Chapter 1 - Getting Started\n<!-- header: Install and Setup -->')
    const band = only(doc.blocks, 'band')[0]
    expect(band).toMatchObject({ section: true, numeral: 'I' })
    expect(plainText(band.title)).toBe('Install Bifrost Studio')
    const apps = only(doc.blocks, 'part').filter((p) => p.kind === 'appendix').map((p) => p.num)
    expect(apps).toEqual(['A', 'B'])
  })

  it('joins widths, table and caption into one table block', () => {
    const t = only(doc.blocks, 'table')[0]
    expect(t.widths).toEqual([14, 12, 74])
    expect(t.rows).toHaveLength(9)
    expect(t.rows[0].map(plainText)).toEqual(['Page', 'Keys', 'What you do there'])
    expect(t.caption?.number).toBe('I-1')
    expect(plainText(t.caption!.text)).toBe('The pages and what each is for.')
    expect(t.src!.split('\n')[0]).toBe('<!-- widths: 14 12 74 -->')
    expect(t.src!.split('\n').at(-1)).toBe('Table: Table I-1. The pages and what each is for.')
  })

  it('reads figures with their width and number', () => {
    const f = only(doc.blocks, 'figure')[0]
    expect(f).toMatchObject({ path: 'figures/page-media.png', width: 100 })
    expect(f.caption.number).toBe('2-1')
  })

  it('records spacing and source lines', () => {
    expect(doc.blocks[0].gapAfter).toBe(1)
    expect(doc.blocks[0].gapSrc).toBe('\n\n')
    const lines = sourceLines(doc)!
    expect(lines.get(doc.blocks[0].id)).toBe(11) // # Preface
    const p123 = only(doc.blocks, 'para').find((p) => p.label === '1-23')!
    expect(lines.get(p123.id)).toBe(185)
    // bullets in a list follow each other with no blank line
    const firstBullet = doc.blocks.findIndex((b) => b.type === 'bullet')
    expect(doc.blocks[firstBullet].gapAfter).toBe(0)
    expect(doc.blocks.at(-1)!.gapSrc).toBeUndefined()
  })

  it('gives each block a srcKey equal to its contentKey and fresh ids', () => {
    for (const b of doc.blocks) expect(b.srcKey).toBe(contentKey(b))
    expect(new Set(doc.blocks.map((b) => b.id)).size).toBe(doc.blocks.length)
    expect(doc.blocks[0].id).toMatch(/^b_/)
  })
})

describe('parseTg on the small fixtures', () => {
  it('reads CRLF, keeping the line ending', () => {
    const doc = parseTg(fixture('crlf.md'))
    expect(doc.eol).toBe('\r\n')
    expect(doc.metaSrc).toContain('\r\n')
    const wrapped = only(doc.blocks, 'para').find((p) => p.label === '1-1')!
    expect(wrapped.src).toBe('1-1. **First.** A paragraph that is\r\nwrapped by hand across\r\nthree lines.')
    expect(plainText(wrapped.text)).toBe('First. A paragraph that is wrapped by hand across three lines.')
  })

  it('reads a BOM and still finds the front matter', () => {
    const doc = parseTg(fixture('bom.md'))
    expect(doc.bom).toBe(true)
    expect(getMeta(doc, 'title')).toBe('BOM Sample')
  })

  it('knows when there is no final newline', () => {
    const doc = parseTg(fixture('no-final-newline.md'))
    expect(doc.finalNewline).toBe(false)
    expect(doc.tail).toBe('')
  })

  it('reads hand-wrapped paragraphs, a label alone on its line, and indented lines', () => {
    const paras = only(parseTg(fixture('wrapped.md')).blocks, 'para')
    expect(paras.map((p) => p.label)).toEqual([null, '1-1', '1-2', '1-3', '1-4'])
    expect(plainText(paras[0].text)).toBe('This deck is wrapped by hand over two lines.')
    expect(plainText(paras[2].text)).toBe('Label alone. The label sits on its own line and the text follows on the next lines, as some writers like.')
    expect(plainText(paras[4].text)).toBe('Indented. Leading spaces are stripped but kept in the source.')
    expect(paras[4].src!.startsWith('   1-4.')).toBe(true)
  })

  it('reads multi-line notes and bullets with continuation lines', () => {
    const doc = parseTg(fixture('notes-bullets.md'))
    const note = only(doc.blocks, 'note')[0]
    expect(plainText(note.text)).toBe('A note that runs over three lines   in the source.')
    expect(only(doc.blocks, 'bullet').map((b) => [b.level, plainText(b.text)])).toEqual([
      [1, 'A first bullet whose text continues on an indented line.'],
      [1, 'A second bullet.'],
      [2, 'A level-two bullet with a continuation.'],
      [2, 'Another level-two bullet.'],
      [1, 'One space of indent is still level one.'],
      [1, 'Back to level one, see paragraph 1-1.']
    ])
  })

  it('reads tables with and without widths, captions and blank lines between them', () => {
    const tables = only(parseTg(fixture('tables.md')).blocks, 'table')
    expect(tables.map((t) => t.widths)).toEqual([[20, 30, 50], [40, 60], null, null, [33.5, 66.5]])
    expect(tables.map((t) => t.caption?.number ?? null)).toEqual(['1-1', '1-2', '1-3', null, '1-4'])
    expect(tables[0].rows[2].map(plainText)).toEqual(['a2', '', 'see paragraph 1-2'])
    expect(tables[1].src).toBe('<!-- widths: 40 60 -->\n\n| Key | Value |\n|---|---|\n| x | y |\n\nTable: Table 1-2. Apart.')
  })

  it('reads figures with and without a width', () => {
    const figs = only(parseTg(fixture('figures.md')).blocks, 'figure')
    expect(figs.map((f) => [f.width, f.caption.number, f.path])).toEqual([
      [100, '1-1', 'figures/full.png'], [50, '1-2', 'figures/half.png'], [100, '1-3', 'figures/hundred.png'], [100, null, 'figures/plain.png']
    ])
  })

  it('keeps comments and page breaks, and an unclosed comment is still one line', () => {
    const doc = parseTg(fixture('comments.md'))
    expect(doc.blocks.map((b) => b.type)).toEqual([
      'comment', 'part', 'para', 'comment', 'para', 'pagebreak', 'para', 'comment', 'bullet', 'pagebreak', 'comment'
    ])
    expect(only(doc.blocks, 'comment').map((c) => c.text)).toEqual([
      'An editorial comment before the first part.', 'a comment in the middle splits the paragraph', 'unfinished comment',
      'header text without a colon is just a comment'
    ])
  })

  it('keeps unsupported markup as raw blocks', () => {
    const doc = parseTg(fixture('raw.md'))
    const raws = only(doc.blocks, 'raw').map((r) => r.text)
    expect(raws).toEqual([
      '```\ncode *not* parsed\n  | not a table |\n```',
      "#### A heading TG doesn't have",
      '* A star bullet.',
      '\t- A tab-indented bullet.',
      '<!-- widths: 10 90 -->',
      '<!-- header: Stray -->'
    ])
    // An opening fence that never closes is paragraph text, as build_guide.py reads it.
    expect(plainText(only(doc.blocks, 'para').at(-1)!.text)).toBe('```not closed, so this is paragraph text')
  })

  it('reads a document with no front matter', () => {
    const doc = parseTg(fixture('no-front-matter.md'))
    expect(doc.meta).toEqual([])
    expect(doc.metaSrc).toBeNull()
    expect(doc.lead).toBe('\n')
    expect(doc.blocks.map((b) => b.type)).toEqual(['front', 'para', 'band', 'para'])
  })

  it('counts blank lines, whitespace-only lines included', () => {
    const doc = parseTg(fixture('spacing.md'))
    expect(doc.blocks.map((b) => b.gapAfter)).toEqual([3, 1, 1, 1, 0, 2, 3])
    expect(doc.blocks[1].gapSrc).toBe('\n   \n')
    expect(doc.tail).toBe('\n\n\n\n')
  })

  it('keeps each line ending in a file that mixes them', () => {
    const src = fixture('mixed-eol.md')
    const doc = parseTg(src)
    expect(doc.eol).toBe('\r\n')
    expect(doc.blocks.map((b) => b.src).join('')).not.toBe('')
  })

  it('treats a caption that is not after a table as a paragraph', () => {
    const doc = parseTg('# Chapter 1 - X\n<!-- header: X -->\n\nTable: Table 1-1. Lost.\n')
    expect(doc.blocks[1]).toMatchObject({ type: 'para', numbered: false })
    expect(plainText((doc.blocks[1] as BlockOf<'para'>).text)).toBe('Table: Table 1-1. Lost.')
  })

  it('reads labels on any series, as written', () => {
    const doc = parseTg('# Chapter 3 - X\n<!-- header: X -->\n\n4-2. Wrong series.\n\nP-1.Missing space is text.\n')
    const paras = only(doc.blocks, 'para')
    expect(paras.map((p) => [p.numbered, p.label])).toEqual([[true, '4-2'], [false, null]])
  })

  it('reads front matter as build_guide.py does: comments, blank lines, colons in values, missing values', () => {
    const doc = parseTg('---\n# a comment\n\ntitle: A: B\nnovalue\nempty:\n---\n')
    expect(doc.meta).toEqual([{ key: 'title', value: 'A: B' }, { key: 'novalue', value: '' }, { key: 'empty', value: '' }])
    // An opening --- with no closing one is not front matter (build_guide.py would stop).
    expect(parseTg('---\ntitle: x\n').metaSrc).toBeNull()
    // The closing line must be exactly ---.
    expect(parseTg('---\ntitle: x\n--- \n').metaSrc).toBeNull()
  })

  it('reads widths numbers as Python float() does, and keeps unreadable ones as raw', () => {
    expect(only(parseTg('<!-- widths: 1. .5 -->\n| a | b |\n').blocks, 'table')[0].widths).toEqual([1, 0.5])
    expect(parseTg('<!-- widths: 1..2 -->\n| a |\n').blocks[0].type).toBe('raw')
  })

  it('handles empty and blank files', () => {
    expect(parseTg('').blocks).toEqual([])
    expect(parseTg('\n\n').lead).toBe('\n\n')
  })
})

describe('parseBlocks, analyzeSrc, runsTogether, splitLines', () => {
  it('parses a Markdown fragment into new blocks without source', () => {
    const blocks = parseBlocks('0-0. **New.** Text.\n\n- a\n- b')
    expect(blocks.map((b) => b.type)).toEqual(['para', 'bullet', 'bullet'])
    expect(blocks[0]).toMatchObject({ numbered: true, label: '0-0' })
    expect(blocks.every((b) => b.src === undefined)).toBe(true)
  })

  it('re-reads one block with offsets', () => {
    const a = analyzeSrc('1-2. See\nparagraph 1-1.')!
    expect(a.block.type).toBe('para')
    expect(a.tracking.derived).toEqual([{ start: 0, end: 3 }])
    expect(analyzeSrc('a\n\nb')).toBeNull()
  })

  it('knows when two blocks would run together without a blank line', () => {
    expect(runsTogether('one', 'two')).toBe(true)
    expect(runsTogether('- one', '  indented')).toBe(true)
    expect(runsTogether('> a', '> b')).toBe(true)
    expect(runsTogether('| a |', '| b |')).toBe(true)
    expect(runsTogether('- one', '- two')).toBe(false)
    expect(runsTogether('Table: X', 'text')).toBe(false)
    expect(runsTogether('text', '```\ncode\n```')).toBe(false)
  })

  it('splits on LF with CR belonging to the line break', () => {
    const lines = splitLines('a\r\nb\n\r\n c ')
    expect(lines.map((l) => [l.text, l.s])).toEqual([['a', 'a'], ['b', 'b'], ['', ''], [' c ', 'c']])
    expect(lines[0].next).toBe(3)
  })
})
