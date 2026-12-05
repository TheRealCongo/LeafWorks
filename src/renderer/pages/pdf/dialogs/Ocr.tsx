// Recognize text (OCR): which pages to read. Pages that already have text are left alone unless asked, so a page's
// text isn't doubled. English only, read on this PC.
import { useState } from 'react'
import { formatPageRanges, parsePageRanges } from '@shared/pdf/pageRanges'
import { Modal } from '../../../ui/dialogs'
import type { PdfDoc } from '../../../store/pdfs'
import { closeDialog } from './dialogStore'
import { cleanRange, reportError, Row } from './common'

type Which = 'notext' | 'all' | 'list'

export function OcrDialog({ d }: { d: PdfDoc }): JSX.Element {
  const scans = d.noText
  const [which, setWhich] = useState<Which>(scans.length > 0 ? 'notext' : 'all')
  const [list, setList] = useState(formatPageRanges(scans.length > 0 ? scans : [1]))
  const run = (): void => {
    let pages: number[]
    try {
      pages = which === 'notext' ? scans : which === 'all' ? Array.from({ length: d.pages }, (_, i) => i + 1) : parsePageRanges(cleanRange(list), d.pages)
    } catch (e) {
      reportError('Recognize text', e)
      return
    }
    if (pages.length === 0) return
    closeDialog()
    // Loaded on first use, so the recognizer adds nothing to opening the app or a PDF.
    void import('../ocr').then((m) => m.recognizeText(d, pages)).catch((e: unknown) => reportError('Recognize text', e))
  }
  return (
    <Modal
      title="Recognize text"
      onClose={closeDialog}
      actions={
        <>
          <button type="button" className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-dialog-ok data-ocr-run onClick={run}>
            Recognize
          </button>
        </>
      }
    >
      <p className="hint">Reads the words in scanned pages and adds them as hidden text, so Find, copy and search see them. The page looks the same.</p>
      <Row label="Pages">
        <select className="field" value={which} data-ocr-pages onChange={(e) => setWhich(e.target.value as Which)}>
          <option value="notext" disabled={scans.length === 0}>
            {scans.length > 0 ? `Pages without text (${formatPageRanges(scans)})` : 'Pages without text (none)'}
          </option>
          <option value="all">All pages, also those with some text</option>
          <option value="list">These pages</option>
        </select>
      </Row>
      {which === 'list' && (
        <Row label="Page list" hint="For example 1-3, 7.">
          <input className="field" value={list} data-ocr-list onChange={(e) => setList(e.target.value)} />
        </Row>
      )}
      <p className="hint" data-ocr-language>
        Language: English. Recognizing runs on this PC; nothing is sent anywhere.
      </p>
    </Modal>
  )
}
