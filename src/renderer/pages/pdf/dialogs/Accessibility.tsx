// Accessibility check: the results of src/shared/pdf/accessibility.ts, with Fix for the title, the language and the
// tab order. A fix is a change to the file like any other (one undo step); the list checks again after it.
import { useEffect, useState } from 'react'
import { checkAccessibility, fixAccessibility, type AccessCheck } from '@shared/pdf/accessibility'
import { Modal, promptText } from '../../../ui/dialogs'
import { transform, type PdfDoc } from '../../../store/pdfs'
import { closeDialog } from './dialogStore'
import { baseName, reportError } from './common'

const STATUS: Record<AccessCheck['status'], string> = { passed: 'Passed', failed: 'Failed', manual: 'Check by hand' }

export function AccessibilityDialog({ d }: { d: PdfDoc }): JSX.Element {
  const [checks, setChecks] = useState<AccessCheck[] | null>(null)
  useEffect(() => {
    let live = true
    checkAccessibility(d.bytes)
      .then((c) => live && setChecks(c))
      .catch((e: unknown) => {
        reportError('Checking accessibility', e)
        if (live) setChecks([])
      })
    return () => {
      live = false
    }
  }, [d.bytes])

  const fix = async (c: AccessCheck): Promise<void> => {
    let change: Parameters<typeof fixAccessibility>[1] | null = null
    if (c.fix === 'title') {
      const t = await promptText('Title', 'The title readers and screen readers show for this document.', c.detail.match(/^"(.*)" is set/)?.[1] ?? baseName(d.name), { confirmLabel: 'Set title' })
      if (t) change = { title: t }
    } else if (c.fix === 'language') {
      const l = await promptText('Language', 'A language code, such as en-US, en-GB, fr-FR or de-DE.', navigator.language || 'en-US', { confirmLabel: 'Set language' })
      if (l) change = { language: l }
    } else if (c.fix === 'tabs') change = { tabs: true }
    if (change) await transform(d.id, 'Fixing accessibility', (b) => fixAccessibility(b, change), { cancellable: false })
  }
  const failed = checks?.filter((c) => c.status === 'failed').length ?? 0
  const locked = !!d.locked

  return (
    <Modal
      title="Accessibility check"
      wide
      onClose={closeDialog}
      actions={
        <button type="button" className="btn primary" data-dialog-ok onClick={closeDialog}>
          Close
        </button>
      }
    >
      {!checks ? (
        <p className="hint">Checking...</p>
      ) : (
        <>
          <p className="summary" data-access-summary>
            {failed ? `${failed} check${failed === 1 ? '' : 's'} failed.` : 'No check failed.'} {checks.filter((c) => c.status === 'manual').length} need a person to check.
          </p>
          <ul className="access-list" data-access>
            {checks.map((c) => (
              <li key={c.id} className={c.status} data-access-check={c.id} data-access-status={c.status}>
                <span className="state">{STATUS[c.status]}</span>
                <span className="acc-body">
                  <strong>{c.label}</strong>
                  <span className="hint">{c.detail}</span>
                </span>
                {c.fix && c.status === 'failed' && (
                  <button type="button" className="btn sm" disabled={locked} data-access-fix={c.fix} onClick={() => void fix(c)}>
                    Fix
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  )
}
