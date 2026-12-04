import { PDFDocument, PDFName, PDFNumber, PDFRef } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { setOutline } from '@shared/pdf/finish'
import { PdfError } from '@shared/pdf/errors'
import { cropPages, fromImages, isImageFile, merge, movePages, rangesBySize, replacePages, split } from '@shared/pdf/pageOps'
import { loadPdf } from '@shared/pdf/load'
import { readOutline } from '@shared/pdf/outline'
import { pdfInfo } from '@shared/pdf/info'
import { JPEG_1X1, makePdf, numbered, pageTexts, png, shape } from './helpers'

describe('fromImages', () => {
  it('makes one page per picture at the picture\'s own size', async () => {
    const out = await fromImages([png(200, 100), png(80, 160)])
    const s = await shape(out)
    expect(s.widths).toEqual([150, 60])
    expect(s.heights).toEqual([75, 120])
  })

  it('takes a JPG, and refuses something that is not a picture', async () => {
    expect((await shape(await fromImages([JPEG_1X1]))).widths).toHaveLength(1)
    await expect(fromImages([new Uint8Array([1, 2, 3])])).rejects.toBeInstanceOf(PdfError)
    await expect(fromImages([])).rejects.toBeInstanceOf(PdfError)
  })

  it('keeps a huge picture inside the page size limit', async () => {
    const s = await shape(await fromImages([png(30000, 100)]))
    expect(s.widths[0]).toBeLessThanOrEqual(14400)
    expect(s.widths[0] / s.heights[0]).toBeCloseTo(300, 0)
  })

  it('knows a picture from a PDF', async () => {
    expect(isImageFile(png(2, 2))).toBe(true)
    expect(isImageFile(JPEG_1X1)).toBe(true)
    expect(isImageFile(await makePdf([{ lines: ['x'] }]))).toBe(false)
  })
})

describe('merge with pictures, steps and outlines', () => {
  it('merges a picture between two PDFs as one page', async () => {
    const out = await merge([{ bytes: await numbered(2, 'A') }, { bytes: png(100, 50) }, { bytes: await numbered(1, 'B') }])
    const s = await shape(out)
    expect(s.widths).toEqual([400, 410, 75, 400])
    expect((await pageTexts(out))[3]).toContain('B 1')
  })

  it('reports each step, and a throw in a step stops the merge', async () => {
    const steps: [number, number][] = []
    await merge([{ bytes: await numbered(1) }, { bytes: await numbered(1) }], { onStep: (d, t) => void steps.push([d, t]) })
    expect(steps).toEqual([
      [1, 2],
      [2, 2]
    ])
    await expect(
      merge([{ bytes: await numbered(1) }, { bytes: await numbered(1) }], {
        onStep: (d) => {
          if (d === 1) throw new Error('stop')
        }
      })
    ).rejects.toThrow('stop')
  })

  it('keeps each file\'s outline under one entry per file, with the pages moved', async () => {
    const a = await setOutline(await numbered(3, 'A'), [{ title: 'A intro', page: 1 }, { title: 'A part', page: 3, children: [{ title: 'A deep', page: 3 }] }])
    const b = await setOutline(await numbered(2, 'B'), [{ title: 'B one', page: 2 }])
    const out = await merge(
      [
        { bytes: a, name: 'First.pdf' },
        { bytes: b, name: 'Second.pdf' }
      ],
      { outlines: true }
    )
    expect(await readOutline(out)).toEqual([
      { title: 'First.pdf', page: 1, children: [{ title: 'A intro', page: 1 }, { title: 'A part', page: 3, children: [{ title: 'A deep', page: 3 }] }] },
      { title: 'Second.pdf', page: 4, children: [{ title: 'B one', page: 5 }] }
    ])
  })

  it('adds one entry per file even when no file has bookmarks, at the first page that file contributes', async () => {
    const out = await merge(
      [
        { bytes: await numbered(2, 'A'), name: 'First.pdf' },
        { bytes: await numbered(3, 'B'), name: 'Second.pdf', pages: '2-3' },
        { bytes: png(100, 50), name: 'Scan.png' }
      ],
      { outlines: true }
    )
    expect(await readOutline(out)).toEqual([
      { title: 'First.pdf', page: 1 },
      { title: 'Second.pdf', page: 3 },
      { title: 'Scan.png', page: 5 }
    ])
  })

  it('writes no outline without the option', async () => {
    const out = await merge([{ bytes: await numbered(1, 'A'), name: 'A.pdf' }, { bytes: await numbered(1, 'B'), name: 'B.pdf' }])
    expect(await readOutline(out)).toEqual([])
  })

  it('leaves out outline entries whose pages were not taken', async () => {
    const a = await setOutline(await numbered(3, 'A'), [{ title: 'p1', page: 1 }, { title: 'p3', page: 3 }])
    const out = await merge([{ bytes: a, name: 'A.pdf', pages: '3' }], { outlines: true })
    expect(await readOutline(out)).toEqual([{ title: 'A.pdf', page: 1, children: [{ title: 'p3', page: 1 }] }])
  })
})

describe('replacePages', () => {
  it('swaps a range for pages of another PDF, in order, and removes the old pages', async () => {
    const base = await numbered(5, 'Old')
    const other = await numbered(3, 'New')
    const out = await replacePages(base, '2-3', other, '1,3')
    expect((await pdfInfo(out)).pageCount).toBe(5)
    expect((await pageTexts(out)).map((t) => t.replace(/\s+/g, ' ').trim())).toEqual(['Old 1', 'New 1', 'New 3', 'Old 4', 'Old 5'])
  })

  it('can replace with more or fewer pages', async () => {
    const out = await replacePages(await numbered(3, 'Old'), 2, await numbered(3, 'New'))
    expect((await pageTexts(out)).map((t) => t.trim())).toEqual(['Old 1', 'New 1', 'New 2', 'New 3', 'Old 3'])
    const fewer = await replacePages(await numbered(4, 'Old'), '2-4', await numbered(1, 'New'))
    expect((await pageTexts(fewer)).map((t) => t.trim())).toEqual(['Old 1', 'New 1'])
  })

  it('explains a bad page', async () => {
    await expect(replacePages(await numbered(2), '5', await numbered(1))).rejects.toThrow("Page 5 doesn't exist")
  })
})

describe('cropPages', () => {
  it('sets the crop box and leaves the text in the file', async () => {
    const base = await makePdf([{ lines: ['Top secret line'] }, { lines: ['Two'] }])
    const out = await cropPages(base, 1, { x: 50, y: 400, w: 300, h: 300 })
    const doc = await PDFDocument.load(out)
    expect(doc.getPage(0).getCropBox()).toEqual({ x: 50, y: 400, width: 300, height: 300 })
    expect(doc.getPage(1).getCropBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 })
    expect((await pageTexts(out))[0]).toContain('Top secret line')
  })

  it('keeps the box inside the page, and refuses one outside it', async () => {
    const base = await makePdf([{ lines: ['x'] }])
    const doc = await PDFDocument.load(await cropPages(base, 1, { x: -50, y: -50, w: 1000, h: 1000 }))
    expect(doc.getPage(0).getCropBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 })
    await expect(cropPages(base, 1, { x: 2000, y: 2000, w: 10, h: 10 })).rejects.toBeInstanceOf(PdfError)
    await expect(cropPages(base, 1, { x: 0, y: 0, w: 0, h: 10 })).rejects.toBeInstanceOf(PdfError)
  })
})

describe('moving pages in a nested page tree (what pages inherit stays theirs)', () => {
  it('keeps each page its inherited size and rotation, and the order asked for', async () => {
    // Four pages in two inner Pages nodes; size and rotation set on the inner nodes, not on the pages.
    const doc = await PDFDocument.create()
    for (let i = 0; i < 4; i++) doc.addPage([100 + i, 200])
    const ctx = doc.context
    const root = doc.catalog.Pages()
    const rootRef = doc.catalog.get(PDFName.of('Pages')) as PDFRef
    const pages = doc.getPages()
    const inner = [0, 1].map((k) => {
      const node = ctx.obj({ Type: 'Pages', Parent: rootRef, Kids: [pages[k * 2].ref, pages[k * 2 + 1].ref], Count: 2, MediaBox: [0, 0, 300 + k * 100, 400], Rotate: k ? 90 : 0 })
      const ref = ctx.register(node)
      for (const p of [pages[k * 2], pages[k * 2 + 1]]) {
        p.node.delete(PDFName.of('MediaBox'))
        p.node.set(PDFName.of('Parent'), ref)
      }
      return ref
    })
    root.set(PDFName.of('Kids'), ctx.obj(inner))
    root.set(PDFName.of('Count'), PDFNumber.of(4))
    const nested = await doc.save()
    const before = await pdfInfo(nested, { skipText: true })
    expect(before.pages.map((p) => [p.width, p.height, p.rotation])).toEqual([[300, 400, 0], [300, 400, 0], [400, 400, 90], [400, 400, 90]])
    const out = await movePages(nested, '3-4', 1)
    const after = await pdfInfo(out, { skipText: true })
    expect(after.pages.map((p) => [p.width, p.height, p.rotation])).toEqual([[400, 400, 90], [400, 400, 90], [300, 400, 0], [300, 400, 0]])
  })
})

describe('loading a damaged file', () => {
  const withJunk = (bytes: Uint8Array, junk: string, point: (text: string) => number): Uint8Array => {
    const text = Buffer.from(bytes).toString('latin1')
    const at = point(text)
    return new Uint8Array(Buffer.from(text.slice(0, at) + junk + text.slice(at), 'latin1'))
  }

  it('opens a file with junk nothing uses, and refuses one whose pages point at a broken or missing object', async () => {
    const good = await numbered(2)
    const junk = withJunk(good, ['99 0 obj', '<< /Type /Junk /Kids [ (unterminated', 'endobj', ''].join('\n'), (t) => t.lastIndexOf('xref'))
    expect((await loadPdf(junk)).getPageCount()).toBe(2)
    const doc = await PDFDocument.load(good)
    doc.getPages()[0].node.set(PDFName.of('Contents'), PDFRef.of(4242))
    const missing = await doc.save()
    await expect(loadPdf(missing)).rejects.toMatchObject({ code: 'broken' })
  })
})

describe('rangesBySize', () => {
  it('fills each part with as many pages as fit, and gives a page larger than the limit a part of its own', async () => {
    const bytes = await numbered(12)
    const one = (await split(bytes, ['1']))[0].length
    const limit = Math.floor(one * 3.2)
    const ranges = await rangesBySize(bytes, limit)
    const parts = await split(bytes, ranges)
    expect(ranges.join(',')).toMatch(/^1-\d+/)
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(limit)
    // Every page once, in order.
    expect(ranges.flatMap((r) => { const [a, b] = r.split('-').map(Number); return Array.from({ length: (b ?? a) - a + 1 }, (_, i) => a + i) })).toEqual(Array.from({ length: 12 }, (_, i) => i + 1))
    expect(await rangesBySize(bytes, 10)).toEqual(Array.from({ length: 12 }, (_, i) => String(i + 1)))
    expect(await rangesBySize(bytes, 1e9)).toEqual(['1-12'])
  })
})
