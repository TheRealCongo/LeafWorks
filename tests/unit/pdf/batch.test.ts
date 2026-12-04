import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { cleanActions, runSteps, stepLabel } from '@shared/pdf/batch'
import { pdfInfo } from '@shared/pdf/info'
import { numbered, pageTexts } from './helpers'

describe('saved actions', () => {
  it('runs its steps in order on a PDF', async () => {
    const out = await runSteps(
      await numbered(2, 'Orders'),
      [{ op: 'sanitize' }, { op: 'rotate', degrees: 90 }, { op: 'pageNumbers', place: 'footer-center', text: 'Page {page} of {pages}' }, { op: 'watermark', text: 'DRAFT' }, { op: 'flatten' }, { op: 'reduce' }],
      { fileName: 'Orders.pdf', reencode: async () => null }
    )
    const info = await pdfInfo(out, { skipText: true })
    expect(info.pages.map((p) => p.rotation)).toEqual([90, 90])
    const text = await pageTexts(out)
    expect(text[0]).toContain('Page 1 of 2')
    expect(text[1]).toContain('Page 2 of 2')
    expect(text[1]).toContain('DRAFT')
  })

  it('protects with the password given when it runs, and asks for one when there is none', async () => {
    const out = await runSteps(await numbered(1), [{ op: 'protect' }], { fileName: 'x.pdf', password: 'pw' })
    await expect(PDFDocument.load(out)).rejects.toThrow(/encrypted/i)
    expect((await PDFDocument.load(out, { password: 'pw' })).getPageCount()).toBe(1)
    await expect(runSteps(await numbered(1), [{ op: 'protect' }], { fileName: 'x.pdf' })).rejects.toThrow('needs a password')
  })

  it('reads saved actions back, dropping what is malformed', () => {
    const raw = [
      { id: 'a', name: ' Publish ', steps: [{ op: 'rotate', degrees: 90 }, { op: 'rotate', degrees: 45 }, { op: 'nope' }, { op: 'watermark', text: '' }, { op: 'protect', password: 'leak' }] },
      { id: 'b', name: 'Empty', steps: [] },
      { name: 'No id', steps: [{ op: 'flatten' }] },
      'junk'
    ]
    expect(cleanActions(raw)).toEqual([{ id: 'a', name: 'Publish', steps: [{ op: 'rotate', degrees: 90 }, { op: 'protect' }] }])
    expect(cleanActions(null)).toEqual([])
    expect(stepLabel({ op: 'pageNumbers', place: 'header-right', text: '{page}' })).toBe('Add page numbers "{page}" (top right)')
  })
})
