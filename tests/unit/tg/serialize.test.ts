import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseBlocks, parseTg } from '@shared/tg/parse'
import { blocksToMarkdown, canonicalBlock, serializeTg } from '@shared/tg/serialize'
import { contentKey, derivedKey, maskedKey } from '@shared/tg/keys'
import { parseInline } from '@shared/tg/inline'
import { renumber } from '@shared/tg/numbering'
import { emptyDoc } from '@shared/tg/model'
import type { Block, BlockOf, PressDoc } from '@shared/tg/model'
import { insertMarkdown, renumberOp, replaceText, setMeta } from '@shared/ops/docOps'
import { TG, read } from '../helpers'

const one = (md: string): Block => parseBlocks(md)[0]
const setBlock = (doc: PressDoc, i: number, b: Block): PressDoc => ({ ...doc, blocks: doc.blocks.map((x, k) => (k === i ? b : x)) })

describe('canonical form', () => {
  const cases: [string, string][] = [
    ['# Preface', '# Preface'],
    ['#   Chapter 3 -   Title here\n\n<!--header:Two Words-->', '# Chapter 3 - Title here\n<!-- header: Two Words -->'],
    ['##   Section   IV  -  Install', '## Section IV - Install'],
    ['## Plain band', '## Plain band'],
    ['###  Sub', '### Sub'],
    ['1-2.\nwrapped  **text**\nhere', '1-2. wrapped  **text** here'],
    ['>  a\n> b', '>  a b'],
    ['    - deep', '  - deep'],
    [' - shallow', '- shallow'],
    ['<!--widths: 1 2.5-->\n|a|b|\n|:---|---:|\n|c| |\n\nTable: Table 1-1. Cap.', '<!-- widths: 1 2.5 -->\n| a | b |\n| --- | --- |\n| c |  |\nTable: Table 1-1. Cap.'],
    ['|a|b|\n|:--|--:|', '| a | b |\n| --- | --- |\n| :-- | --: |'], // two dashes are not a separator row
    ['| a |\n| --- |', '| a |\n| --- |'],
    ['![Figure 1-2. Cap.](a b.png){width=100}', '![Figure 1-2. Cap.](a b.png)'],
    ['![Cap](p.png){width=040}', '![Cap](p.png){width=40}'],
    ['<!--pagebreak-->', '<!-- pagebreak -->'],
    ['<!--   note   -->', '<!-- note -->'],
    ['#### raw', '#### raw']
  ]
  for (const [src, want] of cases) {
    it(`writes ${JSON.stringify(src)} as ${JSON.stringify(want)}`, () => {
      expect(canonicalBlock(one(src), '\n')).toBe(want)
    })
  }

  it('joins a canonical table with the document\'s line ending', () => {
    expect(canonicalBlock(one('| a |\n| --- |\n| b |'), '\r\n')).toBe('| a |\r\n| --- |\r\n| b |')
  })
})

describe('writing from source, patching, canonical', () => {
  const src = read(join(TG, 'wrapped.md'))
  const doc = parseTg(src)

  it('keys a block by its content, not its numbers or source', () => {
    const p = doc.blocks.find((b) => b.type === 'para' && b.label === '1-2')!
    const moved = { ...p, id: 'other', label: '9-9', src: 'x', gapAfter: 5 } as Block
    expect(contentKey(moved)).toBe(contentKey(p))
    expect(derivedKey(moved)).not.toBe(derivedKey(p))
  })

  it('patches a hand-wrapped paragraph when only its label changes: the wrapping stays', () => {
    const r = insertMarkdown(doc, { label: '1-1' }, 'before', '0-0. **New.** First.')
    const out = serializeTg(r.doc)
    expect(out).toContain('1-3.\n**Label alone.** The label sits on its own line and the text\nfollows on the next lines, as some writers like.')
    expect(out).toContain('1-4. **Reference across lines.** This one refers to paragraph\n1-3 with the label on the next line, and to paragraphs 1-2\nand 1-3 together.')
    expect(out).toContain('   1-5. **Indented.** Leading spaces are stripped\n      but kept in the source.')
  })

  it('writes an edited block in canonical form, keeping the spacing around it', () => {
    const r = replaceText(doc, 'Leading spaces', 'Spaces')
    const out = serializeTg(r.doc)
    expect(out.endsWith('\n\n1-4. **Indented.** Spaces are stripped but kept in the source.\n')).toBe(true)
  })

  it('masks reference labels to tell a rewrite from an edit', () => {
    const a = one('1-1. See paragraph 1-2.')
    const b = one('1-1. See paragraph 1-7.')
    const c = one('1-1. See paragraph 1-7!')
    expect(maskedKey(a)).toBe(maskedKey(b))
    expect(maskedKey(a)).not.toBe(maskedKey(c))
  })

  it('inserts a number into a caption that had none, and keeps the rest of the line', () => {
    const d = parseTg('# Chapter 1 - X\n<!-- header: X -->\n\n|a|\n|---|\nTable:   Plain caption.\n\n![Pic](p.png){width=50}\n')
    expect(serializeTg(renumberOp(d).doc)).toBe('# Chapter 1 - X\n<!-- header: X -->\n\n|a|\n|---|\nTable:   Table 1-1. Plain caption.\n\n![Figure 1-1. Pic](p.png){width=50}\n')
  })

  it('patches part numbers and section numerals in place', () => {
    const d = parseTg('#  Chapter  7  -  Odd   spacing\n<!-- header: X -->\n\n##  Section  IX  -  Odd\n')
    expect(serializeTg(renumberOp(d).doc)).toBe('#  Chapter  1  -  Odd   spacing\n<!-- header: X -->\n\n##  Section  I  -  Odd\n')
  })

  it('writes from source when the content is back to what it was', () => {
    const p = doc.blocks[2] as BlockOf<'para'>
    const back = setBlock(doc, 2, { ...p, text: [...p.text] })
    expect(serializeTg(back)).toBe(src)
  })
})

describe('spacing', () => {
  const src = '# Chapter 1 - X\n<!-- header: X -->\n\nLead-in:\n- one\n- two\n- three\n\n\n1-1. After.\n'
  const doc = parseTg(src)

  it('keeps the blank lines between blocks that came from the file', () => {
    expect(serializeTg(doc)).toBe(src)
  })

  it('keeps a list tight when one bullet is edited', () => {
    const r = replaceText(doc, 'two', 'TWO')
    expect(serializeTg(r.doc)).toBe(src.replace('- two', '- TWO'))
  })

  it('gives new blocks one blank line, and none between two bullets', () => {
    const r = insertMarkdown(doc, { quote: 'two' }, 'after', '- new a\n- new b')
    expect(serializeTg(r.doc)).toBe(src.replace('- two\n', '- two\n- new a\n- new b\n'))
    const r2 = insertMarkdown(doc, { label: '1-1' }, 'before', 'A new paragraph.')
    // A new block gets one blank line on each side, even where the file had two (rules 4 and 5).
    expect(serializeTg(r2.doc)).toBe(src.replace('\n\n\n1-1. After.', '\n\nA new paragraph.\n\n1-1. After.'))
  })

  it('adds a blank line where two blocks would otherwise run together', () => {
    const d = parseTg('Para one\n- bullet\nPara two\n')
    const without = { ...d, blocks: [d.blocks[0], d.blocks[2]] }
    expect(serializeTg(without)).toBe('Para one\n\nPara two\n')
  })

  it('keeps the trailing blank lines and the final newline as they were', () => {
    const d = parseTg('a\n\n\n')
    const r = insertMarkdown(d, 'end', 'after', 'b')
    expect(serializeTg(r.doc)).toBe('a\n\nb\n\n\n')
    const n = parseTg('a')
    expect(serializeTg(insertMarkdown(n, 'end', 'after', 'b').doc)).toBe('a\n\nb')
  })

  it('writes blocksToMarkdown for previews', () => {
    expect(blocksToMarkdown(parseBlocks('1-1. A.\n\n- x\n- y\n\n> n'))).toBe('1-1. A.\n\n- x\n- y\n\n> n')
  })
})

describe('front matter', () => {
  const src = '---\r\ntitle: Old\r\n# keep this comment\r\nauthor:\r\nx: y\r\n---\r\n\r\n# Preface\r\n'
  const doc = parseTg(src)

  it('is written from source when unchanged', () => {
    expect(serializeTg(doc)).toBe(src)
  })

  it('is patched line by line: changed values, removed keys, new keys at the end, comments kept', () => {
    const r = setMeta(doc, { title: 'New', x: null, date: '15 October 2026', author: 'Me' })
    expect(serializeTg(r.doc)).toBe('---\r\ntitle: New\r\n# keep this comment\r\nauthor: Me\r\ndate: 15 October 2026\r\n---\r\n\r\n# Preface\r\n')
  })

  it('is created when a document without it gets keys', () => {
    const d = parseTg('# Preface\n')
    expect(serializeTg(setMeta(d, { title: 'T' }).doc)).toBe('---\ntitle: T\n---\n\n# Preface\n')
  })

  it('keeps blank lines that sat at the top of a file without front matter', () => {
    const d = parseTg('\n\n# Preface\n')
    expect(serializeTg(setMeta(d, { title: 'T' }).doc)).toBe('---\ntitle: T\n---\n\n# Preface\n')
  })
})

describe('documents built in memory', () => {
  it('writes a new document with LF or CRLF, a BOM and no final newline as asked', () => {
    const blocks = parseBlocks('# Preface\n\nP-1. **A.** Text.')
    const d: PressDoc = { ...emptyDoc('\r\n'), blocks, bom: true, finalNewline: false, meta: [{ key: 'title', value: 'T' }] }
    expect(serializeTg(d)).toBe('\ufeff---\r\ntitle: T\r\n---\r\n\r\n# Preface\r\n\r\nP-1. **A.** Text.')
  })

  it('writes an empty document as nothing', () => {
    expect(serializeTg(emptyDoc())).toBe('')
  })

  it('writes a numbered paragraph with no label yet as 0-0', () => {
    const p = { ...(one('1-1. x') as BlockOf<'para'>), label: null }
    expect(canonicalBlock(p, '\n')).toBe('0-0. x')
  })

  it('renumbers then writes each kind of number', () => {
    const d = parseTg('# Chapter 5 - A\n<!-- header: A -->\n\n## Section V - S\n\n5-9. P.\n\n| x |\n| --- |\nTable: Table 5-9. T.\n\n![Figure 5-9. F.](f.png)\n')
    expect(serializeTg(renumber(d).doc)).toBe('# Chapter 1 - A\n<!-- header: A -->\n\n## Section I - S\n\n1-1. P.\n\n| x |\n| --- |\nTable: Table 1-1. T.\n\n![Figure 1-1. F.](f.png)\n')
  })

  it('writes inline marks in canonical form for a new paragraph', () => {
    const p: Block = { id: 'n', type: 'para', numbered: false, label: null, text: parseInline('**a** *b* [c](https://x.com)') }
    expect(canonicalBlock(p, '\n')).toBe('**a** *b* [c](https://x.com)')
  })
})
