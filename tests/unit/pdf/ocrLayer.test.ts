// The invisible text layer that text recognition adds: words land over their boxes, readers find them, the content
// has the fixed format other code relies on, and pages that weren't read stay as they were.

import { describe, expect, it } from 'vitest'
import { PDFArray, PDFDocument, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream, degrees } from 'pdf-lib'
import { pdfInfo } from '@shared/pdf/info'
import { addTextLayer, linesFromBlocks, ocrPdf, OcrStopped, type OcrLine, type OcrPage } from '@shared/pdf/ocr'
import { withPdfJs } from '@shared/pdf/pdfjs'
import { extractItems, extractText } from '@shared/pdf/text'
import { pdfFixture } from './helpers'

/** Picture pixels per point, as a 300 dpi page picture has. */
const SCALE = 300 / 72

/**
 * A line of words placed in display points (from the top-left of the page as shown): `x` is where the first word
 * starts, `top` the top of its capitals, `base` its baseline. Each word is 6 points wide per letter with a 4 point gap.
 */
function line(words: string[], x: number, top: number, base: number, scale = SCALE): OcrLine {
  let at = x
  const out = words.map((text) => {
    const w = { text, x0: at * scale, y0: top * scale, x1: (at + text.length * 6) * scale, y1: base * scale, conf: 90 }
    at += text.length * 6 + 4
    return w
  })
  return { words: out, baseline: { x0: x * scale, y0: base * scale, x1: at * scale, y1: base * scale } }
}

function ocrPage(page: number, widthPt: number, heightPt: number, lines: OcrLine[], scale = SCALE): OcrPage {
  return { page, widthPx: Math.round(widthPt * scale), heightPx: Math.round(heightPt * scale), lines, confidence: 90 }
}

/** The decoded bytes of each content stream of page `n` (from 1). */
async function contentStreams(bytes: Uint8Array, n: number): Promise<string[]> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false })
  const page = doc.getPage(n - 1)
  const contents = page.node.Contents()
  const list = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : []
  return list.map((ref) => {
    const s = (ref instanceof PDFRef ? doc.context.lookup(ref) : ref) as PDFStream
    return s instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(s).decode()).toString('latin1') : Buffer.from(s.getContents()).toString('latin1')
  })
}

describe('linesFromBlocks', () => {
  it('reads the lines of tesseract.js blocks in order, skipping empty words and lines', () => {
    const bbox = (x0: number, y0: number, x1: number, y1: number) => ({ x0, y0, x1, y1 })
    const blocks = [
      {
        paragraphs: [
          { lines: [{ words: [{ text: 'Hello', confidence: 91, bbox: bbox(10, 10, 60, 30) }, { text: ' ', confidence: 0, bbox: bbox(61, 10, 62, 30) }, { text: 'there', confidence: 88, bbox: bbox(70, 10, 120, 30) }], baseline: bbox(10, 30, 120, 31) }] },
          { lines: [{ words: [], baseline: bbox(0, 0, 1, 1) }] }
        ]
      },
      { paragraphs: [{ lines: [{ words: [{ text: 'Second', confidence: 80, bbox: bbox(10, 50, 70, 70) }] }] }] }
    ]
    expect(linesFromBlocks(blocks)).toEqual([
      {
        words: [
          { text: 'Hello', x0: 10, y0: 10, x1: 60, y1: 30, conf: 91 },
          { text: 'there', x0: 70, y0: 10, x1: 120, y1: 30, conf: 88 }
        ],
        baseline: bbox(10, 30, 120, 31)
      },
      { words: [{ text: 'Second', x0: 10, y0: 50, x1: 70, y1: 70, conf: 80 }] }
    ])
    expect(linesFromBlocks(null)).toEqual([])
  })
})

describe('addTextLayer', () => {
  it('gives a scanned page text that reads back in order, and the page now has a text layer', async () => {
    const input = pdfFixture('scanned.pdf')
    expect((await pdfInfo(input)).hasTextLayer).toEqual([false, false])
    const out = await addTextLayer(input, [ocrPage(1, 612, 792, [line(['Scanned', 'page', 'one'], 72, 90, 100), line(['Second', 'line', 'here.'], 72, 130, 140)])])
    const text = await extractText(out)
    expect(text[0].text).toBe('Scanned page one\nSecond line here.')
    expect(text[1].text).toBe('')
    expect((await pdfInfo(out)).hasTextLayer).toEqual([true, false])
  })

  it('places each word over its box: x and width within 1 point', async () => {
    const lines = [line(['Alpha', 'Bravo', 'Charlie'], 72, 90, 100), line(['Delta'], 300, 400, 412)]
    const out = await addTextLayer(pdfFixture('scanned.pdf'), [ocrPage(1, 612, 792, lines)])
    const items = (await extractItems(out)).filter((i) => i.page === 1 && i.str.trim())
    // pdf.js may join the words of one line into one run; each run must start at its first word and end at its last.
    for (const l of lines) {
      const baseY = 792 - l.baseline!.y0 / SCALE
      const on = items.filter((i) => Math.abs(i.y - baseY) < 1)
      expect(on.length).toBeGreaterThan(0)
      const left = Math.min(...on.map((i) => i.x))
      const right = Math.max(...on.map((i) => i.x + (i.w ?? 0)))
      expect(Math.abs(left - l.words[0].x0 / SCALE)).toBeLessThan(1)
      expect(Math.abs(right - l.words[l.words.length - 1].x1 / SCALE)).toBeLessThan(1)
      expect(on.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim()).toBe(l.words.map((w) => w.text).join(' '))
    }
  })

  it('writes the fixed format: one appended stream, q cm BT 3 Tr, then Tf Tz Tm Tj per word, ET Q', async () => {
    const input = pdfFixture('scanned.pdf')
    const before = await contentStreams(input, 1)
    const out = await addTextLayer(input, [ocrPage(1, 612, 792, [line(['One', 'two'], 72, 90, 100)])])
    const after = await contentStreams(out, 1)
    // pdf-lib wraps the page's own content in a q stream and a Q stream the first time it draws on a page, so the
    // layer always starts from the page's untouched coordinates; the old streams themselves are kept as they were.
    expect(after.length).toBe(before.length + 3)
    expect(after.slice(0, before.length + 2)).toEqual(['q\n', ...before, 'Q\n'])
    const layer = after[after.length - 1].replace(/\s+/g, ' ').trim()
    const word = String.raw`/\S+ [\d.]+ Tf [\d.]+ Tz 1 0 0 1 [\d.]+ [\d.]+ Tm <[0-9A-F]+> Tj`
    expect(layer).toMatch(new RegExp(String.raw`^q 1 0 0 1 0 0 cm BT 3 Tr ${word} ${word} ET Q$`))
    // The font is the standard Helvetica: no embedded program, no widths.
    const doc = await PDFDocument.load(out, { updateMetadata: false })
    const all = [...doc.context.enumerateIndirectObjects()].map(([, o]) => String(o instanceof PDFStream ? o.dict : o)).filter((s) => /\/BaseFont \/Helvetica/.test(s))
    expect(all.length).toBe(1)
    expect(all[0]).toMatch(/\/Subtype \/Type1/)
    expect(all[0]).toMatch(/\/Encoding \/WinAnsiEncoding/)
    expect(all[0]).not.toMatch(/FontFile|Widths|FontDescriptor/)
  })

  it('maps a turned page with an offset CropBox: the words sit where the reader sees their boxes', async () => {
    const made = await PDFDocument.create({ updateMetadata: false })
    const page = made.addPage([612, 792])
    page.setCropBox(50, 60, 500, 700)
    page.setRotation(degrees(90))
    const input = await made.save()
    // Shown turned, the page is 700 wide and 500 tall. The picture is 2 pixels per point.
    const l = line(['Turned', 'words'], 100, 58, 70, 2)
    const out = await addTextLayer(input, [ocrPage(1, 700, 500, [l], 2)])
    expect((await extractText(out))[0].text).toBe('Turned words')
    await withPdfJs(out, {}, async (doc) => {
      const p = await doc.getPage(1)
      const vp = p.getViewport({ scale: 2 })
      const items = (await p.getTextContent()).items.filter((i): i is typeof i & { str: string; transform: number[]; width: number } => 'str' in i && !!i.str.trim())
      const first = items[0]
      const [x, y] = vp.convertToViewportPoint(first.transform[4], first.transform[5])
      // The run starts at the first word's left edge, on its baseline, in picture pixels.
      expect(Math.abs(x - l.words[0].x0)).toBeLessThan(2)
      expect(Math.abs(y - l.baseline!.y0)).toBeLessThan(2)
      // The last run ends at the last word's right edge: the text runs up the page in user space, right as shown.
      const last = items[items.length - 1]
      const [endX] = vp.convertToViewportPoint(last.transform[4], last.transform[5] + last.width)
      expect(Math.abs(endX - l.words[l.words.length - 1].x1)).toBeLessThan(2)
      p.cleanup()
    })
    const items = await extractItems(out)
    // In user space the text runs upward from the CropBox's turned corner: x = 550 - 430, y = 60 + 100.
    expect(Math.abs(items[0].x - 120)).toBeLessThan(1)
    expect(Math.abs(items[0].y - 160)).toBeLessThan(1)
  })

  it('writes characters outside WinAnsi as ?', async () => {
    const out = await addTextLayer(pdfFixture('scanned.pdf'), [ocrPage(1, 612, 792, [line(['Café', 'Мир', 'ok'], 72, 90, 100)])])
    expect((await extractText(out))[0].text).toBe('Café ??? ok')
  })

  it('leaves pages it was not given, and pages with no words, unchanged', async () => {
    const input = pdfFixture('scanned.pdf')
    const out = await addTextLayer(input, [ocrPage(2, 612, 792, []), ocrPage(1, 612, 792, [line(['Only', 'page', 'one'], 72, 90, 100)])])
    expect(await contentStreams(out, 2)).toEqual(await contentStreams(input, 2))
    expect((await extractText(out)).map((p) => p.text)).toEqual(['Only page one', ''])
  })
})

describe('ocrPdf', () => {
  const render = async (i: number) => ({ png: new Uint8Array([i]), widthPx: 2550, heightPx: 3300 })
  const recognize = async (png: Uint8Array) => ({ lines: [line([`Page${png[0] + 1}`], 72, 90, 100)], confidence: 80 + png[0] })

  it('reads the pages asked for, one at a time, and reports each', async () => {
    const seen: string[] = []
    const r = await ocrPdf(pdfFixture('scanned.pdf'), { pages: [1, 2], render, recognize, onPage: (n, of) => seen.push(`${n}/${of}`) })
    expect(seen).toEqual(['1/2', '2/2'])
    expect(r.report).toEqual([
      { page: 1, words: 1, confidence: 80 },
      { page: 2, words: 1, confidence: 81 }
    ])
    expect((await extractText(r.bytes)).map((p) => p.text)).toEqual(['Page1', 'Page2'])
  })

  it('stops between pages when asked, without a result', async () => {
    const ctl = new AbortController()
    let rendered = 0
    const run = ocrPdf(pdfFixture('scanned.pdf'), {
      pages: [1, 2],
      render: async (i) => {
        rendered++
        return render(i)
      },
      recognize: async (png) => {
        ctl.abort()
        return recognize(png)
      },
      signal: ctl.signal
    })
    await expect(run).rejects.toBeInstanceOf(OcrStopped)
    expect(rendered).toBe(1)
  })

  it('gives the bytes back unchanged when nothing was recognized', async () => {
    const input = pdfFixture('scanned.pdf')
    const r = await ocrPdf(input, { pages: [1], render, recognize: async () => ({ lines: [], confidence: 0 }) })
    expect(r.bytes).toBe(input)
    expect(r.report).toEqual([{ page: 1, words: 0, confidence: 0 }])
  })
})
