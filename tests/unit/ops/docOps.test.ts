import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { findRefs } from '@shared/tg/refs'
import { blockLabels } from '@shared/tg/numbering'
import { plainText } from '@shared/tg/inline'
import type { BlockOf, PressDoc } from '@shared/tg/model'
import {
  OpError, deleteBlocks, insertFigure, insertMarkdown, insertTable, moveBlocks, renumberOp, replaceBlocks, replaceText, setMeta
} from '@shared/ops/docOps'
import { preflightSource } from '@shared/preflight/source'
import { PAPER_STYLE } from '@shared/styles/manifest'
import { TG, deepFreeze, guideText, read } from '../helpers'

const guideSrc = guideText()
const guide = deepFreeze(parseTg(guideSrc))
const small = (src: string): PressDoc => deepFreeze(parseTg(src))
const labels = (d: PressDoc): string[] => [...blockLabels(d).values()]
const paraLabels = (d: PressDoc, series: string): string[] => labels(d).filter((l) => l.startsWith(`${series}-`))
const fails = (fn: () => unknown, code: string, message: string | RegExp): void => {
  try {
    fn()
  } catch (e) {
    expect(e).toBeInstanceOf(OpError)
    expect((e as OpError).code).toBe(code)
    if (typeof message === 'string') expect((e as Error).message).toBe(message)
    else expect((e as Error).message).toMatch(message)
    return
  }
  throw new Error('expected the op to refuse')
}
const CH = '# Chapter 1 - One\n<!-- header: One -->\n\n'

describe('ops are pure', () => {
  it('never change their input (the guide is deep-frozen) and leave it writing back byte for byte', () => {
    insertMarkdown(guide, { label: '2-4' }, 'after', '0-0. **X.** Y.')
    replaceBlocks(guide, { label: '1-21' }, null, '0-0. **Z.** Z.')
    replaceText(guide, 'Save often.', 'Save often!')
    deleteBlocks(guide, { label: '1-2' }, null)
    moveBlocks(guide, { label: '1-21' }, null, { label: '1-22' }, 'after')
    setMeta(guide, { title: 'X' })
    insertFigure(guide, { label: '1-1' }, 'after', { path: 'f.png', caption: 'F.' })
    insertTable(guide, { label: '1-1' }, 'after', { rows: [['a']] })
    renumberOp(guide)
    expect(serializeTg(guide)).toBe(guideSrc)
  })
})

describe('insertMarkdown', () => {
  it('inserts after 2-4 in the guide: later 2-x labels and references to them move up by one', () => {
    const r = insertMarkdown(guide, { label: '2-4' }, 'after', '0-0. **Agent paragraph.** Inserted after 2-4.')
    expect(paraLabels(r.doc, '2')).toHaveLength(paraLabels(guide, '2').length + 1)
    expect(r.renumbered.get('2-5')).toBe('2-6')
    expect(r.renumbered.get('2-13')).toBe('2-14')
    expect([...r.renumbered.keys()].every((k) => /^2-\d+$/.test(k))).toBe(true)
    const p = r.doc.blocks.find((b) => b.id === r.added[0]) as BlockOf<'para'>
    expect(p.label).toBe('2-5')
    // "paragraph 2-13" appears four times in the guide; each now reads 2-14.
    const out = serializeTg(r.doc)
    expect(out.match(/paragraph 2-14\b/g)).toHaveLength(4)
    expect(out.match(/paragraph 2-13\b/g)).toBeNull()
    expect(findRefs(r.doc).every((x) => x.target !== null)).toBe(true)
    expect(r.changed.length).toBeGreaterThan(10)
    expect(r.changed).not.toContain(p.id)
  })

  it('numbers new tables, figures, sections and chapters too', () => {
    const md = '## Section IX - New section\n\n0-0. **T.** Table 0-0 is new:\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\nTable: Table 0-0. New.\n\n![Figure 0-0. New.](n.png){width=50}'
    const r = insertMarkdown(guide, { heading: 'Install Bifrost Studio' }, 'before', md)
    const added = r.added.map((id) => blockLabels(r.doc).get(id))
    expect(added).toEqual(['Section 1-I', '1-1', 'Table 1-1', 'Figure 1-1'])
    expect(r.renumbered.get('Section 1-I')).toBe('Section 1-II')
    expect(r.renumbered.get('Table 1-1')).toBe('Table 1-2')
    // References to the old Table 1-1 follow it; the new paragraph's own "Table 0-0" names nothing yet.
    expect(serializeTg(r.doc)).toContain('Table 1-2 lists each part:')
  })

  it('inserts a new chapter, and later chapters and their references renumber', () => {
    const r = insertMarkdown(guide, { label: 'Chapter 3' }, 'before', '# Chapter 0 - New Chapter\n<!-- header: New -->\n\n0-0. **New.** Text.')
    expect(r.renumbered.get('Chapter 3')).toBe('Chapter 4')
    expect(r.renumbered.get('Chapter 10')).toBe('Chapter 11')
    expect(r.renumbered.get('3-1')).toBe('4-1')
    expect(r.renumbered.get('Table 10-1')).toBe('Table 11-1')
    const out = serializeTg(r.doc)
    expect(out).toContain('# Chapter 3 - New Chapter\n<!-- header: New -->\n\n3-1. **New.** Text.')
    expect(out).toContain('Chapter 1 gets you started. Chapters 2 through 10 each cover one page')
    expect(out).toContain('Chapter 11 collects the AI tools and agents')
    expect(preflightSource(r.doc).errors).toBe(0)
  })

  it('appends at the end and prepends at the start', () => {
    const d = small(`${CH}1-1. A.\n`)
    expect(serializeTg(insertMarkdown(d, 'end', 'after', '0-0. B.').doc)).toBe(`${CH}1-1. A.\n\n1-2. B.\n`)
    expect(serializeTg(insertMarkdown(d, 'start', 'before', '<!-- note -->').doc)).toBe(`<!-- note -->\n\n${CH}1-1. A.\n`)
    expect(serializeTg(insertMarkdown(parseTg(''), 'end', 'after', 'Hello.', { style: PAPER_STYLE }).doc)).toBe('Hello.')
  })

  it('keeps an unlabeled paragraph unlabeled', () => {
    const r = insertMarkdown(small(`${CH}1-1. A.\n`), { label: '1-1' }, 'after', 'Plain.')
    expect(serializeTg(r.doc)).toBe(`${CH}1-1. A.\n\nPlain.\n`)
    expect(r.renumbered.size).toBe(0)
  })

  it('refuses a paragraph before the first part when the style requires parts', () => {
    fails(() => insertMarkdown(guide, 'start', 'before', 'Loose text.'), 'structure',
      'In the Guide style every block belongs to a part, and this would put a paragraph before the first one. Insert it after a heading (Preface, Introduction or a chapter), or start the Markdown with a heading.')
    // ...but not in a style where parts are optional, nor a comment, nor Markdown that starts with a heading.
    expect(insertMarkdown(guide, 'start', 'before', 'Loose text.', { style: PAPER_STYLE }).added).toHaveLength(1)
    expect(insertMarkdown(guide, 'start', 'before', '<!-- editorial -->').added).toHaveLength(1)
    expect(insertMarkdown(guide, 'start', 'before', '# Introduction\n\nI-1. New.').added).toHaveLength(2)
  })

  it('refuses empty Markdown, a bad anchor and a table row of the wrong length', () => {
    fails(() => insertMarkdown(guide, 'end', 'after', '\n\n'), 'empty', 'The Markdown has no blocks in it.')
    fails(() => insertMarkdown(guide, { label: '3-40' }, 'after', 'x'), 'anchor', 'No paragraph 3-40. Chapter 3 has 3-1 to 3-5.')
    fails(() => insertMarkdown(guide, 'end', 'after', '| a | b |\n| --- | --- |\n| 1 |'), 'table-shape',
      'Table 1 in the Markdown: row 2 has 1 cell but the header has 2. Give every row 2.')
    fails(() => insertMarkdown(guide, 'end', 'after', 'Text.\n\n| a |\n\n| a | b |\n| 1 |'), 'table-shape',
      'Table 2 in the Markdown: row 2 has 1 cell but the header has 2. Give every row 2.')
  })
})

describe('replaceBlocks', () => {
  it('replaces a paragraph: same id, same label, references unchanged', () => {
    const r = replaceBlocks(guide, { label: '1-21' }, null, '0-0. **No autosave.** Save often; nothing is saved for you.')
    const old = guide.blocks.find((b) => b.type === 'para' && b.label === '1-21')!
    expect(r.changed).toEqual([old.id])
    expect(r.added).toEqual([])
    expect(r.removed).toEqual([])
    expect(r.renumbered.size).toBe(0)
    const out = serializeTg(r.doc)
    expect(out.split('\n').filter((l, k) => l !== guideSrc.split('\n')[k])).toEqual(['1-21. **No autosave.** Save often; nothing is saved for you.'])
  })

  it('writes the file back unchanged when the replacement is the same text', () => {
    const same = guideSrc.split('\n').find((l) => l.startsWith('1-21. '))!
    const r = replaceBlocks(guide, { label: '1-21' }, null, same.replace('1-21.', '0-0.'))
    expect(r.changed).toEqual([])
    expect(serializeTg(r.doc)).toBe(guideSrc)
  })

  it('replaces a range with fewer blocks: later labels close up, and references to the dropped one dangle', () => {
    const d = small(`${CH}1-1. See paragraph 1-3.\n\n1-2. Two.\n\n1-3. Three.\n\n1-4. Four, after paragraph 1-3.\n`)
    const r = replaceBlocks(d, { label: '1-2' }, { label: '1-3' }, '0-0. Merged.')
    expect(r.removed).toHaveLength(1)
    expect(serializeTg(r.doc)).toBe(`${CH}1-1. See paragraph 1-3.\n\n1-2. Merged.\n\n1-3. Four, after paragraph 1-3.\n`)
    expect(preflightSource(r.doc).issues.filter((i) => i.code === 'broken-reference')).toHaveLength(2)
  })

  it('refuses to replace a heading with something that is not a heading while the part has blocks', () => {
    fails(() => replaceBlocks(guide, { label: 'Chapter 3' }, null, 'Text.'), 'structure', /^Chapter 3 still has \d+ blocks after the range\. Replace them too/)
    const r = replaceBlocks(guide, { label: 'Chapter 3' }, null, '# Chapter 3 - Still Photos\n<!-- header: Photos -->')
    expect(r.changed).toHaveLength(1)
    expect(serializeTg(r.doc)).toContain('# Chapter 3 - Still Photos\n<!-- header: Photos -->\n\nAdjust, rate')
  })
})

describe('replaceText', () => {
  it('replaces one match', () => {
    const r = replaceText(guide, 'up to 150 steps', 'up to 200 steps')
    expect(r.changed).toHaveLength(1)
    expect(serializeTg(r.doc)).toBe(guideSrc.replace('up to 150 steps', 'up to 200 steps'))
  })

  it('refuses several matches without all, and replaces them all with it', () => {
    fails(() => replaceText(guide, 'Bifrost Studio', 'Studio'), 'ambiguous', /^"Bifrost Studio" appears \d+ times; pass all: true, or narrow it with "within"\.$/)
    const r = replaceText(guide, 'MEDIA STORAGE', 'MEDIA BROWSER', { all: true })
    // The edited figure is written in canonical form, which leaves {width=100} off (Writing it back, rule 3).
    expect(serializeTg(r.doc)).toBe(guideSrc.replace(/MEDIA STORAGE/g, 'MEDIA BROWSER').replace('(figures/page-media.png){width=100}', '(figures/page-media.png)'))
  })

  it('narrows to a part, a section, or one block with within', () => {
    const inCh1 = replaceText(guide, 'Bifrost Studio', 'BS', { within: { label: 'Chapter 1' }, all: true })
    expect(inCh1.changed.length).toBeGreaterThan(5)
    expect(inCh1.changed.every((id) => {
      const i = guide.blocks.findIndex((b) => b.id === id)
      return i > guide.blocks.findIndex((b) => b.type === 'part') && i < guide.blocks.findIndex((b) => b.type === 'part' && b.num === '2')
    })).toBe(true)
    expect(replaceText(guide, 'Bifrost Studio', 'BS', { within: { label: '1-1' }, all: true }).changed).toHaveLength(1)
    fails(() => replaceText(guide, 'Bifrost Studio', 'BS', { within: { label: '1-1' } }), 'ambiguous', '"Bifrost Studio" appears 2 times in that range; pass all: true, or narrow it with "within".')
    const sec = replaceText(guide, 'installer', 'Installer', { within: { heading: 'Install Bifrost Studio' }, all: true })
    expect(sec.changed.length).toBeGreaterThan(0)
  })

  it('matches Markdown, so bold text can be changed', () => {
    const r = replaceText(guide, '**No autosave.**', '**No automatic saving.**')
    expect(serializeTg(r.doc)).toBe(guideSrc.replace('**No autosave.**', '**No automatic saving.**'))
  })

  it('says when there is no match, with a hint for a case difference', () => {
    fails(() => replaceText(guide, 'NO AUTOSAVE', 'x'), 'not-found', '"NO AUTOSAVE" was not found. Did you mean "No autosave"? Matching is exact, case included.')
    fails(() => replaceText(guide, 'zebra crossing', 'x'), 'not-found', '"zebra crossing" was not found.')
    fails(() => replaceText(guide, '', 'x'), 'invalid', 'The text to find is empty.')
  })

  it('refuses a line break, and a pipe in a table cell', () => {
    fails(() => replaceText(guide, 'up to 150 steps', 'up to\n150'), 'invalid', 'The replacement has a line break, which would split the block; use replace_blocks to change the structure.')
    fails(() => replaceText(guide, 'Shift+1 |', 'x'), 'not-found', /was not found/)
    fails(() => replaceText(guide, 'Browse drives', 'Browse | drives'), 'invalid', 'A table cell can\'t contain "|".')
  })

  it('does not renumber', () => {
    const d = small(read(join(TG, 'wrong-numbers.md')))
    const r = replaceText(d, 'Off by one', 'Still off')
    expect(r.renumbered.size).toBe(0)
    expect(labels(r.doc)).toEqual(labels(d))
  })
})

describe('deleteBlocks', () => {
  it('deletes a paragraph; later labels and references follow', () => {
    const r = deleteBlocks(guide, { label: '1-20' }, null)
    expect(r.removed).toHaveLength(1)
    expect(r.renumbered.get('1-21')).toBe('1-20')
    const out = serializeTg(r.doc)
    expect(out).toContain('so save often (paragraph 1-20).')
    // paragraph 1-17 referred to the deleted 1-20 ("EXPORT ARCHIVE... (paragraph 1-20)"); it now names 1-21's
    // old paragraph, so it is reported, not silently changed.
    expect(preflightSource(r.doc).issues.filter((i) => i.code === 'broken-reference').map((i) => i.at.label)).toEqual(['1-17'])
  })

  it('deletes a whole chapter, and later chapters renumber', () => {
    const ch3 = guide.blocks.findIndex((b) => b.type === 'part' && b.num === '3')
    const ch4 = guide.blocks.findIndex((b) => b.type === 'part' && b.num === '4')
    const r = deleteBlocks(guide, { label: 'Chapter 3' }, { id: guide.blocks[ch4 - 1].id })
    expect(r.removed).toHaveLength(ch4 - ch3)
    expect(r.renumbered.get('Chapter 4')).toBe('Chapter 3')
    expect(r.renumbered.get('Chapter 10')).toBe('Chapter 9')
    expect(serializeTg(r.doc)).toContain('Chapter 9 collects the AI tools and agents')
  })

  it('refuses to delete a heading without the rest of its part', () => {
    fails(() => deleteBlocks(guide, { label: 'Chapter 3' }, null), 'structure',
      /^Chapter 3 still has \d+ blocks after the range\. Delete them too \(set "to" to the last block of the part\), or move them out first\.$/)
    fails(() => deleteBlocks(guide, { label: paraLabels(guide, '2').at(-1)! }, { label: 'Chapter 3' }), 'structure', /^Chapter 3 still has/)
    fails(() => deleteBlocks(guide, { label: '1-3' }, { label: '1-2' }), 'anchor', '"to" comes before "from"; give the range in document order.')
  })
})

describe('moveBlocks', () => {
  it('moves a paragraph after another: labels and references follow the paragraph', () => {
    const r = moveBlocks(guide, { label: '1-21' }, null, { label: '1-22' }, 'after')
    expect(Object.fromEntries(r.renumbered)).toEqual({ '1-21': '1-22', '1-22': '1-21' })
    const out = serializeTg(r.doc)
    expect(out).toContain('so save often (paragraph 1-22).')
    expect(out).toContain('1-21. **Settings.**')
    expect(preflightSource(r.doc).errors).toBe(0)
  })

  it('moves a whole chapter before another chapter', () => {
    const ch2 = guide.blocks.findIndex((b) => b.type === 'part' && b.num === '2')
    const ch3 = guide.blocks.findIndex((b) => b.type === 'part' && b.num === '3')
    const r = moveBlocks(guide, { label: 'Chapter 3' }, { id: guide.blocks[guide.blocks.findIndex((b) => b.type === 'part' && b.num === '4') - 1].id }, { label: 'Chapter 2' }, 'before')
    expect(r.renumbered.get('Chapter 3')).toBe('Chapter 2')
    expect(r.renumbered.get('Chapter 2')).toBe('Chapter 3')
    expect(r.renumbered.get('Figure 3-1')).toBe('Figure 2-1')
    expect(r.doc.blocks[ch2].id).toBe(guide.blocks[ch3].id)
    expect(preflightSource(r.doc).errors).toBe(0)
  })

  it('refuses to move a heading alone, into the middle of a part, or onto itself', () => {
    fails(() => moveBlocks(guide, { label: 'Chapter 3' }, null, { label: 'Chapter 2' }, 'before'), 'structure', /^Chapter 3 still has/)
    const end3 = { id: guide.blocks[guide.blocks.findIndex((b) => b.type === 'part' && b.num === '4') - 1].id }
    fails(() => moveBlocks(guide, { label: 'Chapter 3' }, end3, { label: '2-4' }, 'after'), 'structure',
      'A part can only move to just before another part or to the end of the document; pick a chapter, appendix, Preface or Introduction heading as the target, with "before".')
    fails(() => moveBlocks(guide, { label: '1-1' }, { label: '1-3' }, { label: '1-2' }, 'after'), 'structure', 'The target is inside the blocks being moved; pick a block outside the range.')
  })

  it('keeps the moved block\'s source when only its label changes', () => {
    const d = small(`${CH}1-1. A\nwrapped.\n\n1-2. B.\n`)
    const r = moveBlocks(d, { label: '1-1' }, null, { label: '1-2' }, 'after')
    expect(serializeTg(r.doc)).toBe(`${CH}1-1. B.\n\n1-2. A\nwrapped.\n`)
  })
})

describe('setMeta', () => {
  it('sets, adds and removes keys', () => {
    const r = setMeta(guide, { title: 'New Title', release: 'unit', author: null })
    expect(r.doc.meta.map((e) => e.key)).toEqual(['title', 'cover_title', 'cover_subtitle', 'authority', 'date', 'pdf_subject', 'release'])
    expect(serializeTg(r.doc)).toBe(guideSrc.replace('title: Bifrost Studio User Guide', 'title: New Title').replace('author:\n---', 'release: unit\n---'))
  })

  it('refuses keys and values that would break the front matter', () => {
    fails(() => setMeta(guide, { 'a:b': 'x' }), 'invalid', '"a:b" can\'t be a front-matter key: use letters, digits and _ with no colon or line break.')
    fails(() => setMeta(guide, { '#x': 'x' }), 'invalid', /can't be a front-matter key/)
    fails(() => setMeta(guide, { title: 'two\nlines' }), 'invalid', 'The value for title has a line break; front-matter values are one line.')
  })
})

describe('insertFigure and insertTable', () => {
  it('inserts a numbered figure, normalizing a Windows path', () => {
    const r = insertFigure(guide, { label: '2-1' }, 'before', { path: 'figures\\new.png', caption: 'Figure 0-0. A new figure.', width: 60 })
    expect(serializeTg(r.doc)).toContain('\n\n![Figure 2-1. A new figure.](figures/new.png){width=60}\n\n2-1.')
    expect(r.renumbered.get('Figure 2-1')).toBe('Figure 2-2')
  })

  it('refuses a bad width, path or caption', () => {
    fails(() => insertFigure(guide, 'end', 'after', { path: 'a.png', caption: 'C', width: 0 }), 'invalid', "A figure's width is a whole percentage from 1 to 100, not 0.")
    fails(() => insertFigure(guide, 'end', 'after', { path: 'a.png', caption: 'C', width: 50.5 }), 'invalid', /not 50.5/)
    fails(() => insertFigure(guide, 'end', 'after', { path: 'a (1).png', caption: 'C' }), 'invalid', /path is empty or has "\)"/)
    fails(() => insertFigure(guide, 'end', 'after', { path: 'a.png', caption: 'Figure 1-1. ' }), 'invalid', 'A figure needs a caption.')
  })

  it('inserts a numbered table with widths', () => {
    const r = insertTable(guide, { label: '1-1' }, 'after', { rows: [['Key', 'Use'], ['F1', 'Help']], widths: [30, 70], caption: 'Keys.' })
    expect(serializeTg(r.doc)).toContain('\n\n<!-- widths: 30 70 -->\n| Key | Use |\n| --- | --- |\n| F1 | Help |\nTable: Table 1-1. Keys.\n\n1-2.')
    expect(r.renumbered.get('Table 1-1')).toBe('Table 1-2')
  })

  it('refuses a wrong row, a pipe, a dash header or wrong widths', () => {
    fails(() => insertTable(guide, 'end', 'after', { rows: [['a', 'b'], ['c']] }), 'table-shape', 'The table: row 2 has 1 cell but the header has 2. Give every row 2.')
    fails(() => insertTable(guide, 'end', 'after', { rows: [['a|b']] }), 'invalid', 'A table cell can\'t contain "|" or a line break: "a|b".')
    fails(() => insertTable(guide, 'end', 'after', { rows: [['---']] }), 'invalid', /only dashes/)
    fails(() => insertTable(guide, 'end', 'after', { rows: [['a']], widths: [1, 2] }), 'table-shape', 'The table has 1 columns but 2 widths. Give one width per column.')
    fails(() => insertTable(guide, 'end', 'after', { rows: [] }), 'table-shape', 'A table needs a header row with at least one cell.')
  })
})

describe('renumberOp', () => {
  it('renumbers a file with wrong numbers and reports only what changed', () => {
    const d = small(read(join(TG, 'wrong-numbers.md')))
    const r = renumberOp(d)
    expect(r.renumbered.get('P-2')).toBe('P-1')
    expect(r.renumbered.has('Preface')).toBe(false)
    expect(r.added).toEqual([])
    expect(r.removed).toEqual([])
    expect(r.changed).toHaveLength(13)
    // What renumbering can't fix: references to things that never existed.
    expect(preflightSource(r.doc).issues.filter((i) => i.severity === 'error').map((i) => i.message)).toEqual([
      "paragraph 2-9 doesn't exist; correct or remove the reference.",
      "Chapter 4 doesn't exist; correct or remove the reference.",
      "paragraph 2-9 doesn't exist; correct or remove the reference."
    ])
  })

  it('changes nothing on the guide', () => {
    const r = renumberOp(guide)
    expect(r.changed).toEqual([])
    expect(r.renumbered.size).toBe(0)
    expect(r.doc.blocks).toBe(guide.blocks)
  })

  it('keeps the text of a hand-wrapped paragraph when only its label changes', () => {
    const d = small(read(join(TG, 'wrapped.md')).replace('1-1. **Short.**', '1-9. **Short.**'))
    const out = serializeTg(renumberOp(d).doc)
    expect(out).toBe(read(join(TG, 'wrapped.md')))
  })

  it('leaves numbering alone in a style without TG numbering', () => {
    const d = small(read(join(TG, 'wrong-numbers.md')))
    expect(renumberOp(d, { style: { ...PAPER_STYLE, structure: { ...PAPER_STYLE.structure, numbering: 'none' } } }).changed).toEqual([])
  })
})

describe('what ops report', () => {
  it('changed never lists added or removed blocks, and renumbered only lists changes', () => {
    const r = insertMarkdown(guide, { label: '1-1' }, 'before', '0-0. A.\n\n0-0. B.')
    for (const id of r.added) expect(r.changed).not.toContain(id)
    for (const [k, v] of r.renumbered) expect(k).not.toBe(v)
    expect(plainText((r.doc.blocks.find((b) => b.id === r.added[1]) as BlockOf<'para'>).text)).toBe('B.')
  })
})
