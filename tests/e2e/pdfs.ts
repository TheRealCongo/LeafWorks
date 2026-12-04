// Helpers for the PDF page's end-to-end tests: copy a fixture PDF, open it in Press, read the page's state.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { basename, join } from 'path'
import type { Page } from '@playwright/test'
import { PDFDocument, PDFName, PDFOperator, PDFOperatorNames, PDFString, StandardFonts, rgb } from 'pdf-lib'
import { tmpDir } from './helpers'

export const ROOT = join(__dirname, '../..')
export const FIX = join(ROOT, 'tests/fixtures/pdf')
export const TEXT_PDF = join(FIX, 'text.pdf')
export const FORM_PDF = join(FIX, 'form.pdf')
export const SCANNED_PDF = join(FIX, 'scanned.pdf')
export const ENCRYPTED_PDF = join(FIX, 'encrypted.pdf')
export const BROKEN_PDF = join(FIX, 'broken.pdf')
/** A real document: the Studio user guide, 46 pages with pictures, made by another program. */
export const GUIDE_PDF = join(ROOT, 'tests/fixtures/studio-guide/ClipWorks User Guide.pdf')

/** Copies a fixture into a fresh folder and returns the copy's path. */
export function copyPdf(src: string, name?: string): string {
  const dir = tmpDir('press-e2e-pdf-')
  const to = join(dir, name ?? basename(src))
  cpSync(src, to)
  return to
}

export function folder(prefix = 'press-e2e-out-'): string {
  const dir = tmpDir(prefix)
  mkdirSync(dir, { recursive: true })
  return dir
}

export function writeBytes(name: string, bytes: Uint8Array): string {
  const path = join(tmpDir('press-e2e-gen-'), name)
  writeFileSync(path, bytes)
  return path
}

/**
 * A copy of text.pdf whose document information (the trailer's /Info) is a half-written object: LeafWorks' PDF
 * library refuses it (the file uses a broken object), pdf.js rebuilds what it needs and shows all three pages. This is
 * the damaged file that gets "Open anyway". (Junk that nothing uses no longer counts as damage.)
 */
export function damagedButReadable(name = 'Damaged.pdf'): string {
  const text = readFileSync(TEXT_PDF).toString('latin1')
  const at = text.lastIndexOf('xref')
  const junk = ['99 0 obj', '<< /Type /Junk /Kids [ (unterminated', 'endobj', ''].join('\n')
  const bad = (text.slice(0, at) + junk + text.slice(at)).replace(/\/Info \d+ 0 R/, '/Info 99 0 R')
  if (!bad.includes('/Info 99 0 R')) throw new Error('text.pdf has no /Info to point at the broken object')
  return writeBytes(name, new Uint8Array(Buffer.from(bad, 'latin1')))
}

export const readBytes = (path: string): Uint8Array => new Uint8Array(readFileSync(path))

/** Opens a PDF through window.__press and waits until the viewer has drawn the page in view. */
export async function openPdf(page: Page, path: string): Promise<string> {
  const id = await page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), path)
  if (!id) throw new Error(`LeafWorks did not open ${path}`)
  await page.waitForFunction((want) => {
    const b = (globalThis as any).__press.pdf.bridge.getState().current
    return !!b && b.id === want && b.viewer.getPageView(b.viewer.currentPageNumber - 1)?.renderingState === 3
  }, id)
  return id as string
}

/** After a change to the bytes: waits for the viewer to load the new version and draw the page in view. */
export async function viewerReady(page: Page, id: string, minVersion: number): Promise<void> {
  await page.waitForFunction(
    ([want, v]) => {
      const b = (globalThis as any).__press.pdf.bridge.getState().current
      return !!b && b.id === want && b.version >= v && b.viewer.getPageView(b.viewer.currentPageNumber - 1)?.renderingState === 3
    },
    [id, minVersion] as const
  )
}

export interface PdfView {
  id: string
  name: string
  path: string | null
  pages: number
  page: number
  version: number
  dirty: boolean
  pending: number
  undo: number
  redo: number
  locked: string | null
  signed: boolean
  noText: number[]
}

export function pdfState(page: Page): Promise<PdfView | null> {
  return page.evaluate(() => {
    const st = (globalThis as any).__press.pdf.store.getState()
    const d = st.docs.find((x: any) => x.id === st.focused)
    if (!d) return null
    return {
      id: d.id,
      name: d.name,
      path: d.path,
      pages: d.pages,
      page: d.page,
      version: d.version,
      dirty: d.saved === null || d.bytes !== d.saved || d.pending.length > 0 || d.formEdits,
      pending: d.pending.length,
      undo: d.undo.length,
      redo: d.redo.length,
      locked: d.locked,
      signed: d.signed,
      noText: d.noText
    }
  })
}

/** The page count and the text of each page of the PDF's current bytes, read with pdf.js in the page. */
export function pdfPagesText(page: Page, id: string): Promise<string[]> {
  return page.evaluate(async (want) => {
    const g = globalThis as any
    const d = g.__press.pdf.store.getState().docs.find((x: any) => x.id === want)
    const b = g.__press.pdf.bridge.getState().current
    if (!d || !b) return []
    const out: string[] = []
    for (let n = 1; n <= b.doc.numPages; n++) {
      const p = await b.doc.getPage(n)
      const t = await p.getTextContent()
      out.push(t.items.map((i: any) => i.str).join(' '))
    }
    return out
  }, id)
}

export function queuePick(page: Page, kind: string, value: unknown): Promise<void> {
  return page.evaluate(([k, v]) => (globalThis as any).press.test.queuePick(k, v), [kind, value] as const)
}

/**
 * One page with two layers: "Red words" (the word REDLAYER) and "Blue words" (BLUELAYER), both on at the start. The words
 * are large and drawn in colour, so a test can tell from the pixels which layer is showing.
 */
export async function layeredPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.HelveticaBold)
  const page = doc.addPage([612, 792])
  const red = doc.context.register(doc.context.obj({ Type: 'OCG', Name: PDFString.of('Red words') }))
  const blue = doc.context.register(doc.context.obj({ Type: 'OCG', Name: PDFString.of('Blue words') }))
  page.node.Resources()!.set(PDFName.of('Properties'), doc.context.obj({ oc1: red, oc2: blue }))
  const layer = (name: string, text: string, y: number, color: [number, number, number]): void => {
    page.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [PDFName.of('OC'), PDFName.of(name)]))
    page.drawText(text, { x: 72, y, size: 60, font, color: rgb(...color) })
    page.pushOperators(PDFOperator.of(PDFOperatorNames.EndMarkedContent))
  }
  layer('oc1', 'REDLAYER', 600, [1, 0, 0])
  layer('oc2', 'BLUELAYER', 400, [0, 0, 1])
  doc.catalog.set(PDFName.of('OCProperties'), doc.context.obj({ OCGs: [red, blue], D: { Order: [red, blue], ON: [red, blue] } }))
  return doc.save()
}

/**
 * A one-page PDF with a filled signature field, which Press reads as signed. With `claim` its XMP also says it is PDF/A-1,
 * which Save as warns about. There is no real signature in it: Press only needs to see that one is claimed.
 */
export async function signedPdf(claim = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  doc.addPage([300, 300]).drawText('Signed page', { x: 40, y: 200, size: 20, font })
  const sig = doc.context.obj({ FT: 'Sig', T: PDFString.of('Sign'), V: { Type: 'Sig', Filter: 'Adobe.PPKLite' } })
  doc.catalog.set(PDFName.of('AcroForm'), doc.context.obj({ Fields: [doc.context.register(sig)] }))
  if (claim) {
    const xmp = doc.context.stream('<rdf:Description xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdfaid:part="1" pdfaid:conformance="B"/>', { Type: 'Metadata', Subtype: 'XML' })
    doc.catalog.set(PDFName.of('Metadata'), doc.context.register(xmp))
  }
  return doc.save()
}

export interface Reopened {
  /** What pdf.js said while it opened, parsed and drew the file (its warnings, which a sound file doesn't cause). */
  warnings: string[]
  pages: number
  /** The annotation subtypes on each page, widgets and links left out. */
  annotations: string[][]
}

/**
 * Opens saved bytes with pdf.js as a reader would: every page's content and annotations are read, with pdf.js at its
 * warning level, and what it printed is collected.
 */
export async function reopenWithPdfJs(bytes: Uint8Array): Promise<Reopened> {
  const lib = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const warnings: string[] = []
  // pdf.js reports through console.warn, and its errors through console.log.
  const { log, warn } = console
  console.log = console.warn = (...a: unknown[]): void => void warnings.push(a.join(' '))
  try {
    // Node has no URL base for pdf.js's standard font files, so they are named here as the app names them.
    const fonts = join(ROOT, 'node_modules/pdfjs-dist/standard_fonts') + '/'
    const task = lib.getDocument({ data: bytes.slice(), verbosity: 1, standardFontDataUrl: fonts })
    const doc = await task.promise
    const annotations: string[][] = []
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      await page.getOperatorList()
      await page.getTextContent()
      const found = (await page.getAnnotations()) as { subtype: string }[]
      annotations.push(found.map((a) => a.subtype).filter((t) => t !== 'Widget' && t !== 'Link'))
      page.cleanup()
    }
    const pages = doc.numPages
    await task.destroy()
    return { warnings, pages, annotations }
  } finally {
    console.log = log
    console.warn = warn
  }
}

/** The last text the app put on the clipboard (a test run keeps it instead of touching the real clipboard). */
export function lastCopied(page: Page): Promise<string | null> {
  return page.evaluate(() => (globalThis as any).press.test.lastCopied())
}

/** Switches to the PDF page. */
export async function showPdfPage(page: Page): Promise<void> {
  await page.evaluate(() => (globalThis as any).__press.page('pdf'))
}
