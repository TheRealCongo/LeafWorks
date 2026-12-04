import { describe, expect, it } from 'vitest'
import { searchPages } from '@shared/pdf/textSearch'

describe('searchPages', () => {
  const pages = ['The convoy moves at dawn.', 'No match here.', 'Convoy halt.   The CONVOY\nturns.']
  it('finds every place, any case, with the words round it', () => {
    const hits = searchPages(pages, 'convoy', { around: 5 })
    expect(hits.map((h) => h.page)).toEqual([1, 3, 3])
    expect(hits[0].snippet).toBe('The convoy move...')
    expect(hits[2].snippet).toBe('...The CONVOY turn...')
    expect(hits[0].snippet.slice(hits[0].from, hits[0].to)).toBe('convoy')
  })
  it('can match case and whole words, and spans line breaks', () => {
    expect(searchPages(pages, 'Convoy', { matchCase: true }).map((h) => h.page)).toEqual([3])
    expect(searchPages(['convoys and convoy'], 'convoy', { wholeWords: true })).toHaveLength(1)
    expect(searchPages(pages, 'CONVOY turns')).toHaveLength(1)
    expect(searchPages(pages, '  ')).toEqual([])
    expect(searchPages(['a+b (c)'], 'b (c)')).toHaveLength(1)
  })
})
