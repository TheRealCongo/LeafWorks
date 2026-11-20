import { describe, expect, it } from 'vitest'
import { PDFDict, PDFDocument, PDFName, StandardFonts } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { WorkerMessageHandler } from 'pdfjs-dist/legacy/build/pdf.worker.mjs'
import { finishPdf, outlineFromDoc, parseDocDate, type PdfInfo } from '@shared/pdf/finish'
import { parseTg } from '@shared/tg/parse'

/** A print engine's output, close enough: a few pages of text, its own producer and dates, and an XMP packet. */
async function printed(pages = 6, created = new Date('2026-10-18T09:30:12Z')): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  const font = await doc.embedFont(StandardFonts.Helvetica)
  for (let n = 1; n <= pages; n++) {
    const page = doc.addPage([612, 792])
    page.drawText(`Page ${n} of the print`, { x: 72, y: 700, size: 12, font })
  }
  doc.setProducer('Skia/PDF m140')
  doc.setCreator('Chromium')
  doc.setTitle('untitled')
  doc.setCreationDate(created)
  doc.setModificationDate(created)
  const xmp = doc.context.stream('<x:xmpmeta><xmp:CreateDate>2026-10-18T09:30:12Z</xmp:CreateDate></x:xmpmeta>', { Type: 'Metadata', Subtype: 'XML' })
  doc.catalog.set(PDFName.of('Metadata'), doc.context.register(xmp))
  return doc.save()
}

const INFO: PdfInfo = {
  title: 'Bifrost Studio User Guide',
  subject: 'How-to guide',
  author: 'Team',
  version: '0.4.0',
  date: '14 October 2026'
}

async function reopen(bytes: Uint8Array): Promise<PDFDocument> {
  return PDFDocument.load(bytes, { updateMetadata: false })
}

// pdf.js reads the outline and the labels as a second, independent reader.
async function withPdfjs<T>(bytes: Uint8Array, fn: (doc: pdfjs.PDFDocumentProxy) => Promise<T>): Promise<T> {
  const g = globalThis as { pdfjsWorker?: unknown }
  g.pdfjsWorker ??= { WorkerMessageHandler }
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 })
  try {
    return await fn(await task.promise)
  } finally {
    await task.destroy()
  }
}

interface Mark { title: string; page: number; items: Mark[] }

async function outlineOf(bytes: Uint8Array): Promise<Mark[]> {
  return withPdfjs(bytes, async (doc) => {
    type Node = { title: string; dest: unknown; items: Node[] }
    const walk = async (nodes: Node[]): Promise<Mark[]> => {
      const out: Mark[] = []
      for (const n of nodes) {
        const dest = n.dest as unknown[]
        out.push({ title: n.title, page: (await doc.getPageIndex(dest[0] as never)) + 1, items: await walk(n.items) })
      }
      return out
    }
    return walk(((await doc.getOutline()) ?? []) as Node[])
  })
}

describe('metadata', () => {
  it('sets Title, Subject, Author, Creator and Producer', async () => {
    const out = await reopen(await finishPdf(await printed(), INFO))
    expect(out.getTitle()).toBe('Bifrost Studio User Guide')
    expect(out.getSubject()).toBe('How-to guide')
    expect(out.getAuthor()).toBe('Team')
    expect(out.getCreator()).toBe('LeafWorks 0.4.0')
    expect(out.getProducer()).toBe('LeafWorks 0.4.0')
  })

  it('takes a Producer from the caller, and leaves Subject and Author empty when there are none', async () => {
    const out = await reopen(await finishPdf(await printed(), { title: 'T', version: '1.2.3', producer: 'Chromium 140 and pdf-lib' }))
    expect(out.getProducer()).toBe('Chromium 140 and pdf-lib')
    expect(out.getSubject()).toBe('')
    expect(out.getAuthor()).toBe('')
  })

  it('takes Author from the front matter and from nowhere else', async () => {
    // The print engine, or the operating system, may have put the user's name in the file.
    const doc = await PDFDocument.load(await printed(), { updateMetadata: false })
    doc.setAuthor('Sam Writer')
    doc.setCreator('Sam Writer on DESKTOP-1')
    doc.setKeywords(['sw'])
    const input = await doc.save()
    expect((await reopen(await finishPdf(input, { ...INFO, author: 'Team Lead' }))).getAuthor()).toBe('Team Lead')
    for (const author of ['', '   ', undefined]) {
      const out = await reopen(await finishPdf(input, { title: 'T', version: '0.4.0', author }))
      expect(out.getAuthor(), JSON.stringify(author)).toBe('')
      expect(out.getCreator()).toBe('LeafWorks 0.4.0')
    }
    expect(Buffer.from(await finishPdf(input, { title: 'T', version: '0.4.0', author: '' })).includes('Sam Writer')).toBe(false)
  })

  it('shows the title in the window title bar', async () => {
    const out = await reopen(await finishPdf(await printed(), INFO))
    const prefs = out.catalog.lookup(PDFName.of('ViewerPreferences'), PDFDict)
    expect(prefs.get(PDFName.of('DisplayDocTitle'))?.toString()).toBe('true')
  })

  it('dates creation and modification at 00:00 UTC on the document\'s date', async () => {
    const out = await reopen(await finishPdf(await printed(), INFO))
    expect(out.getCreationDate()?.toISOString()).toBe('2026-10-14T00:00:00.000Z')
    expect(out.getModificationDate()?.toISOString()).toBe('2026-10-14T00:00:00.000Z')
  })

  it('writes the dates in PDF form, with the zone', async () => {
    const bytes = await finishPdf(await printed(), INFO)
    const out = await reopen(bytes)
    const info = out.context.lookup(out.context.trailerInfo.Info, PDFDict)
    expect(info.get(PDFName.of('CreationDate'))?.toString()).toBe('(D:20261014000000Z)')
    expect(info.get(PDFName.of('ModDate'))?.toString()).toBe('(D:20261014000000Z)')
  })

  it('gives the same metadata, and the same bytes, when the same source is exported at another time', async () => {
    const a = await finishPdf(await printed(6, new Date('2026-10-18T09:30:12Z')), INFO)
    const b = await finishPdf(await printed(6, new Date('2027-01-02T23:59:59Z')), INFO)
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
    const again = await finishPdf(a, INFO)
    const x = await reopen(again)
    expect(x.getCreationDate()?.toISOString()).toBe('2026-10-14T00:00:00.000Z')
    expect(Buffer.from(await finishPdf(a, INFO)).equals(Buffer.from(again))).toBe(true)
  })

  it('removes the engine\'s XMP packet, which would carry the time of the export', async () => {
    const input = await printed()
    expect((await reopen(input)).catalog.has(PDFName.of('Metadata'))).toBe(true)
    const out = await reopen(await finishPdf(input, INFO))
    expect(out.catalog.has(PDFName.of('Metadata'))).toBe(false)
    expect(Buffer.from(await finishPdf(input, INFO)).includes('2026-10-18T09:30:12Z')).toBe(false)
  })

  it('removes both dates when the document has none, rather than keep the time of the export', async () => {
    for (const date of [undefined, null, '', 'sometime in October', '31 February 2026']) {
      const out = await reopen(await finishPdf(await printed(), { ...INFO, date }))
      expect(out.getCreationDate()).toBeUndefined()
      expect(out.getModificationDate()).toBeUndefined()
    }
  })

  it('leaves the pages alone', async () => {
    const input = await printed(4)
    const out = await finishPdf(input, { ...INFO, outline: [{ title: 'A', page: 1 }] })
    const text = async (b: Uint8Array): Promise<string[]> =>
      withPdfjs(b, async (doc) => {
        const out: string[] = []
        for (let n = 1; n <= doc.numPages; n++) out.push((await (await doc.getPage(n)).getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join(''))
        return out
      })
    expect(await text(out)).toEqual(await text(input))
    expect((await reopen(out)).getPageCount()).toBe(4)
  })

  it('refuses bytes that are not a PDF', async () => {
    await expect(finishPdf(new Uint8Array([1, 2, 3, 4]), INFO)).rejects.toThrow()
  })
})

describe('parseDocDate', () => {
  it('reads the forms a document\'s date takes', () => {
    const day = '2026-10-14T00:00:00.000Z'
    for (const s of ['14 October 2026', '14 Oct 2026', '  14   October   2026 ', 'October 14, 2026', 'Oct 14 2026', '2026-10-14', '14 october 2026']) {
      expect(parseDocDate(s)?.toISOString(), s).toBe(day)
    }
    expect(parseDocDate('1 September 2026')?.toISOString()).toBe('2026-09-01T00:00:00.000Z')
    expect(parseDocDate('29 February 2028')?.toISOString()).toBe('2028-02-29T00:00:00.000Z')
    expect(parseDocDate(new Date('2026-10-14T13:00:00Z'))?.toISOString()).toBe('2026-10-14T13:00:00.000Z')
  })

  it('refuses what is not a date', () => {
    for (const s of ['', '   ', 'soon', '31 February 2026', '29 February 2026', '32 October 2026', '14 Octob 2026', '14 October', '2026-13-01', '2026-10-00', 'Fall 2026']) {
      expect(parseDocDate(s), s).toBeNull()
    }
    expect(parseDocDate(null)).toBeNull()
    expect(parseDocDate(undefined)).toBeNull()
    expect(parseDocDate(new Date('nope'))).toBeNull()
  })
})

describe('outline', () => {
  const outline = [
    { title: 'Preface', page: 2 },
    {
      title: 'Chapter 1 - Getting Started',
      page: 4,
      children: [
        { title: 'Section I - Install Bifrost Studio', page: 4 },
        { title: 'Section II - Über "quotes" (ü) ✓', page: 6 }
      ]
    },
    { title: 'Appendix A - Keys', page: 6 }
  ]

  it('writes bookmarks with their nesting, titles and pages', async () => {
    const out = await finishPdf(await printed(), { ...INFO, outline })
    expect(await outlineOf(out)).toEqual([
      { title: 'Preface', page: 2, items: [] },
      {
        title: 'Chapter 1 - Getting Started',
        page: 4,
        items: [
          { title: 'Section I - Install Bifrost Studio', page: 4, items: [] },
          { title: 'Section II - Über "quotes" (ü) ✓', page: 6, items: [] }
        ]
      },
      { title: 'Appendix A - Keys', page: 6, items: [] }
    ])
  })

  it('opens the bookmarks panel and counts the open children', async () => {
    const out = await reopen(await finishPdf(await printed(), { ...INFO, outline }))
    expect(out.catalog.get(PDFName.of('PageMode'))?.toString()).toBe('/UseOutlines')
    const root = out.catalog.lookup(PDFName.of('Outlines'), PDFDict)
    expect(root.get(PDFName.of('Count'))?.toString()).toBe('5')
    const chapter = root.lookup(PDFName.of('First'), PDFDict).lookup(PDFName.of('Next'), PDFDict)
    expect(chapter.get(PDFName.of('Count'))?.toString()).toBe('2')
  })

  it('keeps a page number inside the document', async () => {
    const out = await finishPdf(await printed(3), { ...INFO, outline: [{ title: 'Late', page: 99 }, { title: 'Early', page: 0 }, { title: 'Half', page: 2.4 }] })
    expect((await outlineOf(out)).map((m) => m.page)).toEqual([3, 1, 2])
  })

  it('replaces the outline the PDF has, and an empty list removes it', async () => {
    const first = await finishPdf(await printed(), { ...INFO, outline })
    const second = await finishPdf(first, { ...INFO, outline: [{ title: 'Only', page: 3 }] })
    expect(await outlineOf(second)).toEqual([{ title: 'Only', page: 3, items: [] }])
    const none = await finishPdf(second, { ...INFO, outline: [] })
    expect(await outlineOf(none)).toEqual([])
    expect((await reopen(none)).catalog.has(PDFName.of('Outlines'))).toBe(false)
  })

  it('leaves the outline alone when none is given', async () => {
    const first = await finishPdf(await printed(), { ...INFO, outline })
    const second = await finishPdf(first, INFO)
    expect((await outlineOf(second)).map((m) => m.title)).toEqual(['Preface', 'Chapter 1 - Getting Started', 'Appendix A - Keys'])
  })

  it('opens with the bookmarks panel showing whenever the PDF has bookmarks', async () => {
    const mode = async (b: Uint8Array): Promise<string | undefined> => (await reopen(b)).catalog.get(PDFName.of('PageMode'))?.toString()
    const withOutline = await finishPdf(await printed(), { ...INFO, outline })
    expect(await mode(withOutline)).toBe('/UseOutlines')
    // A PDF that came with bookmarks (from the print engine) but no panel setting gets it too.
    const doc = await reopen(withOutline)
    doc.catalog.delete(PDFName.of('PageMode'))
    const bare = await doc.save()
    expect(await mode(bare)).toBeUndefined()
    expect(await mode(await finishPdf(bare, INFO))).toBe('/UseOutlines')
    // And one with none does not ask for it.
    expect(await mode(await finishPdf(await printed(), INFO))).toBeUndefined()
    expect(await mode(await finishPdf(withOutline, { ...INFO, outline: [] }))).toBeUndefined()
  })

  it('does not leave the old bookmarks behind in the file', async () => {
    const first = await finishPdf(await printed(), { ...INFO, outline: [{ title: 'OldBookmarkTitleZ', page: 1 }] })
    const second = await finishPdf(first, { ...INFO, outline: [{ title: 'Fresh', page: 1 }] })
    const objects = (await reopen(second)).context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFDict && o.has(PDFName.of('Title')) && o.has(PDFName.of('Parent')))
    expect(objects).toHaveLength(1)
  })
})

describe('outlineFromDoc', () => {
  const doc = parseTg(
    '# Preface\n\nP-1. One.\n\n# Chapter 1 - First\n<!-- header: H -->\n\n## Section I - Alpha\n\n1-1. x\n\n## Not a section\n\n## Section II - *Beta*\n\n# Chapter 2 - Second\n<!-- header: H -->\n\n## Section I - Gamma\n\n# Appendix A - Keys\n<!-- header: H -->\n'
  )
  const at = (title: string): string => {
    const b = doc.blocks.find((x) => (x.type === 'front' && x.which === title) || (x.type === 'part' && x.title === title) || (x.type === 'band' && x.section && x.numeral !== null && JSON.stringify(x.title).includes(title)))!
    return b.id
  }

  it('lists the front parts and parts, with the section bands of each beneath it', () => {
    const pages = new Map([[at('Preface'), 2], [at('First'), 3], [at('Alpha'), 3], [at('Beta'), 5], [at('Second'), 6], [at('Gamma'), 7], [at('Keys'), 9]])
    expect(outlineFromDoc(doc, (id) => pages.get(id))).toEqual([
      { title: 'Preface', page: 2 },
      {
        title: 'Chapter 1 - First',
        page: 3,
        children: [
          { title: 'Section I - Alpha', page: 3 },
          { title: 'Section II - Beta', page: 5 }
        ]
      },
      { title: 'Chapter 2 - Second', page: 6, children: [{ title: 'Section I - Gamma', page: 7 }] },
      { title: 'Appendix A - Keys', page: 9 }
    ])
  })

  it('leaves out what has no page, and the bands under a part with no page', () => {
    const pages = new Map([[at('Preface'), 2], [at('Alpha'), 3], [at('Second'), 6], [at('Keys'), 9]])
    expect(outlineFromDoc(doc, (id) => pages.get(id))).toEqual([
      { title: 'Preface', page: 2 },
      { title: 'Chapter 2 - Second', page: 6 },
      { title: 'Appendix A - Keys', page: 9 }
    ])
    expect(outlineFromDoc(doc, () => undefined)).toEqual([])
  })

  it('feeds finishPdf', async () => {
    const pages = new Map([[at('Preface'), 2], [at('First'), 3], [at('Alpha'), 3]])
    const out = await finishPdf(await printed(), { ...INFO, outline: outlineFromDoc(doc, (id) => pages.get(id)) })
    expect(await outlineOf(out)).toEqual([
      { title: 'Preface', page: 2, items: [] },
      { title: 'Chapter 1 - First', page: 3, items: [{ title: 'Section I - Alpha', page: 3, items: [] }] }
    ])
  })
})

describe('page labels', () => {
  const labels = async (bytes: Uint8Array): Promise<string[] | null> => withPdfjs(bytes, (doc) => doc.getPageLabels())

  it('numbers ranges of pages in their own styles', async () => {
    const out = await finishPdf(await printed(7), {
      ...INFO,
      pageLabels: [
        { page: 1, style: 'roman-lower' },
        { page: 3, style: 'decimal' },
        { page: 6, style: 'alpha-upper', prefix: 'App-' },
        { page: 7, style: 'none', prefix: 'Back' }
      ]
    })
    expect(await labels(out)).toEqual(['i', 'ii', '1', '2', '3', 'App-A', 'Back'])
  })

  it('starts a range at a number', async () => {
    const out = await finishPdf(await printed(4), { ...INFO, pageLabels: [{ page: 1, style: 'decimal' }, { page: 3, style: 'decimal', start: 10 }] })
    expect(await labels(out)).toEqual(['1', '2', '10', '11'])
  })

  it('begins at page 1 whatever the first range says, and ignores pages outside the document', async () => {
    const out = await finishPdf(await printed(4), { ...INFO, pageLabels: [{ page: 3, style: 'roman-upper' }, { page: 9, style: 'alpha-lower' }, { page: 0, style: 'alpha-lower' }] })
    expect(await labels(out)).toEqual(['1', '2', 'I', 'II'])
  })

  it('leaves labels alone when none are given, and removes them for an empty list', async () => {
    const first = await finishPdf(await printed(3), { ...INFO, pageLabels: [{ page: 1, style: 'roman-lower' }] })
    expect(await labels(await finishPdf(first, INFO))).toEqual(['i', 'ii', 'iii'])
    expect(await labels(await finishPdf(first, { ...INFO, pageLabels: [] }))).toBeNull()
  })
})
