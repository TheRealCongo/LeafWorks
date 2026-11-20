import { describe, expect, it } from 'vitest'
import { PdfError } from '@shared/pdf/errors'
import { formatPageOrder, formatPageRanges, parsePageRanges, resolvePages } from '@shared/pdf/pageRanges'

const fails = (fn: () => unknown): string => {
  try {
    fn()
  } catch (e) {
    expect(e).toBeInstanceOf(PdfError)
    return (e as Error).message
  }
  throw new Error('did not throw')
}

describe('parsePageRanges', () => {
  it('reads numbers, ranges and lists in the order written', () => {
    expect(parsePageRanges('1-3,7', 9)).toEqual([1, 2, 3, 7])
    expect(parsePageRanges(' 2 , 5 - 6 ', 9)).toEqual([2, 5, 6])
    expect(parsePageRanges('3,1,3', 5)).toEqual([3, 1, 3])
    expect(parsePageRanges('4', 4)).toEqual([4])
  })

  it('reads "7-" as 7 to the last page and "all" as every page', () => {
    expect(parsePageRanges('4-', 6)).toEqual([4, 5, 6])
    expect(parsePageRanges('ALL', 3)).toEqual([1, 2, 3])
  })

  it('says which page does not exist', () => {
    expect(fails(() => parsePageRanges('9', 5))).toBe("Page 9 doesn't exist; the PDF has 5 pages.")
    expect(fails(() => parsePageRanges('4-9', 5))).toBe("Page 9 doesn't exist; the PDF has 5 pages.")
    expect(fails(() => parsePageRanges('2', 1))).toBe("Page 2 doesn't exist; the PDF has 1 page.")
  })

  it('explains the other mistakes in one sentence', () => {
    expect(fails(() => parsePageRanges('0', 5))).toBe('Page numbers start at 1; "0" is not a page.')
    expect(fails(() => parsePageRanges('5-2', 9))).toBe('The range 5-2 runs backwards; write 2-5 instead.')
    expect(fails(() => parsePageRanges('a-b', 9))).toBe('"a-b" is not a page or range; write pages like 1-3,7.')
    expect(fails(() => parsePageRanges('1,,2', 9))).toContain('empty entry')
    expect(fails(() => parsePageRanges('  ', 9))).toBe('No pages given; write pages like 1-3,7.')
  })
})

describe('resolvePages', () => {
  it('takes a number, a list or a string', () => {
    expect(resolvePages(3, 5)).toEqual([3])
    expect(resolvePages([5, 1], 5)).toEqual([5, 1])
    expect(resolvePages('2-3', 5)).toEqual([2, 3])
  })

  it('checks numbers against the page count', () => {
    expect(fails(() => resolvePages([6], 5))).toBe("Page 6 doesn't exist; the PDF has 5 pages.")
    expect(fails(() => resolvePages(1.5, 5))).toContain('not a page number')
    expect(fails(() => resolvePages([], 5))).toContain('No pages given')
  })
})

describe('formatPageRanges', () => {
  it('writes runs as ranges', () => {
    expect(formatPageRanges([3, 1, 2, 7, 3])).toBe('1-3,7')
    expect(formatPageRanges([])).toBe('')
  })
})

describe('formatPageOrder', () => {
  it('keeps the order and joins only runs that count up by one', () => {
    expect(formatPageOrder([3, 1, 2, 5])).toBe('3,1-2,5')
    expect(formatPageOrder([1, 2, 3])).toBe('1-3')
    expect(formatPageOrder([2, 1])).toBe('2,1')
    expect(formatPageOrder([4, 4, 5])).toBe('4,4-5')
    expect(formatPageOrder([])).toBe('')
  })
  it('reads back as the same pages through parsePageRanges', () => {
    const pages = [7, 3, 4, 5, 1, 1, 9]
    expect(parsePageRanges(formatPageOrder(pages), 9)).toEqual(pages)
  })
})
