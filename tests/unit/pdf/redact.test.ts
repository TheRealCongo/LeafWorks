import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFPageLeaf, PDFRef, StandardFonts } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { markRedactions, readRedactionMarks } from '@shared/pdf/annotate'
import { PdfError } from '@shared/pdf/errors'
import { pdfInfo } from '@shared/pdf/info'
import { applyRedactions, type RedactOptions, type RenderPage } from '@shared/pdf/redact'
import { extractItems, extractText, findImages, findQuote } from '@shared/pdf/text'
import type { Rect } from '@shared/pdf/types'
import { fileHolds, pageTexts, png, renderWithMarks, shape } from './helpers'

const fails = async (p: Promise<unknown>): Promise<PdfError> => {
  try {
    await p
  } catch (e) {
    expect(e).toBeInstanceOf(PdfError)
    return e as PdfError
  }
  throw new Error('did not throw')
}

const XMP = (title: string): string =>
  `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`

/**
 * A three page file built to be hard to redact: page 2 holds the secrets in its text, a form field, a comment and
 * its document information, and the other pages link to it, share a radio group with it, and so reach it from
 * outside.
 */
async function trap(): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const [p1, p2, p3] = [doc.addPage([612, 792]), doc.addPage([612, 792]), doc.addPage([612, 792])]
  p1.drawText('Public introduction', { x: 72, y: 700, size: 14, font })
  p2.drawText('Name: Jane Q. Public', { x: 72, y: 700, size: 12, font })
  p2.drawText('Secret code: TANGO-4471', { x: 72, y: 670, size: 12, font })
  p2.drawText('Keep this line too', { x: 72, y: 640, size: 12, font })
  p3.drawText('Third page. Nothing secret here.', { x: 72, y: 700, size: 12, font })

  const form = doc.getForm()
  const code = form.createTextField('Code')
  code.setText('TANGO-4471')
  code.addToPage(p2, { x: 72, y: 500, width: 200, height: 20 })
  const choice = form.createRadioGroup('Choice')
  choice.addOptionToPage('Alpha-on-page-one', p1, { x: 72, y: 500, width: 14, height: 14 })
  choice.addOptionToPage('Jane-on-page-two', p2, { x: 72, y: 450, width: 14, height: 14 })
  choice.select('Jane-on-page-two')

  const ctx = doc.context
  const link = (page: typeof p1, to: PDFRef | null, uri?: string): void => {
    const action = to ? { S: 'GoTo', D: [to, 'Fit'] } : { S: 'URI', URI: PDFHexString.fromText(uri ?? '') }
    const ref = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [72, 740, 200, 760], Border: [0, 0, 0], A: action, P: page.ref }))
    page.node.addAnnot(ref)
  }
  link(p1, p2.ref)
  link(p1, null, 'https://example.com/')
  link(p3, p2.ref)
  const note = ctx.register(
    ctx.obj({ Type: 'Annot', Subtype: 'Highlight', Rect: [72, 695, 200, 712], QuadPoints: [72, 712, 200, 712, 72, 695, 200, 695], Contents: PDFHexString.fromText('Comment about Jane Q. Public'), P: p2.ref })
  )
  p2.node.addAnnot(note)

  doc.setTitle('Report on Jane Q. Public')
  doc.setAuthor('Agent Smith')
  doc.setSubject('Subject-secret')
  doc.setKeywords(['Keyword-secret'])
  doc.setCreator('Creator-secret')
  doc.setProducer('Producer-secret')
  const xmp = ctx.register(ctx.stream(XMP('XMP-secret'), { Type: 'Metadata', Subtype: 'XML' }))
  doc.catalog.set(PDFName.of('Metadata'), xmp)
  return doc.save()
}

/** A renderer like the real one: it reports the page shape and paints the marks black. */
function renderer(source: { w: number; h: number }[], calls: { index: number; marks: Rect[] }[] = []): RenderPage {
  return async (index, marks) => {
    calls.push({ index, marks })
    return renderWithMarks(source[index].w, source[index].h, 2, marks)
  }
}

const letter = [{ w: 612, h: 792 }, { w: 612, h: 792 }, { w: 612, h: 792 }]
const OPTS: RedactOptions = { removeInfo: true }

describe('applyRedactions', () => {
  it('removes the marked text from the file and leaves the other pages with their text', async () => {
    const input = await trap()
    const items = await extractItems(input)
    const marks = [
      { page: 2, rect: findQuote(items, 'Jane Q. Public')[0].rects[0], reason: 'name' },
      { page: 2, rect: findQuote(items, 'TANGO-4471', 2)[0].rects[0] }
    ]
    const calls: { index: number; marks: Rect[] }[] = []
    const out = await applyRedactions(input, marks, renderer(letter, calls), OPTS)

    // Only the marked page was rendered, once, with both marks.
    expect(calls).toEqual([{ index: 1, marks: marks.map((m) => m.rect) }])
    // Page count and sizes are the same.
    expect((await shape(out)).widths).toEqual([612, 612, 612])
    expect((await shape(out)).heights).toEqual([792, 792, 792])
    // Text extraction finds none of the page 2 text, and the unmarked pages still have theirs.
    expect(await pageTexts(out)).toEqual(['Public introduction', '', 'Third page. Nothing secret here.'])
    // The page is a picture of the page.
    expect(await findImages(out, { pages: 2 })).toEqual([{ page: 2, x: 0, y: 0, w: 612, h: 792 }])
    // Nothing of page 2 is anywhere in the file: not its text, its field value, its comment or its options.
    for (const gone of ['Jane Q. Public', 'Jane', 'TANGO', 'Secret code', 'Keep this line too', 'Comment about', 'Jane-on-page-two']) {
      expect(await fileHolds(out, gone), `"${gone}" is still in the file`).toBe(false)
    }
    // What is on the unmarked pages is still there.
    for (const kept of ['Public introduction', 'Third page. Nothing secret here.', 'https://example.com/']) {
      expect(await fileHolds(out, kept), `"${kept}" is missing`).toBe(true)
    }
  })

  it('drops the annotations of a redacted page and keeps those of the others', async () => {
    const out = await applyRedactions(await trap(), [{ page: 2, rect: { x: 72, y: 690, w: 200, h: 20 } }], renderer(letter), OPTS)
    const info = await pdfInfo(out, { skipText: true })
    expect(info.annotationTypes).toEqual({ Link: 3, Widget: 1 })
    expect(info.fields).toEqual([])
  })

  it('points links on kept pages at the new page, and keeps no stray copy of a page', async () => {
    const out = await applyRedactions(await trap(), [{ page: 2, rect: { x: 72, y: 690, w: 200, h: 20 } }], renderer(letter), OPTS)
    const doc = await PDFDocument.load(out)
    const pages = doc.getPages()
    let pageObjects = 0
    for (const [, obj] of doc.context.enumerateIndirectObjects()) if (obj instanceof PDFPageLeaf) pageObjects++
    expect(pageObjects).toBe(3)
    const dests: PDFRef[] = []
    for (const page of [pages[0], pages[2]]) {
      for (const a of page.node.Annots()?.asArray() ?? []) {
        const annot = doc.context.lookup(a, PDFDict)
        const action = annot.lookupMaybe(PDFName.of('A'), PDFDict)
        const goto = action?.lookupMaybe(PDFName.of('D'), PDFArray)
        if (goto) dests.push(goto.get(0) as PDFRef)
      }
    }
    expect(dests).toHaveLength(2)
    expect(dests.every((d) => d === pages[1].ref)).toBe(true)
  })

  it('clears the document information and the XMP when asked, and keeps them when not', async () => {
    const mark = [{ page: 2, rect: { x: 72, y: 690, w: 200, h: 20 } }]
    const cleared = await applyRedactions(await trap(), mark, renderer(letter), { removeInfo: true })
    const info = await pdfInfo(cleared, { skipText: true })
    expect([info.title, info.author, info.subject, info.keywords, info.creator, info.producer]).toEqual([undefined, undefined, undefined, undefined, undefined, undefined])
    for (const gone of ['Report on', 'Agent Smith', 'Subject-secret', 'Keyword-secret', 'Creator-secret', 'Producer-secret', 'XMP-secret']) {
      expect(await fileHolds(cleared, gone), `"${gone}" is still in the file`).toBe(false)
    }
    const kept = await applyRedactions(await trap(), mark, renderer(letter), { removeInfo: false })
    const keptInfo = await pdfInfo(kept, { skipText: true })
    expect([keptInfo.title, keptInfo.author, keptInfo.subject, keptInfo.keywords, keptInfo.creator, keptInfo.producer]).toEqual([
      'Report on Jane Q. Public', 'Agent Smith', 'Subject-secret', 'Keyword-secret', 'Creator-secret', 'Producer-secret'
    ])
    expect(await fileHolds(kept, 'XMP-secret')).toBe(true)
  })

  it('makes a page the size a reader shows, for a turned page and a cropped one', async () => {
    const doc = await PDFDocument.create()
    const font = await doc.embedFont(StandardFonts.Helvetica)
    const turned = doc.addPage([400, 600])
    turned.drawText('turned secret', { x: 50, y: 300, size: 12, font })
    turned.setRotation({ type: 'degrees' as never, angle: 90 } as never)
    const cropped = doc.addPage([500, 500])
    cropped.drawText('cropped secret', { x: 50, y: 300, size: 12, font })
    cropped.setCropBox(50, 100, 300, 250)
    const input = await doc.save()
    const sizes = [{ w: 600, h: 400 }, { w: 300, h: 250 }]
    const calls: { index: number; marks: Rect[] }[] = []
    const out = await applyRedactions(input, [{ page: 1, rect: { x: 0, y: 0, w: 10, h: 10 } }, { page: 2, rect: { x: 60, y: 110, w: 10, h: 10 } }], renderer(sizes, calls), OPTS)
    const s = await shape(out)
    expect([s.widths, s.heights, s.rotations]).toEqual([[600, 300], [400, 250], [0, 0]])
    expect(calls.map((c) => c.index)).toEqual([0, 1])
    expect(await fileHolds(out, 'secret')).toBe(false)
  })

  it('does nothing to a file with no marks except rebuild it', async () => {
    const input = await trap()
    const calls: unknown[] = []
    const out = await applyRedactions(input, [], renderer(letter, calls as never), { removeInfo: true })
    expect(calls).toEqual([])
    expect(await pageTexts(out)).toEqual(await pageTexts(input))
  })

  it('never changes its input', async () => {
    const input = await trap()
    const copy = input.slice()
    await applyRedactions(input, [{ page: 1, rect: { x: 0, y: 0, w: 5, h: 5 } }], renderer(letter), OPTS)
    expect(input).toEqual(copy)
  })

  it('redacts every page when every page is marked', async () => {
    const out = await applyRedactions(await trap(), [1, 2, 3].map((page) => ({ page, rect: { x: 0, y: 0, w: 5, h: 5 } })), renderer(letter), OPTS)
    expect(await pageTexts(out)).toEqual(['', '', ''])
    expect(await fileHolds(out, 'Public introduction')).toBe(false)
  })
})

describe('applyRedactions refuses', () => {
  const mark = [{ page: 2, rect: { x: 0, y: 0, w: 5, h: 5 } }]
  it('a mark that is not on a page, or not a box', async () => {
    expect((await fails(applyRedactions(await trap(), [{ page: 4, rect: mark[0].rect }], renderer(letter), OPTS))).message).toBe("Page 4 doesn't exist; the PDF has 3 pages.")
    expect((await fails(applyRedactions(await trap(), [{ page: 1, rect: { x: 0, y: 0, w: 0, h: 5 } }], renderer(letter), OPTS))).message).toBe('A redaction box must have a width and a height above zero.')
    expect((await fails(applyRedactions(await trap(), [{ page: 1, rect: { x: NaN, y: 0, w: 5, h: 5 } }], renderer(letter), OPTS))).code).toBe('input')
  })

  it('a picture that is not the page it should be', async () => {
    const input = await trap()
    const other = (png_: Uint8Array, widthPx: number, heightPx: number): RenderPage => async () => ({ png: png_, widthPx, heightPx })
    expect((await fails(applyRedactions(input, mark, other(new Uint8Array([1, 2, 3]), 10, 10), OPTS))).message).toBe('Page 2 was not redacted: the page picture is not a PNG; render it again.')
    expect((await fails(applyRedactions(input, mark, other(png(10, 10), 20, 20), OPTS))).message).toBe("Page 2 was not redacted: the picture isn't the size it says it is; render it again.")
    const e = await fails(applyRedactions(input, mark, other(png(100, 100), 100, 100), OPTS))
    expect([e.code, e.message]).toEqual(['redact', "Page 2 was not redacted: the picture isn't the shape of the page; render it again."])
  })

  it('and writes nothing when the renderer fails', async () => {
    const boom: RenderPage = async () => {
      throw new Error('canvas lost')
    }
    await expect(applyRedactions(await trap(), mark, boom, OPTS)).rejects.toThrow('canvas lost')
  })
})

describe('marking, then applying', () => {
  it('applies the marks a person or an agent left in the file', async () => {
    const input = await trap()
    const marked = await markRedactions(input, [{ quote: 'Jane Q. Public', reason: 'name' }, { quote: 'TANGO-4471', page: 2, reason: 'code' }], { author: 'Agent' })
    const marks = await readRedactionMarks(marked)
    expect(marks.map((m) => m.page)).toEqual([2, 2])
    const calls: { index: number; marks: Rect[] }[] = []
    const out = await applyRedactions(marked, marks, renderer(letter, calls), OPTS)
    expect(calls[0].marks).toHaveLength(2)
    const texts = await extractText(out)
    expect(texts.map((t) => t.text)).toEqual(['Public introduction', '', 'Third page. Nothing secret here.'])
    expect(await fileHolds(out, 'TANGO')).toBe(false)
    expect(await readRedactionMarks(out)).toEqual([])
  })
})
