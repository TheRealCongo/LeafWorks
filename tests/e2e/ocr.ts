// Helpers for the text recognition specs: a scan made from text.pdf (every page replaced by a picture of itself,
// drawn with pdf.js and its standard fonts in the test process), and a copy of it whose owner forbids changes.
import { join } from 'path'
import type { Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { ROOT, TEXT_PDF, readBytes, writeBytes } from './pdfs'

/** text.pdf with every page as a 200 dpi picture and no text at all. */
export async function scanOfTextPdf(): Promise<Uint8Array> {
  const { createCanvas } = await import('@napi-rs/canvas')
  const lib = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as typeof import('pdfjs-dist')
  const fonts = `${join(ROOT, 'node_modules/pdfjs-dist/standard_fonts').replace(/\\/g, '/')}/`
  const src = await lib.getDocument({ data: readBytes(TEXT_PDF), verbosity: 0, standardFontDataUrl: fonts }).promise
  const out = await PDFDocument.create({ updateMetadata: false })
  try {
    for (let n = 1; n <= src.numPages; n++) {
      const page = await src.getPage(n)
      const base = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: 200 / 72 })
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvas: canvas as never, canvasContext: ctx as never, viewport, annotationMode: lib.AnnotationMode.DISABLE }).promise
      const image = await out.embedPng(new Uint8Array(canvas.toBuffer('image/png')))
      out.addPage([base.width, base.height]).drawImage(image, { x: 0, y: 0, width: base.width, height: base.height })
      page.cleanup()
    }
  } finally {
    await src.loadingTask.destroy()
  }
  return out.save()
}

/** Writes the scan to a fresh folder under `name`. */
export async function writeScan(name: string, scan?: Uint8Array): Promise<string> {
  return writeBytes(name, scan ?? (await scanOfTextPdf()))
}

/** The scan, opened with the password "open" and with changes forbidden by its owner. */
export async function ownerLimitedScan(scan: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(scan)
  doc.encrypt({ userPassword: 'open', ownerPassword: 'owner-only', permissions: { modifying: false, printing: 'highResolution', copying: true, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true } })
  return writeBytes('Limited scan.pdf', await doc.save())
}

/** Starts recording every text the progress chip shows; read them with `chipLabels`. */
export function recordChipLabels(page: Page): Promise<void> {
  return page.evaluate(() => {
    const g = globalThis as any
    g.__ocrLabels = []
    const seen = (): void => {
      const chip = g.document.querySelector('.progress-chip[data-progress]')
      const label = chip?.getAttribute('data-progress')
      if (label && g.__ocrLabels[g.__ocrLabels.length - 1] !== label) g.__ocrLabels.push(label)
    }
    g.__ocrObserver?.disconnect()
    g.__ocrObserver = new g.MutationObserver(seen)
    g.__ocrObserver.observe(g.document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-progress'] })
  })
}

export function chipLabels(page: Page): Promise<string[]> {
  return page.evaluate(() => (globalThis as any).__ocrLabels ?? [])
}

/** Every http(s) or ws(s) request the app's session has made since it started. */
export function networkRequests(app: { evaluate: (fn: () => unknown) => Promise<unknown> }): Promise<string[]> {
  return app.evaluate(() => (globalThis as any).__pressSpelling.requests.filter((r: string) => /^(https?|wss?):/i.test(r))) as Promise<string[]>
}
