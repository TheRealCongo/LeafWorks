// Text recognition end to end in Node: text.pdf's pages are drawn with pdf.js into an image-only PDF (a scan), and
// tesseract.js reads them back offline with the English model the app ships. The app does the same in a worker in
// the PDF page. This needs the canvas module that pdfjs-dist installs for Node (@napi-rs/canvas); without it the
// tests skip.

import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { createWorker, type Worker } from 'tesseract.js'
import { linesFromBlocks, ocrPdf, OcrStopped, type OcrRecognize, type OcrRender } from '@shared/pdf/ocr'
import { extractItems, extractText, findQuote } from '@shared/pdf/text'
import { pdfFixture } from './helpers'

const ROOT = join(__dirname, '../../..')

const canvasModule = await import('@napi-rs/canvas').catch(() => null)
const DPI = 300

/**
 * Page `index` (from 0) of `bytes` as a PNG at 300 dpi, the way the PDF page draws pages for recognizing. pdf.js gets
 * its standard font files, as the app gives it them, so text in Helvetica is drawn in Helvetica's shapes.
 */
function renderer(bytes: Uint8Array): OcrRender {
  return async (index) => {
    const lib = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as typeof import('pdfjs-dist')
    const doc = await lib.getDocument({ data: bytes.slice(), verbosity: 0, standardFontDataUrl: `${join(ROOT, 'node_modules/pdfjs-dist/standard_fonts').replace(/\\/g, '/')}/` }).promise
    try {
      const { createCanvas } = canvasModule as NonNullable<typeof canvasModule>
      const page = await doc.getPage(index + 1)
      const viewport = page.getViewport({ scale: DPI / 72 })
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvas: canvas as never, canvasContext: ctx as never, viewport, annotationMode: lib.AnnotationMode.DISABLE }).promise
      page.cleanup()
      return { png: new Uint8Array(canvas.toBuffer('image/png')), widthPx: canvas.width, heightPx: canvas.height }
    } finally {
      await doc.loadingTask.destroy()
    }
  }
}

/** A scan of `bytes`: every page replaced by a picture of itself, so the file has no text at all. */
async function imageOnly(bytes: Uint8Array): Promise<Uint8Array> {
  const src = await PDFDocument.load(bytes, { updateMetadata: false })
  const out = await PDFDocument.create({ updateMetadata: false })
  const draw = renderer(bytes)
  for (let i = 0; i < src.getPageCount(); i++) {
    const { width, height } = src.getPage(i).getSize()
    const pic = await draw(i)
    const image = await out.embedPng(pic.png)
    out.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height })
  }
  return out.save()
}

describe.skipIf(!canvasModule)('text recognition with tesseract.js', () => {
  let worker: Worker
  let scan: Uint8Array
  let recognized = 0
  const recognize: OcrRecognize = async (png) => {
    recognized++
    const r = await worker.recognize(Buffer.from(png), {}, { blocks: true, text: false })
    return { lines: linesFromBlocks(r.data.blocks), confidence: r.data.confidence }
  }

  beforeAll(async () => {
    worker = await createWorker('eng', 1, { langPath: join(ROOT, 'node_modules/@tesseract.js-data/eng/4.0.0_best_int'), gzip: true, cacheMethod: 'none' })
    scan = await imageOnly(pdfFixture('text.pdf'))
  }, 60000)

  afterAll(async () => {
    await worker?.terminate()
  })

  it('reads an image-only copy of text.pdf back, words in order, and quotes land near their place', async () => {
    expect((await extractText(scan)).map((p) => p.text)).toEqual(['', '', ''])
    const { bytes, report } = await ocrPdf(scan, { pages: [1, 2], render: renderer(scan), recognize })
    expect(report.map((r) => r.page)).toEqual([1, 2])
    expect(report.every((r) => r.confidence > 70)).toBe(true)
    const text = await extractText(bytes)
    expect(text[0].text).toContain('The quick brown fox jumps over the lazy dog.')
    expect(text[2].text).toBe('')
    const want = findQuote(await extractItems(pdfFixture('text.pdf')), 'Jane Q. Public', 2)[0].rects[0]
    const got = findQuote(await extractItems(bytes), 'Jane Q. Public', 2)
    expect(got).toHaveLength(1)
    const box = got[0].rects[0]
    expect(Math.abs(box.x - want.x)).toBeLessThan(3)
    expect(Math.abs(box.y - want.y)).toBeLessThan(3)
    expect(Math.abs(box.w - want.w)).toBeLessThan(4)
  }, 60000)

  it('stops between pages when the run is stopped', async () => {
    const ctl = new AbortController()
    recognized = 0
    const run = ocrPdf(scan, {
      pages: [1, 2, 3],
      render: renderer(scan),
      recognize: async (png) => {
        const r = await recognize(png)
        ctl.abort()
        return r
      },
      signal: ctl.signal
    })
    await expect(run).rejects.toBeInstanceOf(OcrStopped)
    expect(recognized).toBe(1)
  }, 60000)
})
