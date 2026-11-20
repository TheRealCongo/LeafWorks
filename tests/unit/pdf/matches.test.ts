import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { findInPdf, findMatches, PATTERNS } from '../../../src/shared/pdf/matches'
import type { TextItem } from '../../../src/shared/pdf/text'

const item = (str: string, page = 1, y = 700, x = 50): TextItem => ({ str, x, y, w: str.length * 6, size: 12, page })

async function pdfWith(lines: string[][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  for (const page of lines) {
    const p = doc.addPage([400, 300])
    page.forEach((t, i) => p.drawText(t, { x: 40, y: 250 - i * 20, size: 12, font }))
  }
  return doc.save()
}

describe('redaction matches', () => {
  it('finds a term in any case and returns boxes', () => {
    const hits = findMatches([item('Dear Mr Smith, SMITH said'), item('Nothing here', 2)], { terms: ['smith'], patterns: [] })
    expect(hits.map((h) => h.text).sort()).toEqual(['SMITH', 'Smith'])
    expect(hits.every((h) => h.page === 1 && h.rects.length > 0 && h.rects[0].w > 0)).toBe(true)
  })

  it('match case keeps only the same spelling', () => {
    const hits = findMatches([item('Smith and SMITH and smith')], { terms: ['Smith'], patterns: [], matchCase: true })
    expect(hits.map((h) => h.text)).toEqual(['Smith'])
  })

  it('finds a term split across two lines', () => {
    const hits = findMatches([item('John', 1, 700), item('Smith', 1, 686)], { terms: ['John Smith'], patterns: [] })
    expect(hits).toHaveLength(1)
    expect(hits[0].rects).toHaveLength(2)
  })

  it('matches the presets', () => {
    const text = 'Mail jo.bloggs@example.co.uk or call 020 7946 0958, ref 1234567890123, year 2026, ext 12'
    const items = [item(text)]
    const found = (id: 'email' | 'phone' | 'digits'): string[] => findMatches(items, { terms: [], patterns: [id] }).map((h) => h.text)
    expect(found('email')).toEqual(['jo.bloggs@example.co.uk'])
    expect(found('phone')).toEqual(['020 7946 0958'])
    expect(found('digits')).toEqual(['1234567890123'])
    expect(Object.keys(PATTERNS)).toEqual(['email', 'phone', 'digits'])
  })

  it('reads a real PDF and names the pages with no text', async () => {
    const bytes = await pdfWith([['Account holder: Ada Lovelace'], [], ['Ada again']])
    const { matches, unreadable } = await findInPdf(bytes, { terms: ['ada'], patterns: [] })
    expect(matches.map((m) => m.page)).toEqual([1, 3])
    expect(unreadable).toEqual([2])
  })
})
