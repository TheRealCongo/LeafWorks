import { describe, expect, it } from 'vitest'
import { visibleRecent } from '../../../src/renderer/pages/library/recentView'

const r = (path: string, kind: 'doc' | 'pdf' = 'doc', pinned = false) => ({ path, kind, openedAt: '', ...(pinned ? { pinned } : {}) })
const list = [r('a.md'), r('b.pdf', 'pdf'), r('c.md', 'doc', true), r('d.pdf', 'pdf', true), r('e.md')]

describe('Library › Recent', () => {
  it('shows starred rows on top, each group in the order opened', () => {
    expect(visibleRecent(list, 'all').map((x) => x.path)).toEqual(['c.md', 'd.pdf', 'a.md', 'b.pdf', 'e.md'])
  })

  it('filters by documents, PDFs and starred', () => {
    expect(visibleRecent(list, 'doc').map((x) => x.path)).toEqual(['c.md', 'a.md', 'e.md'])
    expect(visibleRecent(list, 'pdf').map((x) => x.path)).toEqual(['d.pdf', 'b.pdf'])
    expect(visibleRecent(list, 'starred').map((x) => x.path)).toEqual(['c.md', 'd.pdf'])
    expect(visibleRecent([r('a.md')], 'starred')).toEqual([])
  })

  it('does not change the list it is given', () => {
    const copy = JSON.stringify(list)
    visibleRecent(list, 'all')
    expect(JSON.stringify(list)).toBe(copy)
  })
})
