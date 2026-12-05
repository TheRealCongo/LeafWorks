// The PDF page's review tools: Summarize notes, Import notes from copies and
// Compare PDFs. They join the Mark up and Convert bands of the Tools pane and the palette (toolCommands.ts adds them).
import { GitCompareArrows, ListTree, MessageSquareReply } from 'lucide-react'
import { outputPath } from '@shared/pdf/outName'
import { importNotes, readPdfNotes, summarizeNotes } from '@shared/review/pdfNotes'
import { longDate } from '@shared/templates'
import { PdfError } from '@shared/pdf/errors'
import { claimNote, keepInputClaim } from '@shared/pdf/pdfaConvert'
import { newDocumentFromText } from '../../store/documents'
import { notify } from '../../store/notices'
import { setPage } from '../../store/pages'
import { bakedBytes, openNewPdf, openPdf, type PdfDoc } from '../../store/pdfs'
import { runWithProgress } from '../../store/progress'
import { openComparePdfs } from './ComparePdfs'
import type { PdfTool } from './toolCommands'

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`
const failure = (what: string, e: unknown): string => (e instanceof PdfError ? e.message : `${what} didn't finish: ${e instanceof Error ? e.message : String(e)}`)

/** Summarize notes: a new TG draft that lists each note with its page, author, the words it quotes and its replies. */
async function summarize(d: PdfDoc): Promise<void> {
  const bytes = await bakedBytes(d.id)
  if (!bytes) return
  try {
    const notes = await readPdfNotes(bytes, { quotes: true })
    newDocumentFromText(summarizeNotes(notes, { name: d.name, date: longDate(new Date()) }))
    setPage('write')
    notify('ok', notes.length ? `Summarized the notes in ${d.name} in a new draft.` : `${d.name} has no notes. The new draft says so.`)
  } catch (e) {
    notify('error', failure('Summarize notes', e))
  }
}

/** Import notes from copies: the notes of reviewers' copies of this PDF, by page, saved as a new file. The copies are only read. */
async function importFromCopies(d: PdfDoc): Promise<void> {
  const paths = await window.press.pdf.pick('pdf')
  if (!paths?.length) return
  const base = await bakedBytes(d.id)
  if (!base) return
  try {
    const copies = await Promise.all(paths.map(async (p) => ({ name: p.split(/[\\/]/).pop() ?? p, bytes: (await window.press.pdf.read(p)).bytes })))
    const r = await runWithProgress(
      'Importing notes',
      async () => {
        const found = await importNotes(base, copies)
        if (found.added === 0) return { ...found, pdfa: null }
        // A PDF/A file's copy with notes is PDF/A again, or loses its claim and says why.
        const k = await keepInputClaim(base, found.bytes)
        return { ...found, bytes: k.bytes, pdfa: k.outcome }
      },
      { cancellable: false }
    )
    if (r.added === 0) {
      notify('info', `No new notes: ${plural(copies.length, 'copy', 'copies')} ${copies.length === 1 ? 'has' : 'have'} only the ${plural(r.skipped, 'note')} this PDF already has. No file was made.`)
      return
    }
    const ignored = r.ignored ? ` ${plural(r.ignored, 'note')} on pages this PDF doesn't have ${r.ignored === 1 ? 'was' : 'were'} left out.` : ''
    const said = `Added ${plural(r.added, 'note')} from ${plural(copies.length, 'copy', 'copies')}${r.skipped ? ` (${r.skipped} already here)` : ''}. The copies are unchanged.${ignored}${r.pdfa ? ` ${claimNote(r.pdfa, 'The new file')}` : ''}`
    if (d.path) {
      const target = await outputPath(d.path, (p) => window.press.files.exists(p), 'with notes')
      await window.press.pdf.save(target, r.bytes)
      await openPdf(target)
      notify('ok', `${said} Saved as ${target.split(/[\\/]/).pop()}.`)
    } else {
      await openNewPdf(`${d.name.replace(/\.pdf$/i, '')} (with notes).pdf`, r.bytes)
      notify('ok', `${said} Save the new PDF to keep it.`)
    }
  } catch (e) {
    notify('error', failure('Import notes', e))
  }
}

export const REVIEW_TOOLS: PdfTool[] = [
  { id: 'summarize-notes', band: 'Mark up', label: 'Summarize notes in a draft', icon: ListTree, run: (d) => void (d && summarize(d)) },
  { id: 'import-notes', band: 'Mark up', label: 'Import notes from copies', icon: MessageSquareReply, edits: true, run: (d) => void (d && importFromCopies(d)) },
  { id: 'compare-pdfs', band: 'Convert', label: 'Compare PDFs', icon: GitCompareArrows, needsDoc: false, run: () => void openComparePdfs() }
]
