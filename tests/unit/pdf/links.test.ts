import { PDFDocument, PDFName, PDFString } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { editLinks, listLinks, parseTarget, targetLabel } from '@shared/pdf/links'
import { PdfError } from '@shared/pdf/errors'
import { withPdfJs } from '@shared/pdf/pdfjs'
import { numbered } from './helpers'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const seen = (bytes: Uint8Array, page: number): Promise<any[]> => withPdfJs(bytes, {}, async (doc) => (await doc.getPage(page)).getAnnotations())

describe('parseTarget', () => {
  it('reads page numbers, web addresses and mail addresses', () => {
    expect(parseTarget('3', 5)).toEqual({ kind: 'page', page: 3 })
    expect(parseTarget('page 2', 5)).toEqual({ kind: 'page', page: 2 })
    expect(parseTarget('9', 5)).toBeNull()
    expect(parseTarget('https://example.com/a?b=1', 5)).toEqual({ kind: 'url', url: 'https://example.com/a?b=1' })
    expect(parseTarget('www.example.com', 5)).toEqual({ kind: 'url', url: 'https://www.example.com' })
    expect(parseTarget('ops@example.com', 5)).toEqual({ kind: 'url', url: 'mailto:ops@example.com' })
    expect(parseTarget('javascript:alert(1)', 5)).toBeNull()
    expect(parseTarget('not a link', 5)).toBeNull()
    expect(targetLabel({ kind: 'url', url: 'mailto:ops@example.com' })).toBe('ops@example.com')
  })
})

describe('editLinks', () => {
  it('adds a web link and a page link that readers follow, lists them, then changes and removes them', async () => {
    const base = await numbered(3)
    const added = await editLinks(base, [
      { op: 'add', page: 1, rect: { x: 72, y: 700, w: 200, h: 14 }, target: { kind: 'url', url: 'https://example.com' } },
      { op: 'add', page: 1, rect: { x: 72, y: 650, w: 120, h: 14 }, target: { kind: 'page', page: 3 } }
    ])
    const list = await listLinks(added)
    expect(list.map((l) => [l.page, l.target])).toEqual([
      [1, { kind: 'url', url: 'https://example.com' }],
      [1, { kind: 'page', page: 3 }]
    ])
    expect(list[0].rect).toEqual({ x: 72, y: 700, w: 200, h: 14 })
    const annots = await seen(added, 1)
    expect(annots.map((a) => a.subtype)).toEqual(['Link', 'Link'])
    expect(annots[0].url).toBe('https://example.com/')
    expect(annots[1].dest).toBeTruthy()

    const changed = await editLinks(added, [
      { op: 'set', page: 1, index: list[0].index, target: { kind: 'page', page: 2 } },
      { op: 'remove', page: 1, index: list[1].index }
    ])
    expect((await listLinks(changed)).map((l) => l.target)).toEqual([{ kind: 'page', page: 2 }])
  })

  it('follows named destinations, old style and in the names tree', async () => {
    const doc = await PDFDocument.load(await numbered(3))
    const ctx = doc.context
    const p2 = doc.getPage(1).ref
    const p3 = doc.getPage(2).ref
    doc.catalog.set(PDFName.of('Dests'), ctx.obj({ chap: [p2, PDFName.of('Fit')] }))
    doc.catalog.set(PDFName.of('Names'), ctx.obj({ Dests: ctx.obj({ Kids: [ctx.obj({ Names: [PDFString.of('end'), ctx.obj({ D: [p3, PDFName.of('Fit')] })] })] }) }))
    const page = doc.getPage(0)
    page.node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 10, 10], Dest: PDFName.of('chap') })))
    page.node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 20, 10, 30], A: { S: 'GoTo', D: PDFString.of('end') } })))
    page.node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 40, 10, 50], A: { S: 'Launch', F: PDFString.of('run.exe') } })))
    const list = await listLinks(await doc.save())
    expect(list.map((l) => l.target)).toEqual([
      { kind: 'page', page: 2 },
      { kind: 'page', page: 3 },
      { kind: 'other', label: 'Opens a file: run.exe' }
    ])
  })

  it('explains what it refuses', async () => {
    const base = await numbered(2)
    await expect(editLinks(base, [{ op: 'add', page: 1, rect: { x: 1, y: 1, w: 10, h: 10 }, target: { kind: 'url', url: 'javascript:x' } }])).rejects.toThrow('web address')
    await expect(editLinks(base, [{ op: 'add', page: 1, rect: { x: 1, y: 1, w: 10, h: 10 }, target: { kind: 'page', page: 7 } }])).rejects.toThrow("Page 7 doesn't exist")
    await expect(editLinks(base, [{ op: 'remove', page: 1, index: 0 }])).rejects.toBeInstanceOf(PdfError)
    await expect(editLinks(base, [{ op: 'add', page: 1, rect: { x: 1, y: 1, w: 0, h: 10 }, target: { kind: 'page', page: 1 } }])).rejects.toThrow('width and height')
  })
})

describe('several edits at once', () => {
  it('removes two links on one page and changes a third, whatever order they are named in', async () => {
    const t = (url: string) => ({ kind: 'url' as const, url })
    const three = await editLinks(await numbered(2), [
      { op: 'add', page: 1, rect: { x: 10, y: 10, w: 10, h: 10 }, target: t('https://a.example') },
      { op: 'add', page: 1, rect: { x: 10, y: 30, w: 10, h: 10 }, target: t('https://b.example') },
      { op: 'add', page: 1, rect: { x: 10, y: 50, w: 10, h: 10 }, target: t('https://c.example') }
    ])
    const [a, b, c] = await listLinks(three)
    const out = await editLinks(three, [
      { op: 'remove', page: 1, index: a.index },
      { op: 'set', page: 1, index: b.index, target: { kind: 'page', page: 2 } },
      { op: 'remove', page: 1, index: c.index }
    ])
    expect((await listLinks(out)).map((l) => l.target)).toEqual([{ kind: 'page', page: 2 }])
  })
})
