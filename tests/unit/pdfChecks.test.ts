import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PDFDocument, PDFName, PDFString, StandardFonts, rgb } from 'pdf-lib'
import { finishPdf } from '@shared/pdf/finish'
import { type PdfContent, type PdfIssue, type PdfRect, type PdfTextItem, pdfLines, preflightPdf, unpublishedTexts } from '@shared/preflight/pdf'
import { extractPdfContent } from '@shared/preflight/pdfExtract'
import { GUIDE_STYLE, PAPER_STYLE } from '@shared/styles/manifest'
import { parseTg } from '@shared/tg/parse'
import { GUIDE_DIR, guideText } from './helpers'

const REFERENCE = join(GUIDE_DIR, 'ClipWorks User Guide.pdf')
const STANDARD_FONTS = join(__dirname, '../../node_modules/pdfjs-dist/standard_fonts')
const refBytes = (): Uint8Array => new Uint8Array(readFileSync(REFERENCE))
const extract = (bytes: Uint8Array): Promise<PdfContent> => extractPdfContent(bytes, { standardFontDataUrl: STANDARD_FONTS })
const codes = (issues: PdfIssue[]): string[] => issues.map((i) => i.code)
const where = (issues: PdfIssue[], code: string): number[] => issues.filter((i) => i.code === code).map((i) => i.at.page)

// ---------------------------------------------------------------- the reference PDF

describe('extracting the reference PDF', () => {
  it('reads every page, with positions in points from the top left', async () => {
    const c = await extract(refBytes())
    expect(c.pages).toHaveLength(46)
    expect(c.pages[0]).toEqual({ width: 612, height: 792 })
    const content = c.items.find((i) => i.str === 'CONTENT')!
    expect(content).toMatchObject({ page: 1, x: 81.36, size: 10.5 })
    expect(content.top).toBeCloseTo(275, 0)
    const pageNo = c.items.find((i) => i.page === 9 && i.str === '9' && i.top > 750)!
    expect(pageNo.x).toBeCloseTo(549.54, 1)
  })

  it('reads the lines the way check_guide.py does', async () => {
    const c = await extract(refBytes())
    const lines = pdfLines(c.items.filter((i) => i.page === 2))
    expect(lines[0]).toMatchObject({ text: 'PREFACE', size: 22 })
    expect(lines[1]).toMatchObject({ text: expect.stringMatching(/^P-1\. Purpose\. This guide shows/), x: 69.36, size: 10.5 })
    expect(lines[1].top).toBeCloseTo(122.2, 0)
    expect(lines[2].top - lines[1].top).toBeCloseTo(14.2, 1)
    expect(lines[lines.length - 1]).toMatchObject({ text: 'BIFROST STUDIO USER GUIDE 2', size: 7.5 })
    expect(lines[lines.length - 1].top).toBeGreaterThan(750)
    const cover = pdfLines(c.items.filter((i) => i.page === 1)).map((l) => l.text)
    expect(cover.slice(cover.indexOf('CONTENT'), cover.indexOf('CONTENT') + 5)).toEqual(['CONTENT', 'Preface 2', 'Introduction 3', '01 Getting Started 4', '02 The Media Page 8'])
  })

  it('reads the filled rectangles, so the amber edge of a band is there to see', async () => {
    const c = await extract(refBytes())
    expect(c.rects!.length).toBeGreaterThan(300)
    const amber = (r: PdfRect): boolean => !!r.fill && Math.abs(r.fill[0] - 0.851) < 0.02 && Math.abs(r.fill[1] - 0.537) < 0.02 && Math.abs(r.fill[2] - 0.169) < 0.02
    const edges = c.rects!.filter((r) => r.page === 1 && amber(r))
    expect(edges.map((r) => [r.x, r.top, r.width, r.height].map((n) => Math.round(n * 100) / 100))).toEqual([[69.36, 270, 3, 19], [69.36, 627, 3, 19]])
  })

  it('can skip the rectangles', async () => {
    const c = await extractPdfContent(refBytes(), { standardFontDataUrl: STANDARD_FONTS, noRects: true })
    expect(c.rects).toBeUndefined()
    expect(c.items.length).toBeGreaterThan(3000)
  })

  it('leaves the bytes it was given alone', async () => {
    const bytes = refBytes()
    const before = Buffer.from(bytes)
    await extract(bytes)
    expect(Buffer.from(bytes).equals(before)).toBe(true)
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(46)
  })

  it('refuses bytes that are not a PDF', async () => {
    await expect(extractPdfContent(new Uint8Array([1, 2, 3, 4, 5]))).rejects.toThrow()
  })
})

describe('checking the reference PDF', () => {
  it('reads a contents row whose blank run pdf.js stretches across the page as one line with spaces', () => {
    const at = (str: string, x: number, width: number, top = 351.1, size = 9.5): PdfTextItem => ({ str, x, top, size, page: 1, width })
    const items = [at('01', 69.35, 11.4), at(' ', 80.75, 624.23), at('Getting Started', 99.35, 67.9, 351.29, 10.1), at('4', 548.92, 5.7)]
    expect(pdfLines(items).map((l) => l.text)).toEqual(['01 Getting Started 4'])
  })

  it('finds nothing wrong, and counts what check_guide.py counts', async () => {
    const r = preflightPdf(await extract(refBytes()), { style: GUIDE_STYLE })
    expect(r.issues).toEqual([])
    expect(r.errors).toBe(0)
    expect(r.warnings).toBe(0)
    expect(r.summary).toEqual({ pages: 46, chapters: 10, appendixes: 2, paragraphs: 209, references: 102, guide: true })
  })

  it('finds nothing wrong without a style, on either word list, or with the structure forced', async () => {
    const c = await extract(refBytes())
    expect(preflightPdf(c).issues).toEqual([])
    expect(preflightPdf(c).summary.guide).toBe(true)
    expect(preflightPdf(c, { style: GUIDE_STYLE, release: 'unit' }).issues).toEqual([])
    expect(preflightPdf(c, { structure: 'guide' }).issues).toEqual([])
    expect(preflightPdf(c, { structure: 'none' })).toMatchObject({ issues: [], summary: { guide: false } })
  })

  it('still passes after the finishing step', async () => {
    const out = await finishPdf(refBytes(), { title: 'Bifrost Studio User Guide', version: '0.4.0', date: '14 October 2026' })
    expect(preflightPdf(await extract(out), { style: GUIDE_STYLE }).issues).toEqual([])
  })

  it('is quick', async () => {
    const t0 = Date.now()
    preflightPdf(await extract(refBytes()), { style: GUIDE_STYLE })
    expect(Date.now() - t0).toBeLessThan(8000)
  })
})

// ---------------------------------------------------------------- altered PDFs made with pdf-lib

describe('altered copies of the reference PDF', () => {
  /** The reference with its pages in a new order (1-based page numbers of the original). */
  async function reorder(order: number[]): Promise<Uint8Array> {
    const src = await PDFDocument.load(refBytes())
    const out = await PDFDocument.create()
    for (const page of await out.copyPages(src, order.map((n) => n - 1))) out.addPage(page)
    return out.save()
  }

  /** The reference with text drawn onto a page (x, y from the bottom left, as pdf-lib does). */
  async function draw(page: number, draws: { text: string; x: number; y: number; size?: number }[], rects: { x: number; y: number; width: number; height: number; color: [number, number, number] }[] = []): Promise<Uint8Array> {
    const doc = await PDFDocument.load(refBytes())
    const font = await doc.embedFont(StandardFonts.Helvetica)
    const p = doc.getPage(page - 1)
    for (const d of draws) p.drawText(d.text, { x: d.x, y: d.y, size: d.size ?? 10, font })
    for (const r of rects) p.drawRectangle({ x: r.x, y: r.y, width: r.width, height: r.height, color: rgb(...r.color) })
    return doc.save()
  }

  it('a wrong footer page number: two pages swapped', async () => {
    const r = preflightPdf(await extract(await reorder(Array.from({ length: 46 }, (_, k) => (k === 4 ? 7 : k === 6 ? 5 : k + 1)))), { style: GUIDE_STYLE })
    expect(where(r.issues, 'page-number')).toEqual([5, 7])
    // The oracle reports the same three: two footers, and the paragraph series that now runs out of order.
    expect(codes(r.issues)).toEqual(['page-number', 'page-number', 'label-sequence'])
    const first = r.issues.find((i) => i.code === 'page-number')!
    expect(first).toMatchObject({ severity: 'error', at: { id: 'page-5', page: 5 } })
    expect(first.message).toContain('Page 5: the page number in the footer is wrong or missing')
    expect(first.message).toContain('BIFROST STUDIO USER GUIDE 7')
    expect(r.errors).toBe(r.issues.length)
  })

  it('a missing page: every footer after it is one too high', async () => {
    const r = preflightPdf(await extract(await reorder(Array.from({ length: 45 }, (_, k) => (k < 2 ? k + 1 : k + 2)))), { style: GUIDE_STYLE })
    expect(where(r.issues, 'page-number')).toEqual(Array.from({ length: 43 }, (_, k) => k + 3))
    // The contents still point at the old pages.
    expect(where(r.issues, 'contents-page').length).toBeGreaterThan(5)
    expect(r.summary.pages).toBe(45)
  })

  it('prohibited wording: official-looking wording, a product, and a leftover marker', async () => {
    const bytes = await draw(5, [
      { text: 'Distribution: all members. TODO later. The verb resolve is fine, Resolve is not.', x: 69.36, y: 750 },
      { text: 'Not an issue: davinci, a distribution list... but DaVinci is.', x: 69.36, y: 735 }
    ])
    const r = preflightPdf(await extract(bytes), { style: GUIDE_STYLE })
    expect(codes(r.issues)).toEqual(Array(4).fill('prohibited-word'))
    expect(r.issues.map((i) => [i.at.page, i.at.label])).toEqual([
      [5, 'TODO'],
      [5, 'Distribution:'],
      [5, 'DaVinci'],
      [5, 'Resolve']
    ])
    expect(r.issues[1].message).toMatch(/^Page 5: "Distribution:" is on the public word list \(makes a public document look like an official one\); reword it\.$/)
  })

  it('prohibited wording: the unit\'s own list lets official wording through but not leftovers', async () => {
    const bytes = await draw(5, [{ text: 'Distribution: unit only. TODO. TBD. [Unclassified]', x: 69.36, y: 750 }])
    const r = preflightPdf(await extract(bytes), { style: GUIDE_STYLE, release: 'unit' })
    expect(r.issues.map((i) => i.at.label).sort()).toEqual(['TBD', 'TODO', '[Unclassified]'])
  })

  it('prohibited wording: no word list, no finding', async () => {
    const bytes = await draw(5, [{ text: 'Distribution: all members. TODO.', x: 69.36, y: 750 }])
    expect(preflightPdf(await extract(bytes)).issues).toEqual([])
  })

  it('a title band at the bottom of a page, and an opening header there', async () => {
    const c = await extract(refBytes())
    const bodyEnd = (page: number): number => {
      const body = pdfLines(c.items.filter((i) => i.page === page)).filter((l) => l.top > 85 && l.top < 750)
      return body[body.length - 1].top
    }
    // A page that ends early and is not the last one.
    const page = Array.from({ length: 45 }, (_, k) => k + 2).find((n) => bodyEnd(n) < 500)!
    expect(page).toBeGreaterThan(1)
    const band = await draw(
      page,
      [{ text: 'SECTION IX - STRANDED', x: 81.36, y: 792 - 600, size: 13 }],
      [{ x: 69.36, y: 792 - 600 - 14, width: 3, height: 19, color: [0.851, 0.537, 0.169] }]
    )
    const r = preflightPdf(await extract(band), { style: GUIDE_STYLE })
    expect(codes(r.issues)).toEqual(['band-at-bottom'])
    expect(r.issues[0]).toMatchObject({ at: { page, label: 'SECTION IX - STRANDED' } })
    expect(r.issues[0].message).toContain('a title band ("SECTION IX - STRANDED") is the last thing on the page')

    const header = await draw(page, [{ text: 'STRANDED HEADER', x: 150, y: 792 - 600, size: 34 }])
    const h = preflightPdf(await extract(header), { style: GUIDE_STYLE })
    // A big line is an opening header to the oracle too, so the contents no longer match the parts that open.
    expect(where(h.issues, 'header-at-bottom')).toEqual([page])
    expect(codes(h.issues)).toContain('contents-count')
  })

  it('an amber mark that is not a band edge is not a band', async () => {
    const c = await extract(refBytes())
    const page = Array.from({ length: 45 }, (_, k) => k + 2).find((n) => {
      const body = pdfLines(c.items.filter((i) => i.page === n)).filter((l) => l.top > 85 && l.top < 750)
      return body[body.length - 1].top < 500
    })!
    const wide = await draw(page, [{ text: 'SECTION IX - STRANDED', x: 81.36, y: 192, size: 13 }], [
      { x: 69.36, y: 178, width: 60, height: 19, color: [0.851, 0.537, 0.169] }, // too wide
      { x: 69.36, y: 178, width: 3, height: 10, color: [0.851, 0.537, 0.169] }, // too short
      { x: 69.36, y: 178, width: 3, height: 19, color: [0.2, 0.2, 0.2] } // not amber
    ])
    expect(preflightPdf(await extract(wide), { style: GUIDE_STYLE }).issues).toEqual([])
  })
})

describe('editorial comments in the PDF', () => {
  it('finds none in the Studio guide, which has no comment or raw block, and none for comments an editor might write', async () => {
    expect(unpublishedTexts(parseTg(guideText()))).toEqual([])
    const c = await extract(refBytes())
    const notes = ['Check this against the program before release', 'TODO: new screenshot for the Color page', 'Dana to review the shortcuts table', '```\nnpm run build\n```']
    expect(preflightPdf(c, { style: GUIDE_STYLE, unpublished: notes }).issues).toEqual([])
  })

  it('gives comment-leaked for a comment whose text is in the PDF, on its page', async () => {
    const doc = await PDFDocument.load(refBytes())
    const font = await doc.embedFont(StandardFonts.Helvetica)
    doc.getPage(8).drawText('Ask Dana whether the Q3 numbers are final', { x: 69.36, y: 750, size: 10, font })
    const c = await extract(await doc.save())
    const r = preflightPdf(c, { style: GUIDE_STYLE, unpublished: ['Ask Dana whether the Q3 numbers are final', 'Ask Sam about something else'] })
    expect(r.issues.map((i) => [i.code, i.severity, i.at.page, i.at.label])).toEqual([['comment-leaked', 'error', 9, 'Ask Dana whether the Q3 numbers are final']])
    expect(r.issues[0].message).toBe('Page 9: the text of an editorial comment or raw block ("Ask Dana whether the Q3 numbers are final") is in the PDF. These are never published; take the text out of the layout and export again.')
    expect(r.errors).toBe(1)
  })

  it('finds a comment of the document, through unpublishedTexts', () => {
    const doc = parseTg('# Chapter 1 - T\n<!-- header: H -->\n\n<!-- Check the figure against the lab report -->\n\n1-1. Text.\n\n```\ncode that is never published\n```\n\n<!-- ok -->\n')
    const texts = unpublishedTexts(doc)
    expect(texts).toEqual(['Check the figure against the lab report', '```\ncode that is never published\n```', 'ok'])
    const leaked = mini({ extra: [txt(3, 'Check the figure', L, 300), txt(3, 'against the lab   report', L, 314.2), txt(3, 'and code that is never published', L, 340)] })
    const r = check(leaked, { unpublished: texts })
    // The whole comment is there, across two lines. Of the raw block, one line is.
    expect(r.issues.map((i) => i.at.label)).toEqual(['Check the figure against the lab report', 'code that is never published'])
    expect(where(r.issues, 'comment-leaked')).toEqual([3, 3])
  })

  it('does not take a short comment as a leak, nor report the same text twice', () => {
    const c = mini({ extra: [txt(3, 'It is ok to go on, ok?', L, 300)] })
    expect(check(c, { unpublished: ['ok', 'go', '  ', ''] }).issues).toEqual([])
    const twice = mini({ extra: [txt(3, 'Draft remark here', L, 300), txt(4, 'Draft remark here', L, 300)] })
    expect(where(check(twice, { unpublished: ['Draft remark here', 'Draft   remark here'] }).issues, 'comment-leaked')).toEqual([3])
  })

  it('shortens a long text in the message', () => {
    const long = 'A long editorial remark that goes on and on about nothing in particular at all, for sure'
    const r = check(mini({ extra: [txt(3, long, L, 300)] }), { unpublished: [long] })
    expect(r.issues[0].at.label).toBe(`${long.slice(0, 57)}...`)
    expect(r.issues[0].message).toContain(`("${long.slice(0, 57)}...")`)
  })

  it('runs on a PDF with no guide structure, and without a style', async () => {
    const doc = await PDFDocument.create()
    const font = await doc.embedFont(StandardFonts.Helvetica)
    doc.addPage().drawText('Remove this before sending', { x: 72, y: 700, size: 12, font })
    const r = preflightPdf(await extract(await doc.save()), { unpublished: ['Remove this before sending'] })
    expect(codes(r.issues)).toEqual(['comment-leaked'])
  })

  it('is not asked for unless texts are passed in', async () => {
    const c = mini({ extra: [txt(3, 'Draft remark here', L, 300)] })
    expect(check(c).issues).toEqual([])
    expect(check(c, { unpublished: [] }).issues).toEqual([])
  })
})

describe('tagging, language and title', () => {
  /** A PDF with the parts of tagging a test asks for. */
  async function tagged(o: { tags?: boolean; lang?: string; title?: string; display?: boolean; xmpTitle?: string } = {}): Promise<Uint8Array> {
    const doc = await PDFDocument.create({ updateMetadata: false })
    doc.addPage().drawText('Hello', { x: 72, y: 700, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) })
    if (o.title !== undefined) doc.setTitle(o.title, { showInWindowTitleBar: !!o.display })
    if (o.lang) doc.catalog.set(PDFName.of('Lang'), PDFString.of(o.lang))
    if (o.tags) {
      doc.catalog.set(PDFName.of('MarkInfo'), doc.context.obj({ Marked: true }))
      doc.catalog.set(PDFName.of('StructTreeRoot'), doc.context.obj({ Type: 'StructTreeRoot' }))
    }
    if (o.xmpTitle) {
      const xmp = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">${o.xmpTitle}</rdf:li></rdf:Alt></dc:title></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`
      doc.catalog.set(PDFName.of('Metadata'), doc.context.register(doc.context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' })))
    }
    return doc.save()
  }
  const warn = async (bytes: Uint8Array, tagged = true): Promise<string[]> => codes(preflightPdf(await extract(bytes), { tagged }).issues)

  it('reads what the PDF says about itself', async () => {
    expect((await extract(await tagged())).info).toEqual({ tagged: false, language: null, title: null, displayDocTitle: null })
    expect((await extract(await tagged({ tags: true, lang: 'en-US', title: 'My title', display: true }))).info).toEqual({ tagged: true, language: 'en-US', title: 'My title', displayDocTitle: true })
    expect((await extract(await tagged({ xmpTitle: 'Only in XMP' }))).info?.title).toBe('Only in XMP')
    expect((await extract(await tagged({ title: 'T', display: false }))).info?.displayDocTitle).toBeNull()
  })

  it('warns of all three for a plain PDF when tagging was on', async () => {
    const r = preflightPdf(await extract(await tagged()), { tagged: true })
    expect(codes(r.issues)).toEqual(['pdf-untagged', 'pdf-no-language', 'pdf-no-title'])
    expect(r.issues.map((i) => i.severity)).toEqual(['warning', 'warning', 'warning'])
    expect(r).toMatchObject({ errors: 0, warnings: 3 })
    expect(r.issues[0].at).toEqual({ id: 'page-1', page: 1 })
    expect(r.issues[1].message).toContain('does not say what language it is in')
  })

  it('gives pdf-no-language for a tagged PDF with a title and no language', async () => {
    const r = preflightPdf(await extract(await tagged({ tags: true, title: 'A title', display: true })), { tagged: true })
    expect(codes(r.issues)).toEqual(['pdf-no-language'])
  })

  it('passes a PDF that is tagged and has a language and a title', async () => {
    expect(await warn(await tagged({ tags: true, lang: 'en-US', title: 'A title', display: true }))).toEqual([])
  })

  it('takes a title from the XMP packet when the info dictionary has none', async () => {
    expect(await warn(await tagged({ tags: true, lang: 'en', xmpTitle: 'From XMP' }))).toEqual([])
  })

  it('warns when the title is there but not shown', async () => {
    const issues = preflightPdf(await extract(await tagged({ tags: true, lang: 'en', title: 'T', display: false })), { tagged: true }).issues
    // pdf.js lists DisplayDocTitle only when the file sets it, so false and unstated look alike here: no warning.
    expect(issues).toEqual([])
    expect(codes(preflightPdf({ pages: [], items: [], info: { tagged: true, language: 'en', title: 'T', displayDocTitle: false } }, { tagged: true }).issues)).toEqual(['pdf-no-title'])
    expect(codes(preflightPdf({ pages: [], items: [], info: { tagged: true, language: 'en', title: '   ', displayDocTitle: true } }, { tagged: true }).issues)).toEqual(['pdf-no-title'])
  })

  it('says nothing when tagging was not asked for', async () => {
    expect(await warn(await tagged(), false)).toEqual([])
    expect(preflightPdf(await extract(await tagged())).issues).toEqual([])
  })

  it('says nothing when the PDF could not be asked', () => {
    expect(preflightPdf({ pages: [], items: [] }, { tagged: true }).issues).toEqual([])
  })

  it('finds the reference PDF untagged and without a language, and with a title', async () => {
    const r = preflightPdf(await extract(refBytes()), { style: GUIDE_STYLE, tagged: true })
    expect(codes(r.issues)).toEqual(['pdf-untagged', 'pdf-no-language'])
    expect(r.errors).toBe(0)
  })

  it('gets a title and the window title bar from the finishing step', async () => {
    const out = await finishPdf(refBytes(), { title: 'Bifrost Studio User Guide', version: '0.4.0', date: '14 October 2026' })
    const c = await extract(out)
    expect(c.info).toMatchObject({ title: 'Bifrost Studio User Guide', displayDocTitle: true })
  })

  it('comes after the other findings, and counts with them', async () => {
    const r = preflightPdf({ ...mini({ footer: (n) => (n === 3 ? '4' : String(n)) }), info: { tagged: false, language: null, title: null, displayDocTitle: null } }, { style: GUIDE_STYLE, tagged: true })
    expect(codes(r.issues)).toEqual(['page-number', 'pdf-untagged', 'pdf-no-language', 'pdf-no-title'])
    expect(r).toMatchObject({ errors: 1, warnings: 3 })
  })
})

// ---------------------------------------------------------------- a small guide, built by hand

const L = 69.36
type Page = number
const txt = (page: Page, str: string, x: number, top: number, size = 10.5): PdfTextItem => ({ str, x, top, size, page, width: str.length * size * 0.5 })

/** Contents rows: [number, title, page]. */
function mini(
  opts: { contents?: [string, string, number][]; footer?: (n: number) => string | null; pageCount?: number; extra?: PdfTextItem[]; rects?: PdfRect[] } = {}
): PdfContent {
  const contents = opts.contents ?? [['', 'Preface', 2], ['01', 'First', 3], ['02', 'Second', 4], ['A', 'Keys', 5]]
  const items: PdfTextItem[] = [txt(1, 'SAMPLE', 190, 163, 32), txt(1, 'CONTENT', 81.36, 275, 10.5)]
  contents.forEach(([num, title, page], k) => {
    const top = 297 + k * 23
    if (num) items.push(txt(1, num, 69.36, top + 0.3, 9.5))
    items.push(txt(1, title, 99.36, top, 10.1), txt(1, String(page), 548.94, top + 0.3, 9.5))
  })
  items.push(txt(1, 'STATUS', 81.36, 632), txt(1, 'A user guide.', L, 652, 8.7))
  // 2 Preface: P-1 and P-2, which refers to paragraph 1-1 and Chapter 1.
  items.push(txt(2, 'PREFACE', 268.9, 76.6, 22), txt(2, 'P-1. Purpose.', L, 122.2), txt(2, 'P-2. See paragraph 1-1 and Chapter 1, and Appendix A.', L, 158.6))
  // 3 Chapter 1: header, band, 1-1, 1-2, figure caption.
  items.push(txt(3, 'FIRST HEADER', 150, 95, 34), txt(3, 'FIRST', 100, 120, 17), txt(3, 'SECTION I - ONE', 81, 160, 13))
  items.push(txt(3, '1-1. One.', L, 190), txt(3, '1-2. Two, see Figure 1-1.', L, 226), txt(3, 'Figure 1-1. A picture.', 230, 262, 9))
  // 4 Chapter 2.
  items.push(txt(4, 'SECOND HEADER', 150, 95, 34), txt(4, '2-1. First of two. See Chapters 1 and 2.', L, 190))
  // 5 Appendix A.
  items.push(txt(5, 'KEYS HEADER', 150, 95, 34), txt(5, 'A-1. Keys. See Figure 1-1.', L, 190))
  const count = opts.pageCount ?? 5
  const footer = opts.footer ?? ((n: number) => String(n))
  for (let n = 2; n <= count; n++) {
    const f = footer(n)
    if (f === null) continue
    items.push(txt(n, 'BIFROST STUDIO', L, 758.7, 7.5), txt(n, 'USER GUIDE', 135, 758.7, 7.5), txt(n, f, 549.5, 758.7, 8.5))
  }
  return { pages: Array.from({ length: count }, () => ({ width: 612, height: 792 })), items: [...items, ...(opts.extra ?? [])], rects: opts.rects ?? [] }
}

const check = (c: PdfContent, o = {}): ReturnType<typeof preflightPdf> => preflightPdf(c, { style: GUIDE_STYLE, ...o })

describe('the checks, one at a time', () => {
  it('pass a guide with nothing wrong, and count it', () => {
    const r = check(mini())
    expect(r.issues).toEqual([])
    expect(r.summary).toEqual({ pages: 5, chapters: 2, appendixes: 1, paragraphs: 6, references: 7, guide: true })
  })

  describe('footer page numbers', () => {
    it('a wrong number is reported on its page', () => {
      const r = check(mini({ footer: (n) => (n === 3 ? '4' : String(n)) }))
      expect(codes(r.issues)).toEqual(['page-number'])
      expect(r.issues[0].at).toEqual({ id: 'page-3', page: 3 })
    })

    it('a missing footer is reported, and the cover needs none', () => {
      const r = check(mini({ footer: (n) => (n === 4 ? null : String(n)) }))
      expect(where(r.issues, 'page-number')).toEqual([4])
      expect(r.issues[0].message).toContain('the footer reads nothing')
    })

    it('the number may follow the title or stand alone, but must end the footer', () => {
      expect(check(mini({ footer: (n) => String(n) })).issues).toEqual([])
      const alone = mini()
      alone.items = alone.items.filter((i) => !(i.top > 750 && i.str.length > 2))
      expect(check(alone).issues).toEqual([])
      expect(where(check(mini({ footer: (n) => (n === 2 ? '12' : String(n)) })).issues, 'page-number')).toEqual([2])
      expect(where(check(mini({ footer: (n) => (n === 2 ? '2 of 5' : String(n)) })).issues, 'page-number')).toEqual([2])
    })

    it('a number above the footer does not count', () => {
      const c = mini({ footer: (n) => (n === 2 ? null : String(n)) })
      c.items.push(txt(2, '2', 549.5, 700, 8.5))
      expect(where(check(c).issues, 'page-number')).toEqual([2])
    })

    it('measures the footer from the bottom, so A4 pages work too', () => {
      const c = mini()
      c.pages = c.pages.map(() => ({ width: 595, height: 842 }))
      c.items = c.items.map((i) => (i.top > 750 ? { ...i, top: i.top + 50 } : i))
      expect(check(c).issues).toEqual([])
    })
  })

  describe('contents against where each part opens', () => {
    it('a wrong page number', () => {
      const r = check(mini({ contents: [['', 'Preface', 2], ['01', 'First', 4], ['02', 'Second', 4], ['A', 'Keys', 5]] }))
      expect(codes(r.issues)).toEqual(['contents-page'])
      expect(r.issues[0].message).toBe('Contents: 01 "First" is listed on page 4, but "FIRST HEADER" opens on page 3. Export again so the contents are rebuilt.')
    })

    it('a part missing from the pages, or from the contents', () => {
      const a = check(mini({ contents: [['', 'Preface', 2], ['01', 'First', 3], ['02', 'Second', 4], ['03', 'Third', 4], ['A', 'Keys', 5]] }))
      expect(codes(a.issues)).toContain('contents-count')
      expect(a.issues.find((i) => i.code === 'contents-count')!.message).toBe('The cover lists 5 parts but 4 open in the document (Preface, FIRST HEADER, SECOND HEADER, KEYS HEADER). Check that each part\'s heading and header words are in place.')
      const b = mini({ contents: [['', 'Preface', 2], ['01', 'First', 3], ['A', 'Keys', 5]] })
      expect(codes(check(b).issues)).toContain('contents-count')
    })

    it('Preface and Introduction count as parts when their title is large enough', () => {
      const c = mini({ contents: [['', 'Preface', 2], ['', 'Introduction', 3], ['01', 'First', 3], ['02', 'Second', 4], ['A', 'Keys', 5]] })
      c.items.push(txt(3, 'INTRODUCTION', 242, 60, 22))
      expect(check(c).issues).toEqual([])
      c.items = c.items.map((i) => (i.str === 'INTRODUCTION' ? { ...i, size: 15 } : i))
      expect(codes(check(c).issues)).toContain('contents-count')
    })
  })

  describe('chapter and appendix order', () => {
    it('chapters must run 1 to n', () => {
      const r = check(mini({ contents: [['', 'Preface', 2], ['01', 'First', 3], ['03', 'Second', 4], ['A', 'Keys', 5]] }))
      expect(where(r.issues, 'chapter-order')).toEqual([1])
      expect(r.issues.find((i) => i.code === 'chapter-order')!.message).toBe('The contents list the chapters as 1, 3; they must run 1 to 2 in order.')
    })

    it('appendixes must run A, B, C', () => {
      const r = check(mini({ contents: [['', 'Preface', 2], ['01', 'First', 3], ['02', 'Second', 4], ['B', 'Keys', 5]] }))
      expect(where(r.issues, 'appendix-order')).toEqual([1])
      expect(r.issues.find((i) => i.code === 'appendix-order')!.message).toBe('The contents list the appendixes as B; they must run A, B, C... in order.')
    })
  })

  describe('paragraph series', () => {
    it('a gap in a series', () => {
      const c = mini()
      c.items = c.items.map((i) => (i.str.startsWith('1-2. ') ? { ...i, str: i.str.replace('1-2.', '1-3.') } : i))
      const r = check(c)
      expect(codes(r.issues)).toContain('label-sequence')
      const issue = r.issues.find((i) => i.code === 'label-sequence')!
      expect(issue.at).toEqual({ id: 'page-3', page: 3, label: '1-' })
      expect(issue.message).toContain('Paragraph series 1- is not consecutive: 1, 3.')
    })

    it('a series with no chapter or appendix', () => {
      const c = mini({ extra: [txt(4, '7-1. Orphan.', L, 300), txt(5, 'C-1. Orphan.', L, 300)] })
      const r = check(c)
      expect(r.issues.filter((i) => i.code === 'orphan-series').map((i) => i.message)).toEqual(['Paragraphs 7-x have no Chapter 7. Check that the contents list it.', 'Paragraphs C-x have no Appendix C. Check that the contents list it.'])
    })

    it('only a label at the left edge that starts a paragraph is a label', () => {
      // A label 14.2 below the line above is a wrapped line, not a new paragraph; one off the margin is not a label.
      const c = mini({ extra: [txt(3, '1-9. Wrapped.', L, 226 + 14.2 + 0.4 + 14.2), txt(3, '1-9. Indented.', 80, 400)] })
      c.items = c.items.filter((i) => i.str !== 'Figure 1-1. A picture.')
      c.items.push(txt(3, 'x', L, 226 + 14.2 + 0.4))
      expect(check(c).summary.paragraphs).toBe(6)
    })
  })

  describe('references', () => {
    it('to a paragraph, chapter, appendix or figure that is not there', () => {
      // "paragraphs 2-1 and 2-7": like the oracle, only the first label of a list is read, and 2-1 exists.
      const c = mini({ extra: [txt(4, 'See paragraph 1-9, Chapter 12, Appendix C and Figure 1-4.', L, 300), txt(4, 'And paragraphs 2-1 and 2-7.', L, 330)] })
      const r = check(c)
      expect(r.issues.map((i) => [i.code, i.at.page, i.at.label])).toEqual([
        ['broken-reference', 4, '1-9'],
        ['broken-reference', 4, '12'],
        ['broken-reference', 4, 'C'],
        ['broken-reference', 4, '1-4']
      ])
      expect(r.issues[0].message).toBe('Page 4: the reference to paragraph 1-9 points at nothing. Correct the reference or restore the paragraph.')
    })

    it('leaves alone a sentence that cites another publication', () => {
      const c = mini({ extra: [txt(4, 'FM 3-0 says to see paragraph 9-9 and Chapter 40. See Chapter 41.', L, 300)] })
      expect(where(check(c).issues, 'broken-reference')).toEqual([4])
      expect(check(c).issues.map((i) => i.at.label)).toEqual(['41'])
    })

    it('finds a reference to a paragraph that sits on a later page', () => {
      const c = mini({ extra: [txt(2, 'See paragraph A-1 and paragraph 2-1.', L, 300)] })
      expect(check(c).issues).toEqual([])
    })
  })

  describe('a band or header at the bottom of a page', () => {
    const edge = (page: number, top: number, over: Partial<PdfRect> = {}): PdfRect => ({ page, x: 69.36, top, width: 3, height: 19, fill: [0.851, 0.537, 0.169], ...over })

    it('a band edge near the last line of body text', () => {
      const c = mini({ rects: [edge(3, 150)] })
      const r = check(c)
      // The last body line of page 3 is the figure caption, 112 pt below the edge: the band is not last.
      expect(r.issues).toEqual([])
      c.rects = [edge(3, 245)] // within 25 pt above the caption
      expect(codes(check(c).issues)).toEqual(['band-at-bottom'])
    })

    it('not on the last page, which may end however it likes', () => {
      const c = mini({ rects: [edge(5, 175)] })
      expect(check(c).issues).toEqual([])
      const d = mini({ rects: [edge(4, 175)] })
      expect(codes(check(d).issues)).toEqual(['band-at-bottom'])
    })

    it('only an amber edge at most 4 wide and at least 18 tall', () => {
      for (const over of [{ width: 5 }, { height: 17 }, { fill: [0.2, 0.2, 0.2] as [number, number, number] }, { fill: null }]) {
        expect(check(mini({ rects: [edge(4, 175, over)] })).issues, JSON.stringify(over)).toEqual([])
      }
    })

    it('uses the style\'s amber', () => {
      const style = { ...GUIDE_STYLE, colors: { ...GUIDE_STYLE.colors, amber: '#336699' } }
      const r = (fill: PdfRect['fill']): string[] => codes(preflightPdf(mini({ rects: [edge(4, 175, { fill })] }), { style }).issues)
      expect(r([0.2, 0.4, 0.6])).toEqual(['band-at-bottom'])
      expect(r([0.851, 0.537, 0.169])).toEqual([])
    })

    it('an opening header as the last thing on a page', () => {
      const c = mini()
      c.items = c.items.filter((i) => !(i.page === 4 && i.str.startsWith('2-1.')))
      expect(codes(check(c).issues).filter((x) => x === 'header-at-bottom')).toEqual(['header-at-bottom'])
      expect(check(c).issues.find((i) => i.code === 'header-at-bottom')!.at).toEqual({ id: 'page-4', page: 4, label: 'SECOND HEADER' })
    })

    it('the footer and the running head do not count as body text', () => {
      const c = mini({ extra: [txt(4, 'RUNNING HEAD BIG', 150, 40, 34)] })
      c.items = c.items.filter((i) => i.str !== 'SECOND HEADER')
      expect(codes(check(c).issues)).not.toContain('header-at-bottom')
    })
  })

  describe('prohibited wording', () => {
    const say = (text: string, page = 3): PdfContent => mini({ extra: [txt(page, text, L, 330)] })

    it('is found on its page, once for each match', () => {
      const r = check(say('Distribution: one. Also distribution: two.'))
      expect(r.issues.map((i) => [i.code, i.at.page, i.at.label])).toEqual([
        ['prohibited-word', 3, 'Distribution:'],
        ['prohibited-word', 3, 'distribution:']
      ])
    })

    it('matches across a line break, as the oracle does when it joins the lines with a space', () => {
      const c = mini({ extra: [txt(3, 'This is not an official Department', L, 330), txt(3, 'of the Army publication.', L, 344.2)] })
      expect(check(c).issues.map((i) => i.at.label)).toEqual(['not an official Department of the Army publication'])
    })

    it('treats the product names with case: the verb "resolve" is fine', () => {
      expect(check(say('We resolve it. We resolve DaVinci.')).issues.map((i) => i.at.label)).toEqual(['DaVinci'])
      expect(check(say('Use Resolve now. Use RESOLVE too.')).issues.map((i) => i.at.label)).toEqual(['Resolve'])
    })

    it('needs a word list: with no style there is none', () => {
      expect(preflightPdf(say('Distribution: all, TODO, TBD')).issues).toEqual([])
    })

    it('skips a rule that is not a valid expression', () => {
      const style = { ...GUIDE_STYLE, words: { public: [{ pattern: '(' }, { pattern: 'lantern' }], unit: [] } }
      expect(preflightPdf(say('A Lantern.'), { style }).issues.map((i) => i.at.label)).toEqual(['Lantern'])
    })

    it('says which list a word is on and why', () => {
      const r = check(say('Distribution: all.'))
      expect(r.issues[0].message).toBe('Page 3: "Distribution:" is on the public word list (makes a public document look like an official one); reword it.')
    })
  })

  describe('a cover without contents', () => {
    const noContents = (): PdfContent => {
      const c = mini()
      c.items = c.items.filter((i) => i.page !== 1)
      return c
    }

    it('is an error for a style that has a cover, and for structure: guide', () => {
      const r = check(noContents())
      expect(codes(r.issues)).toContain('contents-missing')
      expect(r.issues.find((i) => i.code === 'contents-missing')!.message).toContain('The Guide style puts one on the cover')
      expect(codes(preflightPdf(noContents(), { structure: 'guide' }).issues)).toContain('contents-missing')
    })

    it('does not pile on orphan series and broken chapter references the missing contents would cause', () => {
      const codesOf = codes(check(noContents()).issues)
      expect(codesOf).not.toContain('orphan-series')
      expect(codesOf).not.toContain('chapter-order')
      expect(check(noContents()).issues.filter((i) => i.code === 'broken-reference')).toEqual([])
    })

    it('is not an error without a style, or for a style with no cover', () => {
      expect(preflightPdf(noContents()).issues).toEqual([])
      expect(preflightPdf(noContents(), { style: PAPER_STYLE }).issues).toEqual([])
      expect(preflightPdf(mini(), { structure: 'none', style: GUIDE_STYLE }).issues).toEqual([])
    })
  })
})

describe('reading the lines', () => {
  it('joins runs on one baseline, a point apart at most, and puts a space where they are far apart', () => {
    const lines = pdfLines([txt(1, 'Hello', 72, 100), { ...txt(1, 'world', 110, 100.6), width: 25 }, txt(1, 'next', 72, 120)])
    expect(lines.map((l) => l.text)).toEqual(['Hello world', 'next'])
    expect(lines[0]).toMatchObject({ x: 72, top: 100, size: 10.5 })
  })

  it('does not put a space between runs that touch', () => {
    expect(pdfLines([{ ...txt(1, 'foo', 72, 100), width: 15 }, txt(1, 'bar', 87.5, 100)])[0].text).toBe('foobar')
    expect(pdfLines([{ ...txt(1, 'foo', 72, 100), width: 15 }, txt(1, 'bar', 89, 100)])[0].text).toBe('foo bar')
  })

  it('keeps the space pdf.js reports between words, once', () => {
    const lines = pdfLines([{ ...txt(1, 'Preface', 99, 100), width: 35 }, { ...txt(1, ' ', 134, 100), width: 400 }, txt(1, '2', 534, 100)])
    expect(lines[0].text).toBe('Preface 2')
  })

  it('gives a line the x and size of its leftmost run, whatever order the runs come in', () => {
    const lines = pdfLines([txt(1, '2', 540, 100.3, 9.5), txt(1, 'Title', 99, 100, 10.1), txt(1, '01', 69, 100.4, 9.5)])
    expect(lines[0]).toMatchObject({ text: '01 Title 2', x: 69, size: 9.5, top: 100 })
  })

  it('starts a new line when the next run is more than a point lower than the first of the line', () => {
    const lines = pdfLines([txt(1, 'a', 72, 100), txt(1, 'b', 80, 100.9), txt(1, 'c', 90, 101.1)])
    expect(lines.map((l) => l.text)).toEqual(['a b', 'c'])
  })

  it('ignores empty runs and spaces with no line to sit on', () => {
    expect(pdfLines([txt(1, '', 72, 100), txt(1, ' ', 80, 300), txt(1, 'word', 72, 120)]).map((l) => l.text)).toEqual(['word'])
    expect(pdfLines([])).toEqual([])
  })

  it('rounds the size to a tenth, as check_guide.py does', () => {
    expect(pdfLines([txt(1, 'x', 72, 100, 33.96)])[0].size).toBe(34)
    expect(pdfLines([txt(1, 'x', 72, 100, 10.04)])[0].size).toBe(10)
  })
})

// ---------------------------------------------------------------- a PDF with no TG structure at all

describe('a plain PDF', () => {
  /** Three pages of ordinary text, as any word processor would write them. */
  async function plain(): Promise<Uint8Array> {
    const doc = await PDFDocument.create()
    const font = await doc.embedFont(StandardFonts.Helvetica)
    const bold = await doc.embedFont(StandardFonts.HelveticaBold)
    const p1 = doc.addPage([612, 792])
    p1.drawText('Annual report', { x: 72, y: 700, size: 30, font: bold })
    p1.drawText('Chapter 7 and paragraph 3-4 are described in Figure 9-1 and Appendix Z.', { x: 72, y: 660, size: 11, font })
    p1.drawText('See Chapters 1 and 2. 3-1. A numbered thing. 3-3. Another, out of order. TBD, TODO, Distribution:', { x: 72, y: 640, size: 11, font })
    p1.drawText('A big title at the bottom of the page', { x: 72, y: 90, size: 36, font: bold })
    p1.drawRectangle({ x: 69.36, y: 60, width: 3, height: 20, color: rgb(0.851, 0.537, 0.169) })
    const p2 = doc.addPage([612, 792])
    p2.drawText('Page two has no footer and no page number.', { x: 72, y: 700, size: 11, font })
    p2.drawText('CONTENT', { x: 72, y: 600, size: 10.5, font })
    const p3 = doc.addPage([612, 792])
    p3.drawText('3', { x: 300, y: 30, size: 9, font })
    doc.addPage([612, 792])
    return doc.save()
  }

  it('has no errors, on pages with or without a footer, headings, numbers and references', async () => {
    const c = await extract(await plain())
    expect(c.pages).toHaveLength(4)
    const r = preflightPdf(c)
    expect(r).toEqual({ errors: 0, warnings: 0, issues: [], summary: { pages: 4, chapters: 0, appendixes: 0, paragraphs: 0, references: 0, guide: false } })
  })

  it('has no errors from a style with no cover, except the words the style forbids', async () => {
    const r = preflightPdf(await extract(await plain()), { style: PAPER_STYLE })
    expect(codes(r.issues)).toEqual(['prohibited-word', 'prohibited-word', 'prohibited-word'])
    expect(r.issues.map((i) => i.at.label).sort()).toEqual(['Distribution:', 'TBD', 'TODO'])
  })

  it('says a guide is missing its cover only when it was told to expect one', async () => {
    const r = preflightPdf(await extract(await plain()), { style: GUIDE_STYLE })
    expect(codes(r.issues)).toContain('contents-missing')
    expect(codes(r.issues)).toContain('page-number')
  })

  it('has no errors on blank pages, no pages, or a scan with no text', async () => {
    const doc = await PDFDocument.create()
    doc.addPage()
    doc.addPage()
    expect(preflightPdf(await extract(await doc.save())).issues).toEqual([])
    expect(preflightPdf({ pages: [], items: [] })).toMatchObject({ errors: 0, summary: { pages: 0 } })
    expect(preflightPdf({ pages: [], items: [] }, { style: GUIDE_STYLE }).issues.map((i) => i.code)).toEqual(['contents-missing'])
  })

  it('has no errors on text the checks could mistake for a guide: a contents page of its own', async () => {
    const c: PdfContent = {
      pages: [{ width: 612, height: 792 }, { width: 612, height: 792 }],
      items: [txt(1, 'CONTENT', 72, 100), txt(1, 'Introduction 2', 72, 130), txt(1, 'Summary 2', 72, 160), txt(2, 'Introduction', 72, 90, 22), txt(2, '2', 549, 758.7, 8.5)]
    }
    // It lists two parts and one opens: that is a real mismatch in a guide, so it is reported.
    expect(codes(preflightPdf(c).issues)).toEqual(['contents-count'])
    // The same words with no CONTENT heading are nothing.
    expect(preflightPdf({ ...c, items: c.items.filter((i) => i.str !== 'CONTENT') }).issues).toEqual([])
  })
})
