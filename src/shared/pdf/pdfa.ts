// PDF/A for LeafWorks' own exports: the pages Chromium prints already embed their fonts and map their text to
// Unicode, so they need only what the archive standard adds: a document ID, the sRGB output intent and XMP metadata
// that matches the document information (pdf-lib's convertToPDFA). Checked with veraPDF 1.30 as PDF/A-2u. Not for
// PDFs from elsewhere, which may lack embedded fonts.
import { PDFDocument } from 'pdf-lib'

export async function toPdfA(bytes: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false })
  doc.convertToPDFA({ conformance: '2U' })
  return doc.save({ updateFieldAppearances: false })
}
