// setBlockType (Turn into) and the table row and column ops, plus the empty captions the editor asks for.
import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { findRefs } from '@shared/tg/refs'
import { plainText } from '@shared/tg/inline'
import type { Block, BlockOf, PressDoc } from '@shared/tg/model'
import {
  OpError, TEXT_BLOCK_TYPES, deleteTableColumn, deleteTableRow, insertFigure, insertTable, insertTableColumn, insertTableRow, setBlockType,
  type TextBlockType
} from '@shared/ops/docOps'
import { OPORD } from '@shared/styles/manifest'
import { deepFreeze, guideText } from '../helpers'

const guideSrc = guideText()
const guide = deepFreeze(parseTg(guideSrc))
const fails = (fn: () => unknown, code: string, message?: string | RegExp): void => {
  try {
    fn()
  } catch (e) {
    expect(e).toBeInstanceOf(OpError)
    expect((e as OpError).code).toBe(code)
    if (typeof message === 'string') expect((e as Error).message).toBe(message)
    else if (message) expect((e as Error).message).toMatch(message)
    return
  }
  throw new Error('expected the op to refuse')
}

// ---------------------------------------------------------------- setBlockType

const MIDDLE: Record<TextBlockType, string> = {
  para: '1-2. **Second.** Middle text.',
  bullet: '- **Second.** Middle text.',
  note: '> **Second.** Middle text.',
  subhead: '### **Second.** Middle text.',
  band: '## Section I - **Second.** Middle text.'
}

/** A Preface and a chapter whose second block is of type `from`; the last paragraph cites the third and the first. */
function sample(from: TextBlockType): PressDoc {
  const numbered = from === 'para'
  const src = [
    '# Preface', '', 'P-1. **Intro.** Before the chapter.', '',
    '# Chapter 1 - One', '<!-- header: One -->', '',
    '1-1. **First.** Alpha.', '',
    MIDDLE[from], '',
    `1-${numbered ? 3 : 2}. **Third.** Gamma.`, '',
    `1-${numbered ? 4 : 3}. **Fourth.** See paragraph 1-${numbered ? 3 : 2} and paragraph 1-1.`, ''
  ].join('\n')
  return deepFreeze(parseTg(src))
}

const idOf = (d: PressDoc, text: string): string => d.blocks.find((b) => JSON.stringify(b).includes(text))!.id

describe('setBlockType', () => {
  for (const from of TEXT_BLOCK_TYPES) {
    for (const to of TEXT_BLOCK_TYPES) {
      if (from === to) continue
      it(`turns ${from} into ${to}: same text and place, labels renumbered, references follow`, () => {
        const doc = sample(from)
        const before = serializeTg(doc)
        const mid = doc.blocks.find((b) => b.type === from && JSON.stringify(b).includes('Middle text'))!
        const r = setBlockType(doc, { id: mid.id }, to)
        expect(serializeTg(doc)).toBe(before)

        const nb = r.doc.blocks.find((b) => b.id === mid.id)!
        expect(nb.type).toBe(to)
        expect(r.doc.blocks.indexOf(nb)).toBe(doc.blocks.indexOf(mid))
        const text = nb.type === 'band' ? nb.title : (nb as BlockOf<'para'>).text
        expect(plainText(text)).toBe('Second. Middle text.')
        expect(text[0]).toMatchObject({ text: 'Second.', marks: ['bold'] })
        if (nb.type === 'para') expect(nb.numbered).toBe(true)
        if (nb.type === 'band') expect(nb.section).toBe(true)
        if (nb.type === 'bullet') expect(nb.level).toBe(1)

        // Labels: paragraphs count 1-1, 1-2, ... with no gaps, so everything after a numbered paragraph moves.
        const labels = r.doc.blocks.flatMap((b) => (b.type === 'para' && b.numbered && b.label?.startsWith('1-') ? [b.label] : []))
        expect(labels).toEqual(to === 'para' ? ['1-1', '1-2', '1-3', '1-4'] : ['1-1', '1-2', '1-3'])
        if (to === 'band') expect((nb as BlockOf<'band'>).numeral).toBe('I')

        // The references in the last paragraph still name the third and the first paragraph.
        const third = idOf(r.doc, 'Gamma')
        const first = idOf(r.doc, 'Alpha')
        const fourth = idOf(r.doc, 'Fourth')
        const refs = findRefs(r.doc).filter((x) => x.id === fourth)
        expect(refs.map((x) => x.target)).toEqual([third, first])
        expect(r.changed).toContain(mid.id)

        // What it writes reads back as the same blocks.
        const out = serializeTg(r.doc)
        const back = parseTg(out)
        expect(back.blocks.map((b: Block) => b.type)).toEqual(r.doc.blocks.map((b) => b.type))
        expect(serializeTg(back)).toBe(out)
      })
    }
  }

  it('does nothing when the block already has that type', () => {
    const doc = sample('note')
    const note = doc.blocks.find((b) => b.type === 'note')!
    const r = setBlockType(doc, { id: note.id }, 'note')
    expect(r.doc).toBe(doc)
    expect(r.changed).toEqual([])
  })

  it('turning a guide paragraph into a note and back writes the original file', () => {
    const p = guide.blocks.find((b) => b.type === 'para' && b.label === '1-22')!
    const note = setBlockType(guide, { id: p.id }, 'note')
    expect(note.renumbered.get('1-23')).toBe('1-22')
    expect(serializeTg(note.doc)).toContain('> **')
    const back = setBlockType(note.doc, { id: p.id }, 'para')
    expect(serializeTg(back.doc)).toBe(guideSrc)
  })

  it('numbers a paragraph made in a front part with its series, and leaves bands plain there', () => {
    const doc = deepFreeze(parseTg('# Preface\n\n- Alpha\n\n- Beta\n'))
    const para = setBlockType(doc, { id: doc.blocks[1].id }, 'para')
    expect((para.doc.blocks[1] as BlockOf<'para'>).label).toBe('P-1')
    const band = setBlockType(doc, { id: doc.blocks[2].id }, 'band').doc.blocks[2] as BlockOf<'band'>
    expect(band.section).toBe(false)
    expect(serializeTg(setBlockType(doc, { id: doc.blocks[2].id }, 'band').doc)).toContain('## Beta')
  })

  it('leaves a paragraph unnumbered before any part, and in a style that does not number', () => {
    const loose = deepFreeze(parseTg('- Alpha\n\nBeta\n'))
    expect((setBlockType(loose, { id: loose.blocks[0].id }, 'para').doc.blocks[0] as BlockOf<'para'>).numbered).toBe(false)
    const chapter = sample('bullet')
    const mid = chapter.blocks.find((b) => b.type === 'bullet')!
    const none = setBlockType(chapter, { id: mid.id }, 'para', { style: OPORD }).doc.blocks.find((b) => b.id === mid.id) as BlockOf<'para'>
    expect(none.numbered).toBe(false)
  })

  it('refuses blocks that are not one line of text, and unknown types', () => {
    const doc = sample('para')
    fails(() => setBlockType(doc, { id: doc.blocks[0].id }, 'note'), 'structure', /front part heading/)
    fails(() => setBlockType(doc, { label: 'Chapter 1' }, 'subhead'), 'structure', /chapter or appendix heading/)
    fails(() => setBlockType(guide, { label: 'Table I-1' }, 'para'), 'structure', /a table/)
    fails(() => setBlockType(doc, { id: doc.blocks[3].id }, 'figure' as TextBlockType), 'invalid', /paragraph, bullet, note, subhead or band/)
    fails(() => setBlockType(doc, { label: '9-9' }, 'note'), 'anchor')
  })
})

// ---------------------------------------------------------------- table rows and columns

const table = (d: PressDoc): BlockOf<'table'> => d.blocks.find((b) => b.type === 'table' && b.caption?.number === 'I-1') as BlockOf<'table'>
const T = { label: 'Table I-1' }

describe('table rows', () => {
  it('inserts an empty row as wide as the header, below the header or at the end', () => {
    const t0 = table(guide)
    const r = insertTableRow(guide, T, 2)
    const t = table(r.doc)
    expect(t.rows).toHaveLength(t0.rows.length + 1)
    expect(t.rows[2]).toEqual([[], [], []])
    expect(t.rows.slice(0, 2)).toEqual(t0.rows.slice(0, 2))
    expect(t.rows.slice(3)).toEqual(t0.rows.slice(2))
    expect(r.changed).toEqual([t0.id])
    expect(table(insertTableRow(guide, T, t0.rows.length).doc).rows.at(-1)).toEqual([[], [], []])
    // The file still reads back as a table of three columns.
    const back = table(parseTg(serializeTg(r.doc)))
    expect(back.rows.every((row) => row.length === 3)).toBe(true)
    expect(back.rows).toHaveLength(t.rows.length)
    expect(back.widths).toEqual([14, 12, 74])
  })

  it('refuses a row above the header, and a place the table does not have', () => {
    fails(() => insertTableRow(guide, T, 0), 'table-shape', /above the header/)
    fails(() => insertTableRow(guide, T, 99), 'table-shape', /from 1 to \d+/)
    fails(() => insertTableRow(guide, T, 1.5), 'table-shape')
    fails(() => insertTableRow(guide, { label: '1-1' }, 1), 'structure', /not a table/)
  })

  it('deletes a row but never the header', () => {
    const t0 = table(guide)
    const t = table(deleteTableRow(guide, T, 1).doc)
    expect(t.rows).toEqual([t0.rows[0], ...t0.rows.slice(2)])
    fails(() => deleteTableRow(guide, T, 0), 'table-shape', /header/)
    fails(() => deleteTableRow(guide, T, t0.rows.length), 'table-shape', /isn't one of them/)
  })
})

describe('table columns', () => {
  it('adds a column and keeps the other widths relative', () => {
    const right = table(insertTableColumn(guide, T, 3).doc)
    expect(right.widths).toEqual([14, 12, 74, 33])
    expect(right.rows.every((row) => row.length === 4)).toBe(true)
    expect(right.rows[1][3]).toEqual([])
    const left = table(insertTableColumn(guide, T, 0).doc)
    expect(left.widths).toEqual([33, 14, 12, 74])
    expect(left.rows[0].slice(1)).toEqual(table(guide).rows[0])
    const mid = table(insertTableColumn(guide, T, 1).doc)
    expect(mid.widths).toEqual([14, 33, 12, 74])
    // The old three keep their proportions whatever side the new one goes on.
    const old = (w: number[], at: number): number[] => w.filter((_x, k) => k !== at)
    expect(old(right.widths!, 3)).toEqual([14, 12, 74])
    expect(old(left.widths!, 0)).toEqual([14, 12, 74])
    expect(old(mid.widths!, 1)).toEqual([14, 12, 74])
  })

  it('leaves a table without widths without widths', () => {
    const doc = deepFreeze(parseTg('| a | b |\n| --- | --- |\n| 1 | 2 |\n'))
    const t = doc.blocks[0] as BlockOf<'table'>
    const r = insertTableColumn(doc, { id: t.id }, 1).doc.blocks[0] as BlockOf<'table'>
    expect(r.widths).toBeNull()
    expect(r.rows[0]).toHaveLength(3)
    expect(serializeTg(parseTg(serializeTg({ ...doc, blocks: [r] })))).toBe(serializeTg({ ...doc, blocks: [r] }))
  })

  it('deletes a column with its width, and keeps at least one', () => {
    const t = table(deleteTableColumn(guide, T, 1).doc)
    expect(t.widths).toEqual([14, 74])
    expect(t.rows.every((row) => row.length === 2)).toBe(true)
    expect(t.rows[0].map(plainText)).toEqual(['Page', 'What you do there'])
    const one = deepFreeze(parseTg('| a |\n| --- |\n| 1 |\n'))
    fails(() => deleteTableColumn(one, { id: one.blocks[0].id }, 0), 'table-shape', /at least one column/)
    fails(() => deleteTableColumn(guide, T, 3), 'table-shape', /isn't one of them/)
    fails(() => insertTableColumn(guide, T, 4), 'table-shape', /from 0 to 3/)
  })

  it('does not change its input', () => {
    insertTableRow(guide, T, 1)
    deleteTableRow(guide, T, 1)
    insertTableColumn(guide, T, 1)
    deleteTableColumn(guide, T, 1)
    expect(serializeTg(guide)).toBe(guideSrc)
  })
})

describe('empty captions for the editor', () => {
  it('insertTable adds a caption with no text yet, numbered like any other', () => {
    const r = insertTable(guide, { label: '1-1' }, 'after', { rows: [['A', 'B'], ['', '']] }, { emptyCaption: true })
    const t = r.doc.blocks.find((b) => b.id === r.added[0]) as BlockOf<'table'>
    expect(t.caption).toEqual({ number: '1-1', text: [] })
    const back = table2(parseTg(serializeTg(r.doc)), '1-1')
    expect(back.caption).toEqual({ number: '1-1', text: [] })
    expect(insertTable(guide, { label: '1-1' }, 'after', { rows: [['A']] }).doc.blocks.find((b) => b.type === 'table' && b.caption === null)).toBeDefined()
  })

  it('insertFigure takes an empty caption only when asked', () => {
    fails(() => insertFigure(guide, { label: '1-1' }, 'after', { path: 'figures/page-cut.png', caption: '' }), 'invalid', 'A figure needs a caption.')
    const r = insertFigure(guide, { label: '1-1' }, 'after', { path: 'figures/page-cut.png', caption: '' }, { emptyCaption: true })
    const f = r.doc.blocks.find((b) => b.id === r.added[0]) as BlockOf<'figure'>
    expect(f.caption).toEqual({ number: '1-1', text: [] })
    const back = parseTg(serializeTg(r.doc)).blocks.find((b) => b.type === 'figure' && b.path === 'figures/page-cut.png') as BlockOf<'figure'>
    expect(back.caption.number).toBe('1-1')
    expect(plainText(back.caption.text)).toBe('')
  })
})

function table2(d: PressDoc, number: string): BlockOf<'table'> {
  return d.blocks.find((b) => b.type === 'table' && b.caption?.number === number && b.rows.length === 2) as BlockOf<'table'>
}
