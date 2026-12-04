// Tools dialogs for Convert: export pages as pictures or the text, and print.
import { useState } from 'react'
import { extractText } from '@shared/pdf/text'
import { openWithPdfJs } from '@shared/pdf/pdfjs'
import { exportImagesLine, textLine } from '@shared/pdf/cliLine'
import { formatPageRanges, parsePageRanges } from '@shared/pdf/pageRanges'
import { flattenForm } from '@shared/pdf/forms'
import { Modal } from '../../../ui/dialogs'
import { notify } from '../../../store/notices'
import { Cancelled, runWithProgress } from '../../../store/progress'
import { bakedBytes, type PdfDoc } from '../../../store/pdfs'
import { drawPage } from '../renderPage'
import { targetPages } from '../pageActions'
import { baseName, cleanRange, CopyCommand, reportError, Row } from './common'
import { closeDialog } from './dialogStore'

const dirOf = (p: string): string => p.replace(/[\\/][^\\/]*$/, '')

/** Where an export goes: beside the PDF when it is saved, else a folder the user picks. */
async function exportFolder(d: PdfDoc): Promise<string | null> {
  return d.path ? dirOf(d.path) : window.press.pdf.pickFolder('Save the files in')
}

export function ExportDialog({ d }: { d: PdfDoc }): JSX.Element {
  const [what, setWhat] = useState<'png' | 'text'>('png')
  const [pages, setPages] = useState(formatPageRanges(targetPages(d)))
  const [dpi, setDpi] = useState(150)

  const run = async (): Promise<void> => {
    const bytes = await bakedBytes(d.id)
    if (!bytes) return
    const dir = await exportFolder(d)
    if (!dir) return
    const base = baseName(d.name)
    closeDialog()
    try {
      const written = await runWithProgress(
        what === 'png' ? 'Exporting pictures' : 'Exporting text',
        async (signal) => {
          if (what === 'text') {
            const all = await extractText(bytes, { password: d.password })
            if (signal.aborted) throw new Cancelled()
            const text = all.map((p) => p.text).join('\n\n')
            return window.press.pdf.writeFiles(dir, [{ name: `${base}.txt`, bytes: new TextEncoder().encode(text) }])
          }
          const list = parsePageRanges(cleanRange(pages), d.pages)
          const doc = await openWithPdfJs(bytes, { password: d.password })
          try {
            const files: { name: string; bytes: Uint8Array }[] = []
            for (const n of list) {
              if (signal.aborted) throw new Cancelled()
              files.push({ name: `${base} (page ${n}).png`, bytes: (await drawPage(doc, n - 1, { dpi, annotations: true })).png })
            }
            return window.press.pdf.writeFiles(dir, files)
          } finally {
            await doc.loadingTask.destroy().catch(() => undefined)
          }
        },
        { cancellable: true }
      )
      notify('ok', `Saved ${written.length} file${written.length === 1 ? '' : 's'} in ${dir.split(/[\\/]/).pop()}.`)
    } catch (e) {
      if (e instanceof Cancelled) notify('info', 'Export cancelled. Nothing was written.')
      else reportError('LeafWorks could not export', e)
    }
  }
  const command = (): string => {
    const input = d.path ?? d.name
    return what === 'text' ? textLine(input, `${baseName(d.name)}.txt`) : exportImagesLine(input, formatPageRanges(parsePageRanges(cleanRange(pages), d.pages)), dpi, 'Pictures')
  }
  return (
    <Modal
      title="Export"
      onClose={closeDialog}
      actions={
        <>
          <CopyCommand line={command} />
          <button type="button" className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-dialog-ok onClick={() => void run()}>
            Export
          </button>
        </>
      }
    >
      <Row label="Export">
        <select className="field" value={what} onChange={(e) => setWhat(e.target.value as 'png' | 'text')} data-export-what>
          <option value="png">Pages as pictures (PNG)</option>
          <option value="text">All the text (.txt)</option>
        </select>
      </Row>
      {what === 'png' && (
        <>
          <Row label="Pages">
            <input className="field" value={pages} onChange={(e) => setPages(e.target.value)} />
          </Row>
          <Row label={`Resolution: ${dpi} dpi`}>
            <input type="range" min={72} max={300} step={6} value={dpi} onChange={(e) => setDpi(Number(e.target.value))} />
          </Row>
        </>
      )}
      <p className="hint">{d.path ? 'The files go beside the PDF.' : 'You pick the folder next.'} No file is replaced.</p>
    </Modal>
  )
}

type Which = 'all' | 'current' | 'list'

export function PrintDialog({ d }: { d: PdfDoc }): JSX.Element {
  const [which, setWhich] = useState<Which>('all')
  const [list, setList] = useState(formatPageRanges(targetPages(d)))
  const [marks, setMarks] = useState(true)
  const [sharp, setSharp] = useState(false)
  const run = async (): Promise<void> => {
    let pages: number[]
    try {
      pages = which === 'all' ? Array.from({ length: d.pages }, (_, i) => i + 1) : which === 'current' ? [d.page] : parsePageRanges(cleanRange(list), d.pages)
    } catch (e) {
      reportError('Print', e)
      return
    }
    const bytes = await bakedBytes(d.id)
    if (!bytes) return
    closeDialog()
    try {
      const result = await runWithProgress(
        'Preparing to print',
        async (signal) => {
          // Document only still prints what was typed into the form: the fields are drawn into a copy first.
          const source = !marks && d.fields > 0 ? await flattenForm(bytes).catch(() => bytes) : bytes
          const doc = await openWithPdfJs(source, { password: d.password })
          try {
            const out = []
            for (const n of pages) {
              if (signal.aborted) throw new Cancelled()
              const r = await drawPage(doc, n - 1, { dpi: sharp ? 400 : 200, annotations: marks })
              out.push({ png: r.png, width: r.widthPt, height: r.heightPt })
            }
            return window.press.pdf.print(out, d.name)
          } finally {
            await doc.loadingTask.destroy().catch(() => undefined)
          }
        },
        { cancellable: true }
      )
      if (result.dryRun) notify('info', `Test run: ${result.pages} page${result.pages === 1 ? '' : 's'} prepared; no print dialog was opened.`)
      else if (!result.printed && result.reason) notify('warn', result.reason)
    } catch (e) {
      if (e instanceof Cancelled) notify('info', 'Print cancelled.')
      else reportError('LeafWorks could not print', e)
    }
  }
  return (
    <Modal
      title="Print"
      onClose={closeDialog}
      actions={
        <>
          <button type="button" className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-dialog-ok onClick={() => void run()}>
            Print...
          </button>
        </>
      }
    >
      <Row label="Pages">
        <select className="field" value={which} onChange={(e) => setWhich(e.target.value as Which)} data-print-which>
          <option value="all">All {d.pages} pages</option>
          <option value="current">Current page ({d.page})</option>
          <option value="list">A list of pages</option>
        </select>
      </Row>
      {which === 'list' && (
        <Row label="Pages to print" hint="For example 3, 4-6.">
          <input className="field" value={list} onChange={(e) => setList(e.target.value)} />
        </Row>
      )}
      <Row label="Include">
        <select className="field" value={marks ? 'marks' : 'doc'} onChange={(e) => setMarks(e.target.value === 'marks')}>
          <option value="marks">Notes and marks</option>
          <option value="doc">Document only</option>
        </select>
      </Row>
      <Row label="Quality" hint={sharp ? 'Twice the detail: small text and thin lines print crisp. Takes longer and needs more memory for many pages.' : undefined}>
        <select className="field" value={sharp ? 'sharp' : 'standard'} data-print-quality onChange={(e) => setSharp(e.target.value === 'sharp')}>
          <option value="standard">Standard (200 dpi)</option>
          <option value="sharp">Sharp (400 dpi)</option>
        </select>
      </Row>
      <p className="hint">Pages are printed as pictures, so the printed text can't be selected.</p>
    </Modal>
  )
}
