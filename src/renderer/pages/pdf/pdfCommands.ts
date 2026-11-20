// Opening PDFs from the PDF page: the Open button and the empty Viewer.
import { setPage } from '../../store/pages'
import { openPdf } from '../../store/pdfs'

/** Asks for PDFs and opens them. */
export async function pickAndOpenPdf(): Promise<void> {
  const paths = await window.press.pdf.pick('pdf')
  if (!paths?.length) return
  let any = false
  for (const p of paths) any = (await openPdf(p)) !== null || any
  if (any) setPage('pdf')
}
