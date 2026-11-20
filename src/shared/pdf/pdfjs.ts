// Loading pdf.js. The shared code never imports it at the top: the renderer loads its own copy with a worker, and
// the main process and the tests load the legacy build that runs in Node. Call setPdfJs once at start-up to hand
// over the renderer's copy; without it the first use imports 'pdfjs-dist/legacy/build/pdf.mjs'.

import type { DocumentInitParameters } from 'pdfjs-dist/types/src/display/api'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { PdfError } from './errors'

/** The pdf.js module: what `import * as pdfjs from 'pdfjs-dist'` gives. */
export type PdfJs = typeof import('pdfjs-dist')

let loaded: Promise<PdfJs> | null = null
let defaults: Partial<DocumentInitParameters> = {}

/**
 * Supplies the pdf.js module to use (and optionally default getDocument options, such as `standardFontDataUrl`
 * or `cMapUrl`). Passing nothing goes back to the Node build.
 */
export function setPdfJs(lib?: PdfJs, params: Partial<DocumentInitParameters> = {}): void {
  loaded = lib ? Promise.resolve(lib) : null
  defaults = params
}

function pdfJs(): Promise<PdfJs> {
  if (!loaded) loaded = import('pdfjs-dist/legacy/build/pdf.mjs') as Promise<PdfJs>
  return loaded
}

export interface OpenOptions {
  /** For an encrypted PDF. */
  password?: string
  /** Keep the fonts' names, which is how bold runs are told apart. It makes pdf.js hold more per font. */
  fonts?: boolean
}

/**
 * Opens bytes with pdf.js. The bytes are copied first, because pdf.js may hand its input to a worker and leave
 * the caller's array empty. Close it with `doc.loadingTask.destroy()` when done, or use withPdfJs, which does.
 */
export async function openWithPdfJs(bytes: Uint8Array, opts: OpenOptions = {}): Promise<PDFDocumentProxy> {
  const lib = await pdfJs()
  const task = lib.getDocument({
    verbosity: 0,
    fontExtraProperties: opts.fonts === true,
    ...defaults,
    data: bytes.slice(),
    password: opts.password
  })
  try {
    return await task.promise
  } catch (e) {
    await task.destroy().catch(() => undefined)
    const name = (e as { name?: string } | null)?.name
    if (name === 'PasswordException') {
      const wrong = (e as { code?: number }).code === 2
      throw new PdfError(
        'encrypted',
        wrong
          ? "That password doesn't open this PDF; try it again."
          : 'This PDF is password protected; open it with its password first.'
      )
    }
    throw new PdfError('broken', "LeafWorks can't read this PDF; it may be damaged or cut short, so try another copy.")
  }
}

/** Opens a PDF, runs `fn`, and always closes it. */
export async function withPdfJs<T>(
  bytes: Uint8Array,
  opts: OpenOptions,
  fn: (doc: PDFDocumentProxy, lib: PdfJs) => Promise<T>
): Promise<T> {
  const doc = await openWithPdfJs(bytes, opts)
  try {
    return await fn(doc, await pdfJs())
  } finally {
    await doc.loadingTask.destroy().catch(() => undefined)
  }
}
