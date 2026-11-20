import { describe, expect, it } from 'vitest'
import { PdfError } from '@shared/pdf/errors'
import { applyPageOps, deletePages, extract, insertBlank, insertFrom, merge, movePages, rotate, split } from '@shared/pdf/pageOps'
import { buildBigPdf } from '../../../scripts/make-pdf-fixtures.mjs'
import { makePdf, numbered, pageTexts, pdfFixture, shape } from './helpers'

const fails = async (p: Promise<unknown>): Promise<PdfError> => {
  try {
    await p
  } catch (e) {
    expect(e).toBeInstanceOf(PdfError)
    return e as PdfError
  }
  throw new Error('did not throw')
}

describe('merge', () => {
  it('joins files in order and takes page ranges per file', async () => {
    const a = await numbered(3, 'A')
    const b = await numbered(2, 'B')
    const c = await numbered(4, 'C')
    const out = await merge([{ bytes: a }, { bytes: b, pages: '2' }, { bytes: c, pages: '3-4,1' }])
    expect((await shape(out)).widths).toEqual([400, 410, 420, 410, 420, 430, 400])
    expect(await pageTexts(out)).toEqual(['A 1', 'A 2', 'A 3', 'B 2', 'C 3', 'C 4', 'C 1'])
  })

  it('does not change its inputs', async () => {
    const a = await numbered(2)
    const copy = a.slice()
    await merge([{ bytes: a }, { bytes: a }])
    expect(a).toEqual(copy)
  })

  it('names the file and the page when a range is wrong', async () => {
    const e = await fails(merge([{ bytes: await numbered(2) }, { bytes: await numbered(3), pages: '9' }]))
    expect(e.message).toBe("File 2: Page 9 doesn't exist; the PDF has 3 pages.")
    expect((await fails(merge([]))).message).toBe('Add at least one PDF to merge.')
  })
})

describe('split and extract', () => {
  it('splits into one file per range', async () => {
    const parts = await split(await numbered(9), ['1-3', '4-9', '2,2'])
    expect(parts).toHaveLength(3)
    expect((await shape(parts[0])).widths).toEqual([400, 410, 420])
    expect((await shape(parts[1])).widths).toEqual([430, 440, 450, 460, 470, 480])
    expect((await shape(parts[2])).widths).toEqual([410, 410])
    expect(await pageTexts(parts[0])).toEqual(['Page 1', 'Page 2', 'Page 3'])
  })

  it('extracts pages in the order given', async () => {
    const out = await extract(await numbered(6), '5,1-2')
    expect(await pageTexts(out)).toEqual(['Page 5', 'Page 1', 'Page 2'])
  })

  it('says what is wrong with a range', async () => {
    expect((await fails(split(await numbered(5), ['1-3', '4-9']))).message).toBe("Page 9 doesn't exist; the PDF has 5 pages.")
    expect((await fails(split(await numbered(5), []))).code).toBe('input')
  })
})

describe('rotate', () => {
  it('turns pages on top of the turn they have, in either direction', async () => {
    const base = await makePdf([{ lines: ['one'] }, { lines: ['two'], rotate: 90 }, { lines: ['three'] }])
    let out = await rotate(base, '2-3', 90)
    expect((await shape(out)).rotations).toEqual([0, 180, 90])
    out = await rotate(out, [1, 2], -90)
    expect((await shape(out)).rotations).toEqual([270, 90, 90])
    out = await rotate(out, 'all', 360)
    expect((await shape(out)).rotations).toEqual([270, 90, 90])
  })

  it('keeps the page size and the text', async () => {
    const out = await rotate(await numbered(3), '2', 270)
    expect((await shape(out)).widths).toEqual([400, 410, 420])
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2', 'Page 3'])
  })

  it('refuses turns that are not quarter turns', async () => {
    expect((await fails(rotate(await numbered(2), '1', 45))).message).toContain('multiple of 90')
  })
})

describe('deletePages', () => {
  it('removes the pages and keeps the order of the rest', async () => {
    const out = await deletePages(await numbered(6), '2,4-5')
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 3', 'Page 6'])
    expect((await shape(out)).widths).toEqual([400, 420, 450])
  })

  it('will not remove every page', async () => {
    expect((await fails(deletePages(await numbered(2), 'all'))).message).toBe("Can't delete every page; keep at least one.")
  })
})

describe('movePages', () => {
  it('moves a page to the front', async () => {
    const out = await movePages(await numbered(7), '7', 1)
    expect(await pageTexts(out)).toEqual(['Page 7', 'Page 1', 'Page 2', 'Page 3', 'Page 4', 'Page 5', 'Page 6'])
  })

  it('moves several pages, in the order given, before a page', async () => {
    const out = await movePages(await numbered(6), '1,2', 5)
    expect(await pageTexts(out)).toEqual(['Page 3', 'Page 4', 'Page 1', 'Page 2', 'Page 5', 'Page 6'])
    const back = await movePages(await numbered(6), '6,2', 4)
    expect(await pageTexts(back)).toEqual(['Page 1', 'Page 3', 'Page 6', 'Page 2', 'Page 4', 'Page 5'])
  })

  it('moves to the end with the page count plus one', async () => {
    const out = await movePages(await numbered(4), '1', 5)
    expect(await pageTexts(out)).toEqual(['Page 2', 'Page 3', 'Page 4', 'Page 1'])
  })

  it('leaves the order alone when a page is moved before itself', async () => {
    const out = await movePages(await numbered(4), '2', 2)
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2', 'Page 3', 'Page 4'])
  })

  it('says what "before" can be', async () => {
    expect((await fails(movePages(await numbered(4), '1', 6))).message).toBe("Can't put pages before page 6; the PDF has 4 pages, so use 1 to 5 (5 is the end).")
  })
})

describe('insertBlank', () => {
  it('matches the page it goes before, or the last page at the end', async () => {
    const base = await numbered(3)
    let out = await insertBlank(base, 2)
    expect((await shape(out)).widths).toEqual([400, 410, 410, 420])
    expect((await pageTexts(out))[1]).toBe('')
    out = await insertBlank(base, 4)
    expect((await shape(out)).widths).toEqual([400, 410, 420, 420])
  })

  it('swaps width and height for a page turned a quarter', async () => {
    const base = await makePdf([{ lines: ['x'], size: [300, 500], rotate: 90 }])
    const out = await insertBlank(base, 1)
    const s = await shape(out)
    expect([s.widths[0], s.heights[0], s.rotations[0]]).toEqual([500, 300, 0])
  })

  it('takes a named or numeric size', async () => {
    const base = await numbered(1)
    expect(await shape(await insertBlank(base, 1, 'a4'))).toMatchObject({ widths: [595.28, 400], heights: [841.89, 600] })
    expect(await shape(await insertBlank(base, 2, [200, 100]))).toMatchObject({ widths: [400, 200], heights: [600, 100] })
    expect(await shape(await insertBlank(base, 2, { width: 150, height: 250 }))).toMatchObject({ widths: [400, 150] })
    expect((await fails(insertBlank(base, 1, [0, 10]))).code).toBe('input')
  })
})

describe('insertFrom', () => {
  it('inserts all or some pages of another file', async () => {
    const base = await numbered(3, 'A')
    const other = await numbered(4, 'B')
    expect(await pageTexts(await insertFrom(base, 2, other, '3-4'))).toEqual(['A 1', 'B 3', 'B 4', 'A 2', 'A 3'])
    expect(await pageTexts(await insertFrom(base, 1, other, '2'))).toEqual(['B 2', 'A 1', 'A 2', 'A 3'])
    expect((await pageTexts(await insertFrom(base, 4, other))).length).toBe(7)
  })

  it('names a page that does not exist in the other file', async () => {
    expect((await fails(insertFrom(await numbered(2), 1, await numbered(2), '5'))).message).toBe("Page 5 doesn't exist; the PDF has 2 pages.")
  })
})

describe('applyPageOps', () => {
  it('runs the pdf-organize scenario: merge three, delete 2, rotate 5, move 7 to the front, split off 1-3', async () => {
    const merged = await merge([{ bytes: await numbered(3, 'A') }, { bytes: await numbered(3, 'B') }, { bytes: await numbered(3, 'C') }])
    const out = await applyPageOps(merged, [
      { op: 'delete', pages: '2' },
      { op: 'rotate', pages: '5', degrees: 90 },
      { op: 'move', pages: '7', before: 1 }
    ])
    expect(await pageTexts(out)).toEqual(['C 2', 'A 1', 'A 3', 'B 1', 'B 2', 'B 3', 'C 1', 'C 3'])
    expect((await shape(out)).rotations).toEqual([0, 0, 0, 0, 0, 90, 0, 0])
    const [head] = await split(out, ['1-3'])
    expect(await pageTexts(head)).toEqual(['C 2', 'A 1', 'A 3'])
  })

  it('numbers pages as the document is at each step', async () => {
    const out = await applyPageOps(await numbered(5), [
      { op: 'delete', pages: '1' },
      { op: 'rotate', pages: '1', degrees: 180 },
      { op: 'insert_blank', before: 1 },
      { op: 'insert_from', before: 6, bytes: await numbered(2, 'X'), pages: '2' }
    ])
    expect(await pageTexts(out)).toEqual(['', 'Page 2', 'Page 3', 'Page 4', 'Page 5', 'X 2'])
    expect((await shape(out)).rotations).toEqual([0, 180, 0, 0, 0, 0])
  })

  it('names the step that fails', async () => {
    const e = await fails(applyPageOps(await numbered(5), [{ op: 'delete', pages: '1' }, { op: 'rotate', pages: '5', degrees: 90 }]))
    expect(e.message).toBe("Step 2 (rotate): Page 5 doesn't exist; the PDF has 4 pages.")
    expect((await fails(applyPageOps(await numbered(2), [{ op: 'rotate', pages: '9', degrees: 90 }]))).message).toBe("Page 9 doesn't exist; the PDF has 2 pages.")
    expect((await fails(applyPageOps(await numbered(2), [{ op: 'spin' } as never]))).message).toContain('Unknown page operation "spin"')
    expect((await fails(applyPageOps(await numbered(2), []))).code).toBe('input')
  })

  it('never changes its input', async () => {
    const input = await numbered(3)
    const copy = input.slice()
    await applyPageOps(input, [{ op: 'delete', pages: '1' }])
    expect(input).toEqual(copy)
  })

  it('keeps the document information of the file it edits', async () => {
    const out = await applyPageOps(pdfFixture('text.pdf'), [{ op: 'rotate', pages: '1', degrees: 90 }])
    const { pdfInfo } = await import('@shared/pdf/info')
    const info = await pdfInfo(out, { skipText: true })
    expect([info.title, info.author]).toEqual(['Text fixture', 'Fixture Author'])
  })
})

describe('files that cannot be edited', () => {
  it('says a password protected file is protected', async () => {
    const e = await fails(rotate(pdfFixture('encrypted.pdf'), '1', 90))
    expect(e.code).toBe('encrypted')
    expect(e.message).toContain('password')
  })

  it('says a damaged file is damaged', async () => {
    const e = await fails(merge([{ bytes: pdfFixture('broken.pdf') }]))
    expect(e.code).toBe('broken')
    expect(e.message).toMatch(/^LeafWorks can't read this PDF/)
  })
})

describe('a 300 page file', () => {
  it('goes through every operation without trouble', async () => {
    const big = await buildBigPdf(300)
    const [first, last] = await split(big, ['1-100', '201-300'])
    expect((await shape(first)).widths).toHaveLength(100)
    expect((await shape(last)).widths).toHaveLength(100)
    const out = await applyPageOps(big, [
      { op: 'rotate', pages: 'all', degrees: 90 },
      { op: 'delete', pages: '101-200' },
      { op: 'move', pages: '200', before: 1 }
    ])
    const s = await shape(out)
    expect(s.widths).toHaveLength(200)
    expect(new Set(s.rotations)).toEqual(new Set([90]))
    expect((await pageTexts(await extract(out, '1-2')))[0]).toMatch(/^Page 300 of 300\n/)
  }, 60000)
})
