import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import type { PressDoc } from '@shared/tg/model'
import { deleteBlocks, insertMarkdown, moveBlocks, replaceText } from '@shared/ops/docOps'
import { applyAll } from '@shared/review/suggestions'
import { type CompareRow, type WordDiff, compareAuthor, compareDocs, suggestFromCompare, wordDiff } from '@shared/review/compare'
import { blockPlainText } from '@shared/review/blockText'
import { lcs, longestIncreasing } from '@shared/review/lcs'
import { guideText } from '../helpers'

const src = (...paras: string[]): string => ['# Chapter 1 - First', '<!-- header: First -->', '', ...paras.flatMap((p) => [p, '']), ''].join('\n')

const A1 = '1-1. **Alpha.** The quick brown fox jumps over the lazy dog.'
const A2 = '1-2. **Beta.** Save often and keep a backup of every project file.'
const A3 = '1-3. **Gamma.** Nothing repeats here; the plan is simple.'
const A4 = '1-4. **Delta.** The end of the chapter.'
const A5 = '1-5. **Epsilon.** A short closing paragraph for the page.'

const BASE = src(A1, A2, A3, A4, A5)
const base = (): PressDoc => parseTg(BASE)

const kinds = (rows: CompareRow[]): string[] => rows.map((r) => r.kind)
const textOf = (parts: WordDiff[], which: 'left' | 'right'): string =>
  parts.filter((p) => p.kind === 'same' || p.kind === (which === 'left' ? 'removed' : 'added')).map((p) => p.text).join('')

describe('lcs and longestIncreasing', () => {
  it('finds a longest common subsequence as index pairs', () => {
    expect(lcs(['a', 'b', 'c', 'd'], ['a', 'c', 'd'])).toEqual([[0, 0], [2, 1], [3, 2]])
    expect(lcs([], ['a'])).toEqual([])
    expect(lcs(['a'], ['b'])).toEqual([])
    expect(lcs(['a', 'b', 'c'], ['a', 'b', 'c'])).toEqual([[0, 0], [1, 1], [2, 2]])
    const x = 'XMJYAUZ'.split('')
    const y = 'MZJAWXU'.split('')
    expect(lcs(x, y).length).toBe(4)
  })

  it('uses the equality it is given', () => {
    expect(lcs(['A', 'b'], ['a', 'B'], (p, q) => p.toLowerCase() === q.toLowerCase())).toEqual([[0, 0], [1, 1]])
  })

  it('matches only the shared start and end of two lists too big to work out, and does so quickly', () => {
    const a = ['start', ...Array.from({ length: 4500 }, (_, i) => `a${i}`), 'end']
    const b = ['start', ...Array.from({ length: 4500 }, (_, i) => `a${i}`.replace('a', 'b')), 'end']
    const t = Date.now()
    expect(lcs(a, b)).toEqual([[0, 0], [4501, 4501]])
    expect(Date.now() - t).toBeLessThan(2000)
  })

  it('works out lists that differ in one place without a table (the shared start and end are matched first)', () => {
    const a = Array.from({ length: 20000 }, (_, i) => `x${i}`)
    const b = [...a.slice(0, 10000), 'new', ...a.slice(10000)]
    const pairs = lcs(a, b)
    expect(pairs).toHaveLength(20000)
    expect(pairs[10000]).toEqual([10000, 10001])
  })

  it('picks a longest strictly increasing run', () => {
    expect(longestIncreasing([])).toEqual([])
    expect(longestIncreasing([3, 1, 2, 4])).toEqual([1, 2, 3])
    expect(longestIncreasing([0, 1, 2, 3])).toEqual([0, 1, 2, 3])
    expect(longestIncreasing([3, 2, 1])).toHaveLength(1)
    const seq = [5, 1, 6, 2, 7, 3, 8, 4]
    const got = longestIncreasing(seq)
    expect(got).toHaveLength(4)
    expect(got.map((i) => seq[i])).toEqual([...got.map((i) => seq[i])].sort((a, b) => a - b))
  })
})

describe('wordDiff', () => {
  it('is one same piece for equal texts, and nothing for two empty ones', () => {
    expect(wordDiff('the same words', 'the same words')).toEqual([{ kind: 'same', text: 'the same words' }])
    expect(wordDiff('', '')).toEqual([])
  })

  it('shows a changed word as removed then added', () => {
    expect(wordDiff('the quick brown fox', 'the slow brown fox')).toEqual([
      { kind: 'same', text: 'the ' },
      { kind: 'removed', text: 'quick ' },
      { kind: 'added', text: 'slow ' },
      { kind: 'same', text: 'brown fox' }
    ])
  })

  it('shows inserted and deleted words', () => {
    expect(wordDiff('one three', 'one two three')).toEqual([
      { kind: 'same', text: 'one ' },
      { kind: 'added', text: 'two ' },
      { kind: 'same', text: 'three' }
    ])
    expect(wordDiff('one two three', 'one three')).toEqual([
      { kind: 'same', text: 'one ' },
      { kind: 'removed', text: 'two ' },
      { kind: 'same', text: 'three' }
    ])
    expect(wordDiff('', 'new text')).toEqual([{ kind: 'added', text: 'new text' }])
    expect(wordDiff('old text', '')).toEqual([{ kind: 'removed', text: 'old text' }])
  })

  it('treats a word with punctuation as another word, and ignores spacing', () => {
    expect(wordDiff('The end.', 'The end')).toEqual([
      { kind: 'same', text: 'The ' },
      { kind: 'removed', text: 'end.' },
      { kind: 'added', text: 'end' }
    ])
    expect(wordDiff('a   b', 'a b').every((p) => p.kind === 'same')).toBe(true)
  })

  it('joins to the left text and to the right text', () => {
    const a = 'Save often and keep a backup of every project file.'
    const b = 'Always save, keep two backups of every project, and check.'
    const d = wordDiff(a, b)
    expect(textOf(d, 'right')).toBe(b)
    expect(textOf(d, 'left').replace(/\s+/g, ' ').trim()).toBe(a)
    expect(d.some((p) => p.kind === 'removed')).toBe(true)
    expect(d.some((p) => p.kind === 'added')).toBe(true)
  })

  it('never puts two pieces of one kind side by side', () => {
    const d = wordDiff('a b c d e f g', 'a x c y e z g')
    for (let i = 1; i < d.length; i++) expect(d[i].kind).not.toBe(d[i - 1].kind)
  })
})

describe('compareDocs: two copies of the same document (shared ids)', () => {
  it('has only same rows when nothing changed', () => {
    const d = base()
    const rows = compareDocs(d, d)
    expect(kinds(rows)).toEqual(d.blocks.map(() => 'same'))
    expect(rows[3]).toEqual({ kind: 'same', left: d.blocks[3].id, right: d.blocks[3].id })
  })

  it('shows an edited paragraph as changed, with the words that changed', () => {
    const d = base()
    const r = replaceText(d, 'quick brown', 'slow red', {})
    const rows = compareDocs(d, r.doc)
    expect(kinds(rows).filter((k) => k !== 'same')).toEqual(['changed'])
    const row = rows.find((x) => x.kind === 'changed')!
    expect(row.left).toBe(row.right)
    expect(row.left).toBe(r.changed[0])
    expect(row.words).toBeDefined()
    expect(row.words!.filter((p) => p.kind === 'removed').map((p) => p.text)).toEqual(['quick brown '])
    expect(row.words!.filter((p) => p.kind === 'added').map((p) => p.text)).toEqual(['slow red '])
    expect(textOf(row.words!, 'right')).toBe('Alpha. The slow red fox jumps over the lazy dog.')
  })

  it('shows added and removed blocks, and does not count the renumbering as a change', () => {
    const d = base()
    const r = insertMarkdown(d, { label: '1-2' }, 'after', '0-0. **New.** A paragraph in the middle.')
    const rows = compareDocs(d, r.doc)
    expect(kinds(rows)).toEqual(['same', 'same', 'same', 'added', 'same', 'same', 'same'])
    expect(rows[3]).toEqual({ kind: 'added', right: r.added[0] })
    const r2 = deleteBlocks(d, { label: '1-3' }, null)
    const rows2 = compareDocs(d, r2.doc)
    expect(kinds(rows2)).toEqual(['same', 'same', 'same', 'removed', 'same', 'same'])
    expect(rows2[3]).toEqual({ kind: 'removed', left: r2.removed[0] })
    // Going back the other way, the same rows are swapped.
    expect(kinds(compareDocs(r.doc, d))).toEqual(['same', 'same', 'same', 'removed', 'same', 'same', 'same'])
  })

  it('links a moved block: one row at its new place with both ids', () => {
    const d = base()
    const id = d.blocks[3].id // 1-3
    const r = moveBlocks(d, { id }, null, { label: '1-5' }, 'after')
    const rows = compareDocs(d, r.doc)
    const moved = rows.filter((x) => x.kind === 'moved')
    expect(moved).toEqual([{ kind: 'moved', left: id, right: id }])
    expect(rows[rows.length - 1].kind).toBe('moved')
    expect(rows).toHaveLength(d.blocks.length)
    expect(kinds(rows).filter((k) => k === 'same')).toHaveLength(d.blocks.length - 1)
  })

  it('shows a moved block that was also edited as moved, with its word diff', () => {
    const d = base()
    const id = d.blocks[2].id
    const moved = moveBlocks(d, { id }, null, { label: '1-5' }, 'after').doc
    const r = replaceText(moved, 'Save often', 'Always save', {})
    const rows = compareDocs(d, r.doc)
    const row = rows.find((x) => x.kind === 'moved')!
    expect(row.left).toBe(id)
    expect(row.words!.some((p) => p.kind === 'added' && p.text.startsWith('Always'))).toBe(true)
  })

  it('puts a removed block where it was, just before the next block that kept its place', () => {
    const d = base()
    const r = deleteBlocks(d, { label: '1-2' }, null)
    const rows = compareDocs(d, r.doc)
    const at = rows.findIndex((x) => x.kind === 'removed')
    expect(rows[at].left).toBe(d.blocks[2].id)
    expect(rows[at + 1].left).toBe(d.blocks[3].id)
    expect(rows[at - 1].left).toBe(d.blocks[1].id)
  })
})

describe('compareDocs: two files parsed separately (new ids)', () => {
  it('pairs blocks by content when nothing is shared, in order', () => {
    const rows = compareDocs(base(), base())
    expect(kinds(rows)).toEqual(['same', 'same', 'same', 'same', 'same', 'same'])
    expect(rows.every((r) => r.left && r.right && r.left !== r.right)).toBe(true)
  })

  it('does not count renumbered labels as changes (a paragraph inserted above shifts every number)', () => {
    const shifted = parseTg(src(A1, '1-2. **New.** A new second paragraph.', '1-3. **Beta.** Save often and keep a backup of every project file.', '1-4. **Gamma.** Nothing repeats here; the plan is simple.', '1-5. **Delta.** The end of the chapter.', '1-6. **Epsilon.** A short closing paragraph for the page.'))
    const rows = compareDocs(base(), shifted)
    expect(kinds(rows)).toEqual(['same', 'same', 'added', 'same', 'same', 'same', 'same'])
  })

  it('pairs an edited paragraph with its old version by its words, and shows the difference', () => {
    const edited = parseTg(src(A1, A2.replace('Save often and keep a backup', 'Save often and keep two backups'), A3, A4, A5))
    const rows = compareDocs(base(), edited)
    expect(kinds(rows)).toEqual(['same', 'same', 'changed', 'same', 'same', 'same'])
    const words = rows[2].words!
    expect(words.filter((p) => p.kind === 'removed').map((p) => p.text.trim())).toEqual(['a backup'])
    expect(words.filter((p) => p.kind === 'added').map((p) => p.text.trim())).toEqual(['two backups'])
  })

  it('says a paragraph that was rewritten completely is removed and another added', () => {
    const edited = parseTg(src(A1, A2, '1-3. **Gamma.** Zebras dance under purple moons.', A4, A5))
    const rows = compareDocs(base(), edited)
    expect(kinds(rows).filter((k) => k !== 'same').sort()).toEqual(['added', 'removed'])
  })

  it('finds a moved paragraph, and does not mistake the others for moved', () => {
    const moved = parseTg(src(A1, A3, A4, A5, A2))
    const rows = compareDocs(base(), moved)
    expect(kinds(rows).filter((k) => k === 'moved')).toHaveLength(1)
    expect(kinds(rows).filter((k) => k === 'same')).toHaveLength(base().blocks.length - 1)
    const row = rows.find((x) => x.kind === 'moved')!
    expect(row.words).toBeUndefined()
    expect(moved.blocks.find((b) => b.id === row.right)!.type).toBe('para')
    expect(rows[rows.length - 1]).toBe(row)
  })

  it('swapping two neighbours is one move', () => {
    const rows = compareDocs(base(), parseTg(src(A1, A3, A2, A4, A5)))
    expect(kinds(rows).filter((k) => k === 'moved')).toHaveLength(1)
  })

  it('does not turn identical blocks into moves or mix them up', () => {
    const left = parseTg(`# Chapter 1 - X\n<!-- header: X -->\n\n- same\n- same\n- same\n\n<!-- pagebreak -->\n\n<!-- pagebreak -->\n`)
    const right = parseTg(`# Chapter 1 - X\n<!-- header: X -->\n\n- same\n- same\n- same\n- same\n\n<!-- pagebreak -->\n\n<!-- pagebreak -->\n`)
    const rows = compareDocs(left, right)
    expect(kinds(rows).filter((k) => k === 'moved')).toEqual([])
    expect(kinds(rows).filter((k) => k === 'added')).toHaveLength(1)
    expect(kinds(rows).filter((k) => k === 'same')).toHaveLength(left.blocks.length)
  })

  it('does not pair blocks of different kinds even when the words match', () => {
    const left = parseTg(src(A1, '1-2. **Beta.** Save often and keep a backup of every project file.'))
    const right = parseTg('# Chapter 1 - First\n<!-- header: First -->\n\n1-1. **Alpha.** The quick brown fox jumps over the lazy dog.\n\n> Beta. Save often and keep a backup of every project file.\n')
    const rows = compareDocs(left, right)
    expect(kinds(rows).filter((k) => k !== 'same').sort()).toEqual(['added', 'removed'])
  })

  it('handles a table, a figure and a heading that changed', () => {
    const t1 = '# Chapter 1 - First\n<!-- header: First -->\n\n| Name | Role |\n| --- | --- |\n| Ana | Writer |\nTable: Table 1-1. The team.\n\n![Figure 1-1. A view.](figures/a.png)\n'
    const t2 = '# Chapter 1 - First\n<!-- header: First -->\n\n| Name | Role |\n| --- | --- |\n| Ana | Editor |\nTable: Table 1-1. The team.\n\n![Figure 1-1. A view.](figures/b.png)\n'
    const rows = compareDocs(parseTg(t1), parseTg(t2))
    expect(kinds(rows)).toEqual(['same', 'changed', 'changed'])
    expect(rows[1].words!.some((p) => p.kind === 'added' && p.text.includes('Editor'))).toBe(true)
    // A change that is not in the text (the picture) is a changed block with no different words.
    expect(rows[2].words!.every((p) => p.kind === 'same')).toBe(true)
  })

  it('handles empty documents', () => {
    const empty = parseTg('')
    expect(compareDocs(empty, empty)).toEqual([])
    const d = base()
    expect(kinds(compareDocs(empty, d))).toEqual(d.blocks.map(() => 'added'))
    expect(kinds(compareDocs(d, empty))).toEqual(d.blocks.map(() => 'removed'))
  })

  it('has every block of both documents exactly once, whatever the changes', () => {
    const left = base()
    const right = parseTg(src(A5, A2.replace('keep a', 'keep one'), '1-3. **New.** Added text here.', A1, A4))
    const rows = compareDocs(left, right)
    expect(rows.flatMap((r) => (r.left ? [r.left] : [])).sort()).toEqual(left.blocks.map((b) => b.id).sort())
    expect(rows.flatMap((r) => (r.right ? [r.right] : [])).sort()).toEqual(right.blocks.map((b) => b.id).sort())
  })
})

describe('compareDocs: the Studio guide', () => {
  const text = guideText()
  const guide = parseTg(text)

  it('is the same as itself, byte for byte', () => {
    const rows = compareDocs(guide, parseTg(text))
    expect(rows).toHaveLength(guide.blocks.length)
    expect(kinds(rows).every((k) => k === 'same')).toBe(true)
  })

  it('finds an inserted paragraph, a deleted one, a changed word and a moved paragraph', () => {
    const lines = text.split('\n')
    const find = (start: string): number => lines.findIndex((l) => l.startsWith(start))
    // Delete 1-4's line, edit a word in 1-6, move 1-9's line to just before 1-2, and add a paragraph before 1-12.
    const removed = lines.splice(find('1-4. '), 2)
    expect(removed[0]).toMatch(/^1-4\. /)
    const l6 = find('1-6. ')
    lines[l6] = lines[l6].replace('the', 'THE')
    const [m9] = lines.splice(find('1-9. '), 2)
    lines.splice(find('1-2. '), 0, m9, '')
    lines.splice(find('1-12. '), 0, '1-12. **Inserted.** A new paragraph from another program.', '')
    const edited = parseTg(lines.join('\n'))
    const rows = compareDocs(guide, edited)
    const count = (k: string): number => rows.filter((r) => r.kind === k).length
    expect(count('removed')).toBe(1)
    expect(count('added')).toBe(1)
    expect(count('changed')).toBe(1)
    expect(count('moved')).toBe(1)
    expect(count('same')).toBe(guide.blocks.length - 3)
    const changed = rows.find((r) => r.kind === 'changed')!
    expect(changed.words!.some((p) => p.kind === 'added' && p.text.includes('THE'))).toBe(true)
    const moved = rows.find((r) => r.kind === 'moved')!
    expect(textOfBlock(edited, moved.right!)).toBe(textOfBlock(guide, moved.left!))
  })
})

const textOfBlock = (d: PressDoc, id: string): string => {
  const b = d.blocks.find((x) => x.id === id)!
  return b.type === 'para' ? b.text.map((r) => r.text).join('') : b.type
}

describe('turning the differences into suggestions', () => {
  const ctx = (): { author: ReturnType<typeof compareAuthor>; now: string; newId: () => string } => {
    let n = 0
    return { author: compareAuthor('Ana Reyes'), now: '2026-10-18T10:00:00.000Z', newId: () => `n${++n}` }
  }
  // The words of every block in order: a label is derived, and the ops renumber the blocks they change.
  const bodyOf = (d: PressDoc): string[] => d.blocks.map(blockPlainText)

  it('makes one suggestion per difference, by the author given, and leaves the open document alone', () => {
    const open = base()
    const other = parseTg(src(A1, '1-2. **Beta.** Save often and keep a backup of every single project file.', A3, A5, '1-5. **Zeta.** A brand new paragraph.'))
    const before = bodyOf(open)
    const out = suggestFromCompare(open, other, ctx())
    expect(out.map((s) => s.kind)).toEqual(['text', 'delete', 'insert'])
    expect(out.every((s) => s.author.name === 'Ana Reyes' && s.author.kind === 'person' && s.status === 'open')).toBe(true)
    expect(out[0]).toMatchObject({ anchor: { quote: 'project' }, markdown: 'single project' })
    expect(out[1].anchor.quote).toContain('The end of the chapter.')
    expect(out[2].markdown).toContain('A brand new paragraph.')
    expect(bodyOf(open)).toEqual(before)
  })

  it('accepting all of them makes the open document read like the other one', () => {
    const open = base()
    const other = parseTg(src(A1, '1-2. **Beta.** Save often and keep a backup of every single project file.', A3, A5, '1-5. **Zeta.** A brand new paragraph.'))
    const got = applyAll(open, suggestFromCompare(open, other, ctx()))
    expect(got.failed).toEqual([])
    expect(bodyOf(got.result!.doc)).toEqual(bodyOf(other))
  })

  it('a moved block is taken out of its old place and put in its new one', () => {
    const open = base()
    const other = parseTg(src(A1, A3, A4, A5, A2))
    const out = suggestFromCompare(open, other, ctx())
    expect(out.map((s) => s.kind).sort()).toEqual(['delete', 'insert'])
    const got = applyAll(open, out)
    expect(got.failed).toEqual([])
    expect(bodyOf(got.result!.doc)).toEqual(bodyOf(other))
  })

  it('gives no suggestions for two versions that are the same, whatever ids their blocks have', () => {
    expect(suggestFromCompare(base(), parseTg(BASE), ctx())).toEqual([])
  })

  it('works against a different file whose blocks have other ids', () => {
    const open = parseTg(guideText())
    const other = parseTg(guideText().replace('Save often', 'Save very often'))
    expect(other.blocks[0].id).not.toBe(open.blocks[0].id)
    const out = suggestFromCompare(open, other, ctx())
    expect(out.length).toBeGreaterThan(0)
    expect(out.every((s) => s.kind === 'text')).toBe(true)
  })

  it('the same name is the same author, and the name is tidied', () => {
    expect(compareAuthor('  Ana   Reyes ')).toEqual(compareAuthor('ana reyes'.replace('ana', 'Ana').replace('reyes', 'Reyes')))
    expect(compareAuthor('Ana Reyes')).toMatchObject({ id: 'person:ana reyes', name: 'Ana Reyes', kind: 'person' })
    expect(compareAuthor('Ana Reyes').color).toMatch(/^#[0-9a-f]{6}$/)
    expect(compareAuthor('Ben').id).not.toBe(compareAuthor('Ana').id)
  })
})
