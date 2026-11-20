import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { mergeTg, mergedText, resolveMerge, splitBlocks } from '@shared/merge'
import { guideText, read, tgFixtures, TG } from './helpers'
import { join } from 'node:path'

/** Paragraphs separated by one blank line, with a final line break. */
const doc = (...blocks: string[]): string => blocks.join('\n\n') + '\n'
const BASE = doc('One.', 'Two.', 'Three.', 'Four.', 'Five.')

function conflictsOf(r: ReturnType<typeof mergeTg>): { ours: string; base: string; theirs: string }[] {
  return r.parts.flatMap((p) => ('conflict' in p ? [p.conflict] : []))
}

describe('splitBlocks', () => {
  it('joins back to the exact text for the Studio guide', () => {
    const src = guideText()
    const chunks = splitBlocks(src)
    expect(chunks.length).toBeGreaterThan(500)
    expect(chunks.join('') === src).toBe(true)
  })

  for (const name of tgFixtures()) {
    it(`joins back to the exact text for ${name}`, () => {
      const src = read(join(TG, name))
      const chunks = splitBlocks(src)
      expect(chunks.length).toBeGreaterThan(0)
      expect(chunks.join('') === src).toBe(true)
    })
  }

  it('makes the front matter chunk 0, and starts every other chunk at a block', () => {
    const chunks = splitBlocks(guideText())
    expect(chunks[0].startsWith('---\ntitle: Bifrost Studio User Guide\n')).toBe(true)
    expect(chunks[0].endsWith('---\n\n')).toBe(true)
    expect(chunks[1]).toBe('# Preface\n\n')
    expect(chunks[2].startsWith('P-1. **Purpose.**')).toBe(true)
    // A bullet list is one chunk per bullet; the blank line before the list stays with the paragraph before it.
    const p4 = chunks.findIndex((c) => c.startsWith('P-4. **Conventions.**'))
    expect(chunks[p4].endsWith(':\n\n')).toBe(true)
    expect(chunks[p4 + 1].startsWith('- On-screen labels')).toBe(true)
    for (const c of chunks.slice(1)) expect(/^\s/.test(c)).toBe(false)
  })

  it('has no front matter chunk when the file has none', () => {
    const chunks = splitBlocks(BASE)
    expect(chunks).toEqual(['One.\n\n', 'Two.\n\n', 'Three.\n\n', 'Four.\n\n', 'Five.\n'])
  })

  it('keeps a BOM, blank lines before the first block, CRLF and a missing final line break', () => {
    expect(splitBlocks('\uFEFF\r\n\r\nOne.\r\n\r\nTwo.')).toEqual(['\uFEFF\r\n\r\nOne.\r\n\r\n', 'Two.'])
    expect(splitBlocks('\uFEFF---\r\ntitle: A\r\n---\r\n\r\nOne.\r\n')).toEqual(['\uFEFF---\r\ntitle: A\r\n---\r\n\r\n', 'One.\r\n'])
    expect(splitBlocks('\n\n')).toEqual(['\n\n'])
    expect(splitBlocks('')).toEqual([])
  })
})

describe('mergeTg', () => {
  it('takes each side’s edits when they are in different blocks', () => {
    const ours = BASE.replace('One.', 'One, edited here.')
    const theirs = BASE.replace('Five.', 'Five, edited on disk.')
    const r = mergeTg(BASE, ours, theirs)
    expect(r.clean).toBe(true)
    expect(mergedText(r)).toBe(doc('One, edited here.', 'Two.', 'Three.', 'Four.', 'Five, edited on disk.'))
  })

  it('reports an edit of the same block on both sides as a conflict, with all three versions', () => {
    const ours = BASE.replace('Three.', 'Three (mine).')
    const theirs = BASE.replace('Three.', 'Three (theirs).')
    const r = mergeTg(BASE, ours, theirs)
    expect(r.clean).toBe(false)
    expect(mergedText(r)).toBeNull()
    expect(conflictsOf(r)).toEqual([{ ours: 'Three (mine).\n\n', base: 'Three.\n\n', theirs: 'Three (theirs).\n\n' }])
    expect(r.parts[0]).toEqual({ ok: 'One.\n\nTwo.\n\n' })
    expect(r.parts[2]).toEqual({ ok: 'Four.\n\nFive.\n' })
  })

  it('merges inserts at different places on the two sides', () => {
    const ours = doc('One.', 'Ours added.', 'Two.', 'Three.', 'Four.', 'Five.')
    const theirs = doc('One.', 'Two.', 'Three.', 'Four.', 'Theirs added.', 'Five.')
    const r = mergeTg(BASE, ours, theirs)
    expect(r.clean).toBe(true)
    expect(mergedText(r)).toBe(doc('One.', 'Ours added.', 'Two.', 'Three.', 'Four.', 'Theirs added.', 'Five.'))
  })

  it('reports inserts at the same place on both sides as a conflict', () => {
    const ours = doc('One.', 'Two.', 'Ours added.', 'Three.', 'Four.', 'Five.')
    const theirs = doc('One.', 'Two.', 'Theirs added.', 'Three.', 'Four.', 'Five.')
    const r = mergeTg(BASE, ours, theirs)
    expect(r.clean).toBe(false)
    expect(conflictsOf(r)).toEqual([{ ours: 'Ours added.\n\n', base: '', theirs: 'Theirs added.\n\n' }])
    expect(resolveMerge(r, ['both'])).toBe(doc('One.', 'Two.', 'Ours added.', 'Theirs added.', 'Three.', 'Four.', 'Five.'))
  })

  it('counts the same change on both sides once', () => {
    const changed = BASE.replace('Two.', 'Two, changed.')
    const r = mergeTg(BASE, changed, changed)
    expect(r.clean).toBe(true)
    expect(mergedText(r)).toBe(changed)
    // Also the same insert, and the same delete.
    const inserted = doc('One.', 'New.', 'Two.', 'Three.', 'Four.', 'Five.')
    expect(mergedText(mergeTg(BASE, inserted, inserted))).toBe(inserted)
    const deleted = doc('One.', 'Two.', 'Four.', 'Five.')
    expect(mergedText(mergeTg(BASE, deleted, deleted))).toBe(deleted)
  })

  it('treats a block edited on one side and deleted on the other as a conflict', () => {
    const ours = BASE.replace('Three.', 'Three, edited.')
    const theirs = doc('One.', 'Two.', 'Four.', 'Five.')
    const r = mergeTg(BASE, ours, theirs)
    expect(conflictsOf(r)).toEqual([{ ours: 'Three, edited.\n\n', base: 'Three.\n\n', theirs: '' }])
    expect(resolveMerge(r, ['theirs'])).toBe(theirs)
    expect(resolveMerge(r, ['ours'])).toBe(ours)
  })

  it('conflicts on neighbouring blocks, as git does', () => {
    const ours = BASE.replace('Two.', 'Two, mine.')
    const theirs = BASE.replace('Three.', 'Three, theirs.')
    const r = mergeTg(BASE, ours, theirs)
    expect(r.clean).toBe(false)
    // The conflict covers both blocks, each side’s version of them whole.
    expect(conflictsOf(r)).toEqual([
      { ours: 'Two, mine.\n\nThree.\n\n', base: 'Two.\n\nThree.\n\n', theirs: 'Two.\n\nThree, theirs.\n\n' }
    ])
    expect(resolveMerge(r, ['ours'])).toBe(ours)
    expect(resolveMerge(r, ['theirs'])).toBe(theirs)
  })

  it('returns the other side’s text when one side did not change', () => {
    const edited = BASE.replace('Four.', 'Four, edited.')
    expect(mergedText(mergeTg(BASE, BASE, edited))).toBe(edited)
    expect(mergedText(mergeTg(BASE, edited, BASE))).toBe(edited)
    expect(mergedText(mergeTg(BASE, BASE, BASE))).toBe(BASE)
  })

  it('merges front matter edits like any other block', () => {
    const base = '---\ntitle: A\ndate: 1 May\n---\n\nOne.\n\nTwo.\n\nThree.\n'
    const ours = base.replace('title: A', 'title: B')
    const theirs = base.replace('Three.', 'Three, edited.')
    expect(mergedText(mergeTg(base, ours, theirs))).toBe(base.replace('title: A', 'title: B').replace('Three.', 'Three, edited.'))
    const r = mergeTg(base, ours, base.replace('title: A', 'title: C'))
    expect(conflictsOf(r)).toEqual([
      { ours: '---\ntitle: B\ndate: 1 May\n---\n\n', base: '---\ntitle: A\ndate: 1 May\n---\n\n', theirs: '---\ntitle: C\ndate: 1 May\n---\n\n' }
    ])
  })

  it('keeps CRLF line endings and a BOM', () => {
    const base = '\uFEFF' + doc('One.', 'Two.', 'Three.', 'Four.').replace(/\n/g, '\r\n')
    const ours = base.replace('One.', 'One, mine.')
    const theirs = base.replace('Four.', 'Four, theirs.')
    const merged = mergedText(mergeTg(base, ours, theirs))
    expect(merged).toBe('\uFEFF' + doc('One, mine.', 'Two.', 'Three.', 'Four, theirs.').replace(/\n/g, '\r\n'))
  })

  it('merges edits made in the Studio guide', () => {
    const base = guideText()
    const ours = base.replace('Short messages appear at the bottom of the window', 'Short messages appear at the bottom')
    const theirs = base.replace('Bifrost Studio does not save automatically', 'Bifrost Studio never saves by itself')
    expect(ours).not.toBe(base)
    expect(theirs).not.toBe(base)
    const t0 = performance.now()
    const r = mergeTg(base, ours, theirs)
    expect(performance.now() - t0).toBeLessThan(2000)
    expect(r.clean).toBe(true)
    const expected = base
      .replace('Short messages appear at the bottom of the window', 'Short messages appear at the bottom')
      .replace('Bifrost Studio does not save automatically', 'Bifrost Studio never saves by itself')
    expect(mergedText(r) === expected).toBe(true)
  })

  it('conflicts on one paragraph of the Studio guide and leaves the rest alone', () => {
    const base = guideText()
    const ours = base.replace('Ctrl+Z undoes', 'Ctrl+Z reverses')
    const theirs = base.replace('Ctrl+Z undoes', 'Ctrl+Z steps back')
    const r = mergeTg(base, ours, theirs)
    const [c] = conflictsOf(r)
    expect(conflictsOf(r)).toHaveLength(1)
    expect(c.base.startsWith('1-15. **Undo.**')).toBe(true)
    expect(c.ours).toContain('Ctrl+Z reverses')
    expect(c.theirs).toContain('Ctrl+Z steps back')
    expect(resolveMerge(r, ['ours']) === ours).toBe(true)
    expect(resolveMerge(r, ['theirs']) === theirs).toBe(true)
  })

  it('merges every pair of far-apart single-block edits cleanly', () => {
    fc.assert(
      fc.property(fc.integer({ min: 6, max: 24 }), fc.nat(), fc.nat(), (n, a, b) => {
        const i = a % n
        const j = (i + 2 + (b % (n - 3))) % n
        fc.pre(Math.abs(i - j) >= 2)
        const paras = Array.from({ length: n }, (_, k) => `Paragraph ${k}.`)
        const edit = (at: number, tag: string): string[] => paras.map((p, k) => (k === at ? `${p} ${tag}` : p))
        const r = mergeTg(doc(...paras), doc(...edit(i, 'mine')), doc(...edit(j, 'theirs')))
        const expected = paras.map((p, k) => (k === i ? `${p} mine` : k === j ? `${p} theirs` : p))
        expect(mergedText(r)).toBe(doc(...expected))
      }),
      { numRuns: 100 }
    )
  })

  it('merges every fixture with itself unchanged', () => {
    for (const name of tgFixtures()) {
      const src = read(join(TG, name))
      expect(mergedText(mergeTg(src, src, src)) === src).toBe(true)
    }
  })
})

describe('resolveMerge', () => {
  const ours = doc('One.', 'Two, mine.', 'Three.', 'Four.', 'Five, mine.')
  const theirs = doc('One.', 'Two, theirs.', 'Three.', 'Four.', 'Five, theirs.')
  const r = mergeTg(BASE, ours, theirs)

  it('has one conflict per differing block, in file order', () => {
    expect(conflictsOf(r).map((c) => c.base)).toEqual(['Two.\n\n', 'Five.\n'])
  })

  it('applies one pick per conflict', () => {
    expect(resolveMerge(r, ['ours', 'ours'])).toBe(ours)
    expect(resolveMerge(r, ['theirs', 'theirs'])).toBe(theirs)
    expect(resolveMerge(r, ['ours', 'theirs'])).toBe(doc('One.', 'Two, mine.', 'Three.', 'Four.', 'Five, theirs.'))
    expect(resolveMerge(r, ['both', 'theirs'])).toBe('One.\n\nTwo, mine.\n\nTwo, theirs.\n\nThree.\n\nFour.\n\nFive, theirs.\n')
  })

  it('keeps blocks apart when both versions are chosen for a last block with no final line break', () => {
    const base = 'One.\n\nTwo.'
    const both = mergeTg(base, 'One.\n\nTwo, mine.', 'One.\n\nTwo, theirs.')
    expect(resolveMerge(both, ['both'])).toBe('One.\n\nTwo, mine.\nTwo, theirs.')
    const crlf = mergeTg(base.replace(/\n/g, '\r\n'), 'One.\r\n\r\nTwo, mine.', 'One.\r\n\r\nTwo, theirs.\r\n')
    expect(resolveMerge(crlf, ['both'])).toBe('One.\r\n\r\nTwo, mine.\r\nTwo, theirs.\r\n')
  })

  it('refuses a wrong number of picks, in plain words', () => {
    expect(() => resolveMerge(r, ['ours'])).toThrow('2 to settle, 1 chosen')
    expect(() => resolveMerge(r, [])).toThrow('Choose ours, theirs or both')
  })

  it('needs no picks for a clean merge', () => {
    const clean = mergeTg(BASE, BASE.replace('One.', '1.'), BASE.replace('Five.', '5.'))
    expect(resolveMerge(clean, [])).toBe(doc('1.', 'Two.', 'Three.', 'Four.', '5.'))
  })
})
