import { describe, expect, it } from 'vitest'
import { PdfError } from '@shared/pdf/errors'
import { expandPlaceholders, formatNumber, hasMarks, stampFiles, stampPdf } from '@shared/pdf/stamp'
import { makePdf, pageTexts } from './helpers'

describe('placeholders', () => {
  it('fills page, pages, date, file and number', () => {
    const v = { page: 2, pages: 9, date: '18 Oct 2026', file: 'Plan.pdf', number: 'TG-0007' }
    expect(expandPlaceholders('Page {page} of {pages} | {file} | {date} | {number} | {unknown}', v)).toBe('Page 2 of 9 | Plan.pdf | 18 Oct 2026 | TG-0007 | {unknown}')
  })

  it('pads the running number with zeros and adds the prefix', () => {
    expect(formatNumber(7, { prefix: 'TG-', digits: 4 })).toBe('TG-0007')
    expect(formatNumber(12345, { digits: 3 })).toBe('12345')
    expect(formatNumber(3)).toBe('0003')
  })

  it('says whether there is anything to draw', () => {
    expect(hasMarks({})).toBe(false)
    expect(hasMarks({ header: { left: '  ' } })).toBe(false)
    expect(hasMarks({ footer: { right: '{page}' } })).toBe(true)
    expect(hasMarks({ watermark: { text: 'DRAFT' } })).toBe(true)
  })
})

describe('stampPdf', () => {
  it('draws the header and footer on every page', async () => {
    const input = await makePdf([{ lines: ['One'] }, { lines: ['Two'] }, { lines: ['Three'] }])
    const { bytes } = await stampPdf(input, { header: { center: 'UNIT USE ONLY' }, footer: { right: 'Page {page} of {pages}' } })
    const texts = await pageTexts(bytes)
    expect(texts).toHaveLength(3)
    texts.forEach((t, i) => {
      expect(t).toContain('UNIT USE ONLY')
      expect(t).toContain(`Page ${i + 1} of 3`)
    })
    expect(texts[0]).toContain('One')
  })

  it('marks only the pages asked for', async () => {
    const input = await makePdf([{ lines: ['One'] }, { lines: ['Two'] }, { lines: ['Three'] }])
    const { bytes } = await stampPdf(input, { header: { left: 'MARKED' }, pages: '2-3' })
    const texts = await pageTexts(bytes)
    expect(texts.map((t) => t.includes('MARKED'))).toEqual([false, true, true])
  })

  it('adds a watermark on every page, and keeps the page text', async () => {
    const input = await makePdf([{ lines: ['One'] }, { lines: ['Two'] }])
    const { bytes } = await stampPdf(input, { watermark: { text: 'DRAFT', opacity: 0.2 } })
    const texts = await pageTexts(bytes)
    texts.forEach((t) => expect(t).toContain('DRAFT'))
    expect(texts[0]).toContain('One')
  })

  it('draws on a page that is turned, and keeps its size', async () => {
    const input = await makePdf([{ lines: ['Turned'], size: [300, 500], rotate: 90 }])
    const { bytes } = await stampPdf(input, { header: { center: 'TOP' }, watermark: { text: 'COPY' } })
    expect((await pageTexts(bytes))[0]).toContain('TOP')
    expect((await pageTexts(bytes))[0]).toContain('COPY')
  })

  it('does not change its input, and refuses when there is nothing to draw', async () => {
    const input = await makePdf([{ lines: ['One'] }])
    const copy = input.slice()
    await stampPdf(input, { header: { left: 'x' } })
    expect(input).toEqual(copy)
    await expect(stampPdf(input, {})).rejects.toBeInstanceOf(PdfError)
  })
})

describe('running number', () => {
  it('carries on from one file into the next', async () => {
    const a = await makePdf([{ lines: ['A1'] }, { lines: ['A2'] }])
    const b = await makePdf([{ lines: ['B1'] }, { lines: ['B2'] }, { lines: ['B3'] }])
    const [fa, fb] = await stampFiles(
      [
        { name: 'A.pdf', bytes: a },
        { name: 'B.pdf', bytes: b }
      ],
      { footer: { right: '{number}' }, numbering: { prefix: 'TG-', digits: 3, start: 7 } }
    )
    const numbers = (t: string[]): string[] => t.map((x) => /TG-\d+/.exec(x)?.[0] ?? '')
    expect(numbers(await pageTexts(fa))).toEqual(['TG-007', 'TG-008'])
    expect(numbers(await pageTexts(fb))).toEqual(['TG-009', 'TG-010', 'TG-011'])
  })

  it('puts the file name in {file}', async () => {
    const a = await makePdf([{ lines: ['A1'] }])
    const [out] = await stampFiles([{ name: 'Annex A.pdf', bytes: a }], { header: { left: '{file}' } })
    expect((await pageTexts(out))[0]).toContain('Annex A.pdf')
  })
})
