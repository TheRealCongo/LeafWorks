// Redaction end to end with a real renderer: pdf.js draws the page at 300 dpi onto a canvas, the marks are painted
// black the way the interface will do it, and the saved file is drawn again to look at the pixels. This needs the
// canvas module that pdfjs-dist installs for Node (@napi-rs/canvas, an optional dependency); without it the tests skip.

import { describe, expect, it } from 'vitest'
import { markRedactions, readRedactionMarks } from '@shared/pdf/annotate'
import { withPdfJs } from '@shared/pdf/pdfjs'
import { applyRedactions, type RenderPage } from '@shared/pdf/redact'
import { extractItems, findQuote } from '@shared/pdf/text'
import { pageTexts, pdfFixture } from './helpers'
import { pdfWith } from './content/fixtures'

const canvasModule = await import('@napi-rs/canvas').catch(() => null)
const DPI = 300 / 72

type Viewport = { convertToViewportPoint(x: number, y: number): number[] }

/** A rectangle in page points as a pixel box in the viewport: where to paint, or where to look. */
function pixels(viewport: Viewport, r: { x: number; y: number; w: number; h: number }): { x: number; y: number; w: number; h: number } {
  const [x0, y0] = viewport.convertToViewportPoint(r.x, r.y)
  const [x1, y1] = viewport.convertToViewportPoint(r.x + r.w, r.y + r.h)
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) }
}

/** What the interface does: render without annotations, convert each mark to pixels with the viewport, paint black. */
function realRenderer(bytes: Uint8Array): RenderPage {
  return (index, marks) =>
    withPdfJs(bytes, {}, async (doc, lib) => {
      const { createCanvas } = canvasModule as NonNullable<typeof canvasModule>
      const page = await doc.getPage(index + 1)
      const viewport = page.getViewport({ scale: DPI })
      const canvas = createCanvas(Math.round(viewport.width), Math.round(viewport.height))
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvas: canvas as never, canvasContext: ctx as never, viewport, annotationMode: lib.AnnotationMode.DISABLE }).promise
      ctx.fillStyle = '#000000'
      for (const m of marks) {
        const b = pixels(viewport, m)
        ctx.fillRect(b.x, b.y, b.w, b.h)
      }
      return { png: new Uint8Array(canvas.toBuffer('image/png')), widthPx: canvas.width, heightPx: canvas.height }
    })
}

/** How dark the page is under a rectangle (PDF points), 0 for white to 1 for black, as pdf.js draws the saved file. */
function darkness(bytes: Uint8Array, pageNo: number, r: { x: number; y: number; w: number; h: number }): Promise<number> {
  return withPdfJs(bytes, {}, async (doc, lib) => {
    const { createCanvas } = canvasModule as NonNullable<typeof canvasModule>
    const page = await doc.getPage(pageNo)
    const viewport = page.getViewport({ scale: 2 })
    const canvas = createCanvas(Math.round(viewport.width), Math.round(viewport.height))
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    await page.render({ canvas: canvas as never, canvasContext: ctx as never, viewport, annotationMode: lib.AnnotationMode.DISABLE }).promise
    const b = pixels(viewport, r)
    const data = ctx.getImageData(Math.round(b.x), Math.round(b.y), Math.max(1, Math.round(b.w)), Math.max(1, Math.round(b.h))).data
    let sum = 0
    for (let i = 0; i < data.length; i += 4) sum += 1 - (data[i] + data[i + 1] + data[i + 2]) / 765
    return sum / (data.length / 4)
  })
}

describe.skipIf(!canvasModule)('redaction with pdf.js rendering', () => {
  it('paints the marked words black at their place, and keeps the rest of the page as text drawn as it was', async () => {
    const input = pdfFixture('text.pdf')
    const items = await extractItems(input)
    const name = findQuote(items, 'Jane Q. Public', 2)[0].rects[0]
    const code = findQuote(items, 'TANGO-4471', 2)[0].rects[0]
    const address = findQuote(items, 'Address: 12 Elm Street', 2)[0].rects[0]
    const { bytes: out, pages } = await applyRedactions(
      input,
      [name, code].map((rect) => ({ page: 2, rect })),
      realRenderer(input),
      { removeInfo: true }
    )
    expect(pages).toEqual([{ page: 2, way: 'text' }])
    const texts = await pageTexts(out)
    const before = await pageTexts(input)
    expect([texts[0], texts[2]]).toEqual(['Field Notes\nThe quick brown fox jumps over the lazy dog.\nAlpha paragraph: this page is about foxes and dogs.', 'Closing Page\nThird page. Nothing secret here.\nThe end of the fixture.'])
    // Page 2 keeps its heading and the address, and loses the name and the code.
    expect(texts[1]).toContain('Contact Sheet')
    expect(texts[1]).toContain('Address: 12 Elm Street')
    expect(texts[1]).not.toMatch(/Jane|Public|TANGO|4471/)
    expect(before[1]).toMatch(/Jane Q\. Public/)
    expect(await darkness(out, 2, name)).toBeGreaterThan(0.95)
    expect(await darkness(out, 2, code)).toBeGreaterThan(0.95)
    // The unmarked address line is drawn as text was: dark strokes on white, not a black box. How much ink a line has depends
    // on the font the machine draws the fixture's unembedded font with (0.014 on the Linux runner), so the floor only says
    // "some strokes"; the check against the input just below is the exact one.
    const seen = await darkness(out, 2, address)
    expect(seen).toBeGreaterThan(0.005)
    expect(seen).toBeLessThan(0.5)
    expect(Math.abs(seen - (await darkness(input, 2, address)))).toBeLessThan(0.01)
    // And the original page 2 had the name there as ordinary text, not as a black box.
    expect(await darkness(input, 2, name)).toBeLessThan(0.5)
  }, 60000)

  it('draws the kept words of a trimmed subset font exactly as before', async () => {
    const { bytes: input } = await pdfWith({ F1: 'Type0' }, (enc) => `BT /F1 14 Tf 72 700 Td ${enc('F1', 'Zulu Whiskey reporting for duty')} Tj ET`)
    const items = await extractItems(input)
    const secret = findQuote(items, 'Zulu Whiskey')[0].rects[0]
    const kept = findQuote(items, 'reporting for duty')[0].rects[0]
    const { bytes: out, pages } = await applyRedactions(input, [{ page: 1, rect: secret }], realRenderer(input), { removeInfo: true })
    expect(pages).toEqual([{ page: 1, way: 'text' }])
    const was = await darkness(input, 1, kept)
    expect(was).toBeGreaterThan(0.05)
    expect(Math.abs((await darkness(out, 1, kept)) - was)).toBeLessThan(0.005)
    expect(await darkness(out, 1, secret)).toBeGreaterThan(0.95)
  }, 60000)

  it('redacts what an agent marked with a quote', async () => {
    const input = pdfFixture('text.pdf')
    const marked = await markRedactions(input, [{ quote: 'Secret code: TANGO-4471', reason: 'code' }], { author: 'Agent' })
    const marks = await readRedactionMarks(marked)
    const { bytes: out } = await applyRedactions(marked, marks, realRenderer(marked), { removeInfo: true })
    const texts = await pageTexts(out)
    const before = await pageTexts(input)
    expect([texts[0], texts[2]]).toEqual([before[0], before[2]])
    expect(texts[1]).toContain('Contact Sheet')
    expect(texts[1]).not.toMatch(/Secret code|TANGO/)
    for (const m of marks) expect(await darkness(out, m.page, m.rect)).toBeGreaterThan(0.95)
  }, 60000)
})
