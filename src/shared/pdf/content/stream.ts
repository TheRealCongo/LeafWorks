// Reading and writing the bytes of content streams: a page's /Contents (one stream or an array of them), form
// XObjects, character maps and font programs. Pages are never normalized here, so a page's other streams (and the
// q/Q wrapper streams pdf-lib shares between pages) are left as they are.

import { PDFArray, PDFDict, PDFName, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream } from 'pdf-lib'
import type { PDFPage } from 'pdf-lib'

/** Something this code can't read or change safely, with the reason in plain words. */
export type Unsupported = { ok: false; why: string }

export const no = (why: string): Unsupported => ({ ok: false, why })

export const isUnsupported = (v: unknown): v is Unsupported =>
  typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false && typeof (v as { why?: unknown }).why === 'string'

/** The decoded bytes of a page's drawing, and the resources (fonts, pictures) its names point to. */
export interface PageContent {
  bytes: Uint8Array
  resources?: PDFDict
}

/** The decoded bytes of a stream, through any chain of the filters pdf-lib can undo. */
export function readStream(s: PDFStream): Uint8Array | Unsupported {
  try {
    if (s instanceof PDFRawStream) return decodePDFRawStream(s).decode()
    // Streams pdf-lib built in memory (a page drawn on in this session) keep their content unencoded.
    const made = s as unknown as { getUnencodedContents?: () => Uint8Array }
    if (typeof made.getUnencodedContents === 'function') return made.getUnencodedContents()
    return no('A stream in this file is stored in a way LeafWorks can’t read.')
  } catch (e) {
    const what = e instanceof Error && /encoding/i.test(e.constructor.name + e.message) ? ' (an unsupported compression)' : ''
    return no(`A stream in this file can’t be decoded${what}.`)
  }
}

/** Every stream in a page's /Contents, in drawing order, without changing the page. */
function contentParts(page: PDFPage): PDFStream[] | Unsupported {
  const ctx = page.node.context
  const raw = page.node.get(PDFName.of('Contents'))
  if (raw === undefined) return []
  const v = ctx.lookup(raw)
  if (v instanceof PDFStream) return [v]
  if (v instanceof PDFArray) {
    const out: PDFStream[] = []
    for (let i = 0; i < v.size(); i++) {
      const part = ctx.lookup(v.get(i))
      if (!(part instanceof PDFStream)) return no('Part of this page’s drawing is missing or damaged.')
      out.push(part)
    }
    return out
  }
  if (v === undefined) return []
  return no('This page’s drawing is missing or damaged.')
}

/** A page's drawing as one run of bytes (its parts joined with a line break) and its resources, inherited or not. */
export function readPageContent(page: PDFPage): PageContent | Unsupported {
  const parts = contentParts(page)
  if (isUnsupported(parts)) return parts
  const decoded: Uint8Array[] = []
  for (const p of parts) {
    const b = readStream(p)
    if (isUnsupported(b)) return b
    decoded.push(b)
  }
  const size = decoded.reduce((n, b) => n + b.length, 0) + Math.max(0, decoded.length - 1)
  const bytes = new Uint8Array(size)
  let at = 0
  decoded.forEach((b, i) => {
    if (i > 0) bytes[at++] = 0x0a
    bytes.set(b, at)
    at += b.length
  })
  const resources = page.node.Resources()
  return resources ? { bytes, resources } : { bytes }
}

/**
 * Gives the page ONE new Flate stream holding `bytes` and returns its reference. The old streams are only
 * unhooked from this page, never changed, because other pages may share them. Run pruneUnreachable afterwards so
 * the old bytes leave the file.
 */
export function setPageContent(page: PDFPage, bytes: Uint8Array): PDFRef {
  const ctx = page.node.context
  const ref = ctx.register(ctx.flateStream(bytes))
  page.node.set(PDFName.of('Contents'), ref)
  return ref
}

/** A form XObject's drawing and resources; a form without /Resources uses the resources it is drawn with. */
export function formContent(form: PDFStream, outer?: PDFDict): PageContent | Unsupported {
  const bytes = readStream(form)
  if (isUnsupported(bytes)) return bytes
  const own = form.dict.lookup(PDFName.of('Resources'))
  const resources = own instanceof PDFDict ? own : outer
  return resources ? { bytes, resources } : { bytes }
}
