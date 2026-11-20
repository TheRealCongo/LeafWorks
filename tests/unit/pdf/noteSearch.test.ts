import { describe, expect, it } from 'vitest'
import { searchNotes } from '@shared/pdf/noteSearch'

const notes = [
  { page: 1, text: 'Check this wording with the legal office' },
  { page: 2, text: 'Wording is fine.\nWording again.' },
  { page: 3, text: 'Reworded paragraph' },
  { page: 4, text: '' }
]

describe('searchNotes', () => {
  it('finds a word in any case and counts the times it occurs in a note', () => {
    const hits = searchNotes(notes, 'wording')
    expect(hits.map((h) => [h.page, h.count])).toEqual([
      [1, 1],
      [2, 2]
    ])
  })

  it('matches a part of a word unless a whole word is asked for', () => {
    expect(searchNotes(notes, 'wording').map((h) => h.page)).toEqual([1, 2])
    expect(searchNotes(notes, 'word').map((h) => h.page)).toEqual([1, 2, 3])
    expect(searchNotes(notes, 'word', { wholeWord: true })).toEqual([])
    expect(searchNotes(notes, 'wording', { wholeWord: true }).map((h) => h.page)).toEqual([1, 2])
  })

  it('respects Match case', () => {
    expect(searchNotes(notes, 'Wording', { matchCase: true }).map((h) => [h.page, h.count])).toEqual([[2, 2]])
  })

  it('lets a space in the query match a line break', () => {
    expect(searchNotes(notes, 'fine. wording').map((h) => h.page)).toEqual([2])
  })

  it('gives the words around the first match', () => {
    // 24 characters before the match and 36 after.
    const [hit] = searchNotes(notes, 'legal')
    expect(hit.context).toBe('k this wording with the legal office')
    const [short] = searchNotes([{ page: 1, text: 'Use the legal term' }], 'legal')
    expect(short.context).toBe('Use the legal term')
  })

  it('treats characters with a meaning in patterns as plain text', () => {
    expect(searchNotes([{ page: 1, text: 'cost (est.) $5+' }], '(est.) $5+')).toHaveLength(1)
    expect(searchNotes([{ page: 1, text: 'abc' }], '.')).toEqual([])
  })

  it('finds nothing for an empty query', () => {
    expect(searchNotes(notes, '   ')).toEqual([])
  })
})
