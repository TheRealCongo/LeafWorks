import { PDFDocument, PDFName, PDFString } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { checkAccessibility, fixAccessibility } from '@shared/pdf/accessibility'
import { editLinks } from '@shared/pdf/links'
import { fromImages } from '@shared/pdf/pageOps'
import { makePdf, png } from './helpers'

const by = async (bytes: Uint8Array): Promise<Record<string, string>> => Object.fromEntries((await checkAccessibility(bytes)).map((c) => [c.id, c.status]))

describe('accessibility check', () => {
  it('fails an untagged file with no title or language, a picture-only page and links out of structure order', async () => {
    let bytes = await makePdf([{ lines: ['Some text'] }])
    bytes = await editLinks(bytes, [{ op: 'add', page: 1, rect: { x: 72, y: 700, w: 100, h: 14 }, target: { kind: 'url', url: 'https://example.com' } }])
    const merged = await PDFDocument.load(bytes)
    const pic = await PDFDocument.load(await fromImages([png(40, 40)]))
    const [p] = await merged.copyPages(pic, [0])
    merged.addPage(p)
    const s = await by(await merged.save())
    expect(s).toMatchObject({ tagged: 'failed', title: 'failed', language: 'failed', text: 'failed', bookmarks: 'passed', tabs: 'failed', fields: 'passed', figures: 'manual', order: 'manual' })
    const text = (await checkAccessibility(await merged.save())).find((c) => c.id === 'text')!
    expect(text.detail).toContain('Page 2 is a picture')
  })

  it('fixes the title, language and tab order', async () => {
    let bytes = await makePdf([{ lines: ['Some text'] }])
    bytes = await editLinks(bytes, [{ op: 'add', page: 1, rect: { x: 72, y: 700, w: 100, h: 14 }, target: { kind: 'page', page: 1 } }])
    const fixed = await fixAccessibility(bytes, { title: 'Field orders', language: 'en-US', tabs: true })
    expect(await by(fixed)).toMatchObject({ title: 'passed', language: 'passed', tabs: 'passed' })
    const doc = await PDFDocument.load(fixed)
    expect(doc.getTitle()).toBe('Field orders')
  })

  it('passes a tagged file and counts figures without alternate text', async () => {
    const doc = await PDFDocument.load(await makePdf([{ lines: ['x'] }]))
    const ctx = doc.context
    const fig1 = ctx.obj({ Type: 'StructElem', S: 'Figure', Alt: PDFString.of('A map') })
    const fig2 = ctx.obj({ Type: 'StructElem', S: 'Picture' })
    const h = ctx.obj({ Type: 'StructElem', S: 'H1' })
    const root = ctx.obj({ Type: 'StructTreeRoot', K: [ctx.register(h), ctx.register(fig1), ctx.register(fig2)], RoleMap: { Picture: PDFName.of('Figure') } })
    doc.catalog.set(PDFName.of('StructTreeRoot'), ctx.register(root))
    doc.catalog.set(PDFName.of('MarkInfo'), ctx.obj({ Marked: true }))
    const checks = await checkAccessibility(await doc.save())
    const get = (id: string) => checks.find((c) => c.id === id)!
    expect(get('tagged').status).toBe('passed')
    expect(get('headings').status).toBe('passed')
    expect(get('figures')).toMatchObject({ status: 'failed', detail: '1 of 2 figures have no alternate text.' })
  })
})
