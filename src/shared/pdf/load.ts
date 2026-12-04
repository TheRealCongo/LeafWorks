// Opening PDFs with pdf-lib, and the small page helpers the other modules share.

import { EncryptedPDFError, PDFArray, PDFDict, PDFDocument, PDFInvalidObject, PDFName, PDFPage, PDFRef, PDFStream } from 'pdf-lib'
import type { PDFObject } from 'pdf-lib'
import { PdfError } from './errors'

const PRODUCER = 'LeafWorks'

/**
 * Opens bytes as a PDF. The metadata is left as the file has it (pdf-lib would stamp its own name and the time).
 * A password-protected file and a damaged file each throw a PdfError with its own code.
 */
export async function loadPdf(bytes: Uint8Array, name?: string): Promise<PDFDocument> {
  const of = name ? ` ${name}` : ''
  const broken = new PdfError('broken', `LeafWorks can't read this PDF${of}; it may be damaged or cut short, so try another copy.`)
  let doc: PDFDocument
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false })
  } catch (e) {
    // pdf-lib's error class doesn't pass instanceof in every build, so the message is checked too.
    if (e instanceof EncryptedPDFError || /is encrypted/i.test(e instanceof Error ? e.message : '')) {
      throw new PdfError('encrypted', `This PDF${of} is password protected; open it with its password first.`)
    }
    throw broken
  }
  try {
    doc.getPageCount()
    doc.getPages()
  } catch {
    throw broken
  }
  if (!intact(doc)) throw broken
  return doc
}

/**
 * Whether what the document uses is all there. The parser reads past damage (an object it can't parse is kept as an
 * invalid object, an object cut off the end is simply missing), so a file cut short loads with pages that point at
 * nothing. Damaged: a page whose content is missing, or any object the document reaches that couldn't be parsed.
 * Junk nothing points to doesn't count.
 */
function intact(doc: PDFDocument): boolean {
  const ctx = doc.context
  for (const page of doc.getPages()) {
    const c = page.node.get(PDFName.of('Contents'))
    const parts = c instanceof PDFArray ? c.asArray() : c ? [c] : []
    for (const p of parts) if (p instanceof PDFRef && !(ctx.lookup(p) instanceof PDFStream)) return false
  }
  const seen = new Set<string>()
  const stack: PDFObject[] = []
  for (const root of [ctx.trailerInfo.Root, ctx.trailerInfo.Info]) if (root) stack.push(root)
  while (stack.length) {
    const o = stack.pop() as PDFObject
    if (o instanceof PDFRef) {
      if (seen.has(o.tag)) continue
      seen.add(o.tag)
      const target = ctx.lookup(o)
      if (target instanceof PDFInvalidObject) return false
      if (target) stack.push(target)
    } else if (o instanceof PDFDict) for (const [, v] of o.entries()) stack.push(v)
    else if (o instanceof PDFArray) for (let i = 0; i < o.size(); i++) stack.push(o.get(i))
    else if (o instanceof PDFStream) stack.push(o.dict)
    else if (o instanceof PDFInvalidObject) return false
  }
  return true
}

/** An empty PDF that names Press as its producer. */
export async function newPdf(): Promise<PDFDocument> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  doc.setProducer(PRODUCER)
  return doc
}

/** The page as a reader shows it: the crop box (or media box), turned a quarter for a page rotated 90 or 270. */
export function displaySize(page: PDFPage): { width: number; height: number } {
  const box = page.getCropBox()
  const turned = Math.abs(page.getRotation().angle) % 180 === 90
  return turned ? { width: box.height, height: box.width } : { width: box.width, height: box.height }
}

/** The dictionaries in a page's /Annots, skipping entries that aren't dictionaries. */
export function annotationDicts(page: PDFPage): PDFDict[] {
  const out: PDFDict[] = []
  const annots = page.node.Annots()
  if (!annots) return out
  for (let i = 0; i < annots.size(); i++) {
    const dict = annots.lookupMaybe(i, PDFDict)
    if (dict) out.push(dict)
  }
  return out
}

/** The annotation's subtype without the slash ("Highlight"), or '' when it has none. */
export function subtypeOf(annot: PDFDict): string {
  const t = annot.lookupMaybe(PDFName.of('Subtype'), PDFName)
  return t ? t.decodeText() : ''
}
