import { describe, expect, it } from 'vitest'
import { comparePdfWords, wordBoxes } from '@shared/review/comparePdf'
import { extractItems } from '@shared/pdf/text'
import { makePdf } from '../pdf/helpers'

const words = (s: string): string[] => s.split(/\s+/).filter(Boolean)
const doc = (...pages: string[]): string[][] => pages.map(words)

describe('comparePdfWords (#74)', () => {
  it('finds nothing in an identical pair, and says so in one line', () => {
    const r = comparePdfWords(doc('Alpha beta gamma', 'Delta epsilon'), doc('Alpha beta gamma', 'Delta epsilon'))
    expect(r.changes).toEqual([])
    expect(r.pairs.map((p) => p.kind)).toEqual(['same', 'same'])
    expect(r.summary).toBe('No differences in the text: 2 pages compared.')
  })

  it('names a changed word on the page where it changed, with the words on each side', () => {
    const left = doc('Alpha beta gamma', 'The quick brown fox jumps', 'Omega')
    const right = doc('Alpha beta gamma', 'The quick red fox jumps', 'Omega')
    const r = comparePdfWords(left, right)
    expect(r.pairs.map((p) => p.kind)).toEqual(['same', 'changed', 'same'])
    expect(r.changes).toEqual([{ kind: 'changed', pair: 1, page: 2, removed: 'brown', added: 'red' }])
    expect(r.pairs[1]).toMatchObject({ left: 2, right: 2, leftWords: [[2, 3]], rightWords: [[2, 3]] })
    expect(r.summary).toBe('1 change in the words on 1 page. Left has 3 pages, right has 3 pages.')
  })

  it('counts separate changes on one page, and lists them in order', () => {
    const r = comparePdfWords(doc('one two three four five six seven eight'), doc('one 2 three four five six seven eights'))
    expect(r.changes.map((c) => [c.removed, c.added])).toEqual([['two', '2'], ['eight', 'eights']])
    expect(r.pairs[0].leftWords).toEqual([[1, 2], [7, 8]])
    expect(r.summary.startsWith('2 changes in the words on 1 page.')).toBe(true)
  })

  it('shows an added page at the end, and one in the middle, without shifting the others', () => {
    const base = doc('First page words', 'Second page words', 'Third page words')
    const end = comparePdfWords(base, [...base, words('A brand new fourth page')])
    expect(end.pairs.map((p) => p.kind)).toEqual(['same', 'same', 'same', 'added'])
    expect(end.changes).toEqual([{ kind: 'added', pair: 3, page: 4, removed: '', added: 'A brand new fourth page' }])
    expect(end.summary).toBe('1 page added. Left has 3 pages, right has 4 pages.')

    const middle = comparePdfWords(base, [base[0], words('Inserted between them'), base[1], base[2]])
    expect(middle.pairs.map((p) => [p.kind, p.left, p.right])).toEqual([
      ['same', 1, 1],
      ['added', null, 2],
      ['same', 2, 3],
      ['same', 3, 4]
    ])
  })

  it('shows a removed page, and a changed page next to it', () => {
    const left = doc('Cover page title', 'Terms of the order apply to all units here', 'Annex list of items')
    const right = doc('Cover page title', 'Terms of the order apply to every unit here')
    const r = comparePdfWords(left, right)
    expect(r.pairs.map((p) => p.kind)).toEqual(['same', 'changed', 'removed'])
    expect(r.changes.map((c) => [c.kind, c.page])).toEqual([['changed', 2], ['removed', 3]])
    expect(r.summary).toBe('1 change in the words on 1 page, 1 page removed. Left has 3 pages, right has 2 pages.')
  })

  it('treats a page with completely other words as removed and added, not as changed', () => {
    const r = comparePdfWords(doc('alpha beta gamma delta'), doc('one two three four'))
    expect(r.pairs.map((p) => p.kind)).toEqual(['removed', 'added'])
  })

  it('handles an empty side', () => {
    expect(comparePdfWords([], doc('x y')).pairs.map((p) => p.kind)).toEqual(['added'])
    expect(comparePdfWords([], []).summary).toBe('No differences in the text: 0 pages compared.')
  })
})

describe('wordBoxes and a real file', () => {
  it('gives each word of a page a box, and the comparison marks the changed word on the page', async () => {
    const a = await makePdf([{ lines: ['The quick brown fox'] }, { lines: ['Closing words'] }])
    const b = await makePdf([{ lines: ['The quick red fox'] }, { lines: ['Closing words'] }])
    const pages = async (bytes: Uint8Array) => {
      const items = await extractItems(bytes)
      return [1, 2].map((p) => wordBoxes(items.filter((i) => i.page === p)))
    }
    const [la, lb] = [await pages(a), await pages(b)]
    expect(la[0].map((w) => w.text)).toEqual(['The', 'quick', 'brown', 'fox'])
    const r = comparePdfWords(la.map((p) => p.map((w) => w.text)), lb.map((p) => p.map((w) => w.text)))
    expect(r.changes).toEqual([{ kind: 'changed', pair: 0, page: 1, removed: 'brown', added: 'red' }])
    // The changed word's box is on the page, to the right of "quick" and level with it.
    const [from] = r.pairs[0].leftWords[0]
    const box = la[0][from].box
    expect(la[0][from].text).toBe('brown')
    expect(box.x).toBeGreaterThan(la[0][1].box.x)
    expect(Math.abs(box.y - la[0][1].box.y)).toBeLessThan(1)
    expect(box.w).toBeGreaterThan(10)
  })
})
