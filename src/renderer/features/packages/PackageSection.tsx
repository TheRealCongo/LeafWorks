import { Package } from 'lucide-react'
import { exportPackage, usePackageOptions } from './index'

/** Proof › Export, below the PDF: one .leafworks file with the document, its figures and its review notes. */
export function PackageSection({ docId, saved }: { docId: string; saved: boolean }): JSX.Element {
  const leaveOutReview = usePackageOptions((s) => s.leaveOutReview)
  return (
    <div className="package-section" data-export-package-section>
      <div className="section-head">Package</div>
      <p className="hint">One .leafworks file with the document, its figures and its review notes, to send to someone.</p>
      <div className="chip-group" role="group" aria-label="Package options">
        <button
          type="button"
          className={leaveOutReview ? 'chip lit' : 'chip'}
          aria-pressed={leaveOutReview}
          data-export-opt="leave-out-review"
          title="The package then has no threads and no suggestions. Yours stay in the document's review file."
          onClick={() => usePackageOptions.setState({ leaveOutReview: !leaveOutReview })}
        >
          Leave out review threads
        </button>
      </div>
      {!saved && <p className="hint">Save the document first: the package holds the saved document and the figures beside it.</p>}
      <button type="button" className="btn" data-export-package disabled={!saved} title="Export package" onClick={() => void exportPackage(docId)}>
        <Package />
        Export package
      </button>
    </div>
  )
}
