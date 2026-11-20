// Page operations on the focused PDF, as the Thumbnails pane, the palette and the Tools pane run them. Each one is a
// single undo step (store/pdfs.ts) and works on the selected pages, or the current page when none are selected.
import { formatPageRanges } from '@shared/pdf/pageRanges'
import { notify } from '../../store/notices'
import { pageOp, pdfDoc, type PdfDoc } from '../../store/pdfs'
import { selectedPages, setSelection } from '../../store/pdfUi'
import { promptText } from '../../ui/dialogs'
import { isNoMove, movedPositions } from './pageSelect'

/** The pages an operation applies to: the selection, or the page being read. */
export function targetPages(d: PdfDoc): number[] {
  const sel = selectedPages(d.id).filter((p) => p >= 1 && p <= d.pages)
  return sel.length ? sel : [d.page]
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

export async function rotatePages(id: string, by: 90 | -90 | 180): Promise<boolean> {
  const d = pdfDoc(id)
  if (!d) return false
  const pages = targetPages(d)
  return pageOp(id, [{ op: 'rotate', pages, degrees: by }], `Rotate ${plural(pages.length, 'page')}`)
}

export async function deleteSelected(id: string): Promise<boolean> {
  const d = pdfDoc(id)
  if (!d) return false
  const pages = targetPages(d)
  if (pages.length >= d.pages) {
    notify('warn', "A PDF needs at least one page, so LeafWorks can't delete all of them.")
    return false
  }
  const ok = await pageOp(id, [{ op: 'delete', pages }], `Delete ${plural(pages.length, 'page')}`)
  if (ok) setSelection(id, [])
  return ok
}

export async function movePagesTo(id: string, pages: number[], before: number): Promise<boolean> {
  const d = pdfDoc(id)
  if (!d || pages.length === 0 || isNoMove(pages, before)) return false
  const ok = await pageOp(id, [{ op: 'move', pages, before }], `Move ${plural(pages.length, 'page')}`)
  if (ok) setSelection(id, movedPositions(pages, before))
  return ok
}

/** Asks where to put the selected pages: a page number, or one past the last for the end. */
export async function movePagesPrompt(id: string): Promise<boolean> {
  const d = pdfDoc(id)
  if (!d) return false
  const pages = targetPages(d)
  const answer = await promptText('Move pages', `Put ${pages.length === 1 ? `page ${pages[0]}` : `pages ${formatPageRanges(pages)}`} before page (1 to ${d.pages + 1}, ${d.pages + 1} is the end)`, '1')
  if (!answer) return false
  const n = Number(answer)
  if (!Number.isInteger(n) || n < 1 || n > d.pages + 1) {
    notify('warn', `Use a page number from 1 to ${d.pages + 1}.`)
    return false
  }
  return movePagesTo(id, pages, n)
}

export async function insertBlank(id: string): Promise<boolean> {
  const d = pdfDoc(id)
  if (!d) return false
  const after = Math.max(...targetPages(d))
  const ok = await pageOp(id, [{ op: 'insert_blank', before: after + 1 }], 'Insert a blank page')
  if (ok) setSelection(id, [after + 1])
  return ok
}

/** Inserts every page of another PDF after the selected pages. */
export async function insertFromFile(id: string): Promise<boolean> {
  const d = pdfDoc(id)
  if (!d) return false
  const paths = await window.press.pdf.pick('pdf')
  if (!paths?.[0]) return false
  let other
  try {
    other = await window.press.pdf.read(paths[0])
  } catch (e) {
    notify('error', e instanceof Error ? e.message : String(e))
    return false
  }
  const after = Math.max(...targetPages(d))
  const before = pdfDoc(id)?.pages ?? d.pages
  const ok = await pageOp(id, [{ op: 'insert_from', before: after + 1, bytes: other.bytes }], 'Insert pages from another PDF')
  if (ok) {
    const added = (pdfDoc(id)?.pages ?? before) - before
    setSelection(id, Array.from({ length: added }, (_, i) => after + 1 + i))
  }
  return ok
}
