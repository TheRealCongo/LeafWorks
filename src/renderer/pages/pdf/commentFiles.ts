// The Comments commands: a summary PDF of every comment, and exporting or importing comments as FDF or XFDF files
// (the logic is in src/shared/pdf/commentData.ts). Marks not yet written are written first, so they count.
import { exportComments, importComments, summarizeComments } from '@shared/pdf/commentData'
import { chooseDialog } from '../../ui/dialogs'
import { notify } from '../../store/notices'
import { bakedBytes, openNewPdf, transform, type PdfDoc } from '../../store/pdfs'
import { reportError } from './dialogs/common'

const base = (name: string): string => name.replace(/\.pdf$/i, '')

export async function summarize(d: PdfDoc): Promise<void> {
  try {
    const bytes = await bakedBytes(d.id)
    if (!bytes) return
    await openNewPdf(`${base(d.name)} (comments).pdf`, await summarizeComments(bytes, d.name))
  } catch (e) {
    reportError('Summarizing the comments', e)
  }
}

export async function exportFile(d: PdfDoc): Promise<void> {
  const format = await chooseDialog({
    title: 'Export comments',
    message: 'XFDF is the newer format and the easier one for other programs to read; FDF is what Acrobat picks by default. Acrobat and most PDF readers import both.',
    choices: [
      { id: 'xfdf', label: 'XFDF', primary: true },
      { id: 'fdf', label: 'FDF' }
    ]
  })
  if (format !== 'xfdf' && format !== 'fdf') return
  try {
    const bytes = await bakedBytes(d.id)
    if (!bytes) return
    const { data, count } = await exportComments(bytes, format, d.name)
    const path = await window.press.pdf.saveDataFile(data, base(d.name), format)
    if (path) notify('ok', `Exported ${count} comment${count === 1 ? '' : 's'} to ${path}.`)
  } catch (e) {
    reportError('Exporting the comments', e)
  }
}

export async function importFile(d: PdfDoc): Promise<void> {
  const paths = await window.press.pdf.pick('comments')
  if (!paths?.[0]) return
  let result: { added: number; skipped: number } | null = null
  try {
    const file = await window.press.pdf.read(paths[0])
    const ok = await transform(
      d.id,
      'Importing comments',
      async (b) => {
        const r = await importComments(b, file.bytes)
        result = r
        return r.bytes
      },
      { cancellable: false }
    )
    const r = result as { added: number; skipped: number } | null
    if (ok && r) notify(r.added ? 'ok' : 'info', `Imported ${r.added} comment${r.added === 1 ? '' : 's'}.${r.skipped ? ` ${r.skipped} were already here or on pages this file doesn't have, so they were skipped.` : ''}`)
  } catch (e) {
    reportError('Importing the comments', e)
  }
}
