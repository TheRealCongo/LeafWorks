// Drawing a page to a PNG with pdf.js: for redaction (300 dpi, marks painted black), PNG export and printing.
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { RenderedPage } from '@shared/pdf/redact'
import type { Rect } from '@shared/pdf/types'

const toPng = (c: HTMLCanvasElement): Promise<Uint8Array> =>
  new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? void b.arrayBuffer().then((buf) => resolve(new Uint8Array(buf))) : reject(new Error('LeafWorks could not make a picture of the page.'))), 'image/png')
  )

/** The largest side a page picture may have. Beyond it the picture is made smaller, so a huge sheet can't run the app out of memory. */
const MAX_SIDE = 16000

export interface DrawOptions {
  dpi: number
  /** Draw the notes and marks that are in the file. Redaction draws none. */
  annotations: boolean
  /** Boxes to paint black, in page points. */
  black?: Rect[]
}

/** Page `index` (from 0) as a PNG. The page is drawn white-backed, turned as a reader shows it. */
export async function drawPage(doc: PDFDocumentProxy, index: number, opts: DrawOptions): Promise<RenderedPage & { widthPt: number; heightPt: number }> {
  const page = await doc.getPage(index + 1)
  const base = page.getViewport({ scale: 1 })
  let scale = opts.dpi / 72
  scale = Math.min(scale, MAX_SIDE / Math.max(base.width, base.height))
  const vp = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(vp.width)
  canvas.height = Math.ceil(vp.height)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('LeafWorks could not make a picture of the page.')
  // Mode 1 (ENABLE) draws every annotation, filled form fields included; mode 2 (ENABLE_FORMS) would leave the fields
  // to an HTML layer this picture doesn't have, so a filled form printed blank.
  await page.render({ canvas, canvasContext: ctx, viewport: vp, annotationMode: opts.annotations ? 1 : 0, background: 'rgb(255,255,255)' }).promise
  if (opts.black?.length) {
    ctx.fillStyle = '#000'
    for (const r of opts.black) {
      const [x0, y0] = vp.convertToViewportPoint(r.x, r.y)
      const [x1, y1] = vp.convertToViewportPoint(r.x + r.w, r.y + r.h)
      ctx.fillRect(Math.floor(Math.min(x0, x1)), Math.floor(Math.min(y0, y1)), Math.ceil(Math.abs(x1 - x0)) + 1, Math.ceil(Math.abs(y1 - y0)) + 1)
    }
  }
  const png = await toPng(canvas)
  page.cleanup()
  canvas.width = canvas.height = 0
  return { png, widthPx: Math.ceil(vp.width), heightPx: Math.ceil(vp.height), widthPt: base.width, heightPt: base.height }
}

/** Page `index` (from 0) as RGBA pixels with its notes drawn, for the visual compare. */
export async function pagePixels(doc: PDFDocumentProxy, index: number, dpi: number): Promise<{ width: number; height: number; data: Uint8ClampedArray }> {
  const page = await doc.getPage(index + 1)
  const base = page.getViewport({ scale: 1 })
  const vp = page.getViewport({ scale: Math.min(dpi / 72, 4000 / Math.max(base.width, base.height)) })
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(vp.width)
  canvas.height = Math.ceil(vp.height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('LeafWorks could not make a picture of the page.')
  await page.render({ canvas, canvasContext: ctx, viewport: vp, annotationMode: 1, background: 'rgb(255,255,255)' }).promise
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height)
  page.cleanup()
  canvas.width = canvas.height = 0
  return { width: img.width, height: img.height, data: img.data }
}
