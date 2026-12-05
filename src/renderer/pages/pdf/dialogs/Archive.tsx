// Save as PDF/A (archive): checks the open PDF (with its marks and typed values written in) and lists what a
// conversion will fix and what stops it, then writes "<name> (PDF-A).pdf" as a copy. PDF/A-2b by default; 2u only
// when every font maps to Unicode. The copy is never encrypted and never written over the original.
import { useEffect, useState } from 'react'
import { checkPdfA, convertToPdfA, type PdfAItem, type PdfALevel, type PdfAReport } from '@shared/pdf/pdfaConvert'
import { flattenForm } from '@shared/pdf/forms'
import { Modal } from '../../../ui/dialogs'
import { notify } from '../../../store/notices'
import { runWithProgress } from '../../../store/progress'
import { bakedBytes, suggestName, type PdfDoc } from '../../../store/pdfs'
import { baseName, reportError, Row } from './common'
import { closeDialog } from './dialogStore'

const nameOf = (path: string): string => path.split(/[\\/]/).pop() || path

function Items({ items, hook }: { items: PdfAItem[]; hook: 'fix' | 'blocker' }): JSX.Element {
  return (
    <ul className={`pdfa-list ${hook}`}>
      {items.map((i, n) => (
        <li key={n} {...{ [`data-pdfa-${hook}`]: '' }}>
          {i.what}
          {i.where && <span className="hint"> {i.where}</span>}
        </li>
      ))}
    </ul>
  )
}

export function ArchiveDialog({ d }: { d: PdfDoc }): JSX.Element {
  const [check, setCheck] = useState<{ bytes: Uint8Array; report: PdfAReport } | null>(null)
  const [level, setLevel] = useState<PdfALevel>('2b')

  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const baked = await bakedBytes(d.id)
        if (!baked) {
          if (live) closeDialog()
          return
        }
        // The copy is what Save would write: fields drawn in when the file is set to flatten them.
        const result = await runWithProgress('Checking the file for PDF/A', async () => {
          const bytes = d.flatten && d.fields > 0 ? await flattenForm(baked) : baked
          return { bytes, report: await checkPdfA(bytes) }
        })
        if (live) setCheck(result)
      } catch (e) {
        if (!live) return
        reportError('LeafWorks could not check the file', e)
        closeDialog()
      }
    })()
    return () => {
      live = false
    }
    // The check runs once, on the file as it was when the dialog opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const report = check?.report
  const blocked = !report || report.blockers.length > 0
  const run = async (): Promise<void> => {
    if (!check || blocked) return
    const suggested = d.path ? await suggestName(d, 'PDF-A') : `${baseName(d.name)} (PDF-A).pdf`
    const target = await window.press.pdf.pickSave(suggested)
    if (!target) return
    if (d.path && target.toLowerCase() === d.path.toLowerCase()) {
      notify('warn', 'Save as PDF/A writes a copy and never replaces the original. Pick another name.')
      return
    }
    closeDialog()
    try {
      const out = await runWithProgress(`Saving ${nameOf(target)} as PDF/A`, async () => {
        const r = await convertToPdfA(check.bytes, { level: level === '2u' && check.report.unicodeOk ? '2u' : '2b' })
        await window.press.pdf.save(target, r.bytes)
        return r
      })
      notify('ok', `Saved ${nameOf(target)} as PDF/A-${out.level}.`)
    } catch (e) {
      reportError(`LeafWorks couldn't save ${nameOf(target)}`, e)
    }
  }

  return (
    <Modal
      title="Save as PDF/A (archive)"
      wide
      onClose={closeDialog}
      actions={
        <>
          <button type="button" className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-dialog-ok data-pdfa-convert disabled={blocked} onClick={() => void run()}>
            Convert
          </button>
        </>
      }
    >
      <p className="hint">Writes a copy that meets PDF/A-2, the standard for keeping files readable for years. The open file is not changed.</p>
      {!report ? (
        <p className="hint" data-pdfa-checking>
          Checking the file...
        </p>
      ) : (
        <div data-pdfa-report>
          {report.blockers.length > 0 && (
            <>
              <h4 className="pdfa-head">Can&apos;t fix</h4>
              <Items items={report.blockers} hook="blocker" />
              <p className="hint">These stop the file from becoming PDF/A, so it can&apos;t be converted.</p>
            </>
          )}
          <h4 className="pdfa-head">Will fix</h4>
          {report.fixes.length > 0 ? <Items items={report.fixes} hook="fix" /> : <p className="hint" data-pdfa-nothing>Nothing needs fixing. The copy gets the PDF/A description, a colour profile and an ID.</p>}
          <Row label="Level" hint={report.unicodeOk ? undefined : "PDF/A-2u needs every font to say which characters it draws, and some fonts in this file don't."}>
            <select className="field" value={level} data-pdfa-level disabled={blocked} onChange={(e) => setLevel(e.target.value as PdfALevel)}>
              <option value="2b">PDF/A-2b (looks the same in years to come)</option>
              <option value="2u" disabled={!report.unicodeOk}>
                PDF/A-2u (also keeps the text searchable)
              </option>
            </select>
          </Row>
          {d.signed && (
            <p className="pdfa-warn" data-pdfa-signed>
              This PDF is signed. The PDF/A copy won&apos;t keep a valid signature, because converting changes the file. The original keeps it.
            </p>
          )}
          {d.protect && <p className="hint" data-pdfa-nopassword>The copy has no password, because PDF/A files can&apos;t be encrypted.</p>}
        </div>
      )}
    </Modal>
  )
}
