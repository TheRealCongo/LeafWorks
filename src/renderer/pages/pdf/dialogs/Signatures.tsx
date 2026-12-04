// The Signatures panel: each certificate signature in the open PDF, checked offline against the root certificates
// Windows trusts (src/main/sigCheck.ts). From here the signed version can be opened, and a signer's certificate saved
// so it can be added to Windows' trusted certificates.
import { useEffect, useState } from 'react'
import type { SignatureCheck } from '@shared/api'
import { Modal } from '../../../ui/dialogs'
import { notify } from '../../../store/notices'
import { openNewPdf, type PdfDoc } from '../../../store/pdfs'
import { closeDialog } from './dialogStore'
import { baseName, reportError } from './common'

/** The file the checks are about: the bytes on disk, or the open bytes for a PDF not saved yet. */
const fileBytes = (d: PdfDoc): Uint8Array => d.saved ?? d.bytes

const cache = new WeakMap<Uint8Array, Promise<SignatureCheck[]>>()

/** The signature checks for these bytes, worked out once per file version. */
export function signatureChecks(bytes: Uint8Array): Promise<SignatureCheck[]> {
  let p = cache.get(bytes)
  if (!p) {
    p = window.press.pdf.checkSignatures(bytes)
    cache.set(bytes, p)
    p.catch(() => cache.delete(bytes))
  }
  return p
}

/** The checks for a signed PDF, or null while they run (and for an unsigned one). */
export function useSignatureChecks(d: PdfDoc): SignatureCheck[] | null {
  const bytes = fileBytes(d)
  const [state, setState] = useState<{ bytes: Uint8Array; list: SignatureCheck[] } | null>(null)
  useEffect(() => {
    if (!d.signed) return
    let live = true
    signatureChecks(bytes)
      .then((list) => live && setState({ bytes, list }))
      .catch(() => live && setState({ bytes, list: [] }))
    return () => {
      live = false
    }
  }, [bytes, d.signed])
  return state && state.bytes === bytes ? state.list : null
}

export type SigState = 'valid' | 'unconfirmed' | 'invalid' | 'unknown'

export function sigState(c: SignatureCheck): SigState {
  if (c.integrity === 'broken') return 'invalid'
  if (c.integrity === 'unsupported') return 'unknown'
  return c.identity === 'trusted' && c.validAtSigning !== false ? 'valid' : 'unconfirmed'
}

const STATE_LABEL: Record<SigState, string> = {
  valid: 'Valid',
  unconfirmed: "Unchanged, but who signed isn't confirmed",
  invalid: 'Not valid',
  unknown: "Can't be checked"
}

/** One line for the banner over a signed PDF. */
export function signatureSummary(list: SignatureCheck[]): { state: SigState; text: string } {
  const names = [...new Set(list.map((c) => c.signer || 'an unnamed signer'))].join(', ')
  const states = list.map(sigState)
  const later = list.some((c) => c.laterChanges && c.integrity === 'intact') ? ' More was saved into the file after it was signed.' : ''
  const bad = states.filter((s) => s === 'invalid').length
  if (bad) return { state: 'invalid', text: `Signed by ${names}. ${list.length === 1 ? 'The signature is' : `${bad} of ${list.length} signatures are`} not valid: the file was changed after signing, or the signature doesn't match.` }
  if (states.includes('unknown')) return { state: 'unknown', text: `Signed by ${names}. LeafWorks can't check this kind of signature.` }
  if (states.includes('unconfirmed')) return { state: 'unconfirmed', text: `Signed by ${names}. The signed file is unchanged, but who signed isn't confirmed: the certificate isn't one Windows trusts.${later}` }
  return { state: 'valid', text: `Signed by ${names}. ${list.length === 1 ? 'The signature is' : 'All signatures are'} valid.${later}` }
}

const when = (iso: string | null): string => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'not given')
const day = (iso: string | null): string => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '?')

export function SignaturesDialog({ d }: { d: PdfDoc }): JSX.Element {
  const bytes = fileBytes(d)
  const [list, setList] = useState<SignatureCheck[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    signatureChecks(bytes)
      .then((l) => live && setList(l))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      live = false
    }
  }, [bytes])

  const openSigned = async (c: SignatureCheck): Promise<void> => {
    try {
      await openNewPdf(`${baseName(d.name)} (signed version).pdf`, bytes.slice(0, c.signedLength))
      closeDialog()
    } catch (e) {
      reportError('Opening the signed version', e)
    }
  }
  const saveCert = async (c: SignatureCheck): Promise<void> => {
    if (!c.certificate) return
    try {
      const path = await window.press.pdf.saveDataFile(c.certificate, c.signer || 'certificate', 'cer')
      if (path) notify('ok', `Saved ${path}. To trust this signer on this PC, open the file, choose Install Certificate, and put it in Trusted Root Certification Authorities. Only do that for someone you know.`)
    } catch (e) {
      reportError('Saving the certificate', e)
    }
  }

  return (
    <Modal
      title="Signatures"
      wide
      onClose={closeDialog}
      actions={
        <button type="button" className="btn primary" data-dialog-ok onClick={closeDialog}>
          Close
        </button>
      }
    >
      <div className="sig-list" data-signatures>
        {error && <p className="banner warn">The signatures couldn't be checked: {error}</p>}
        {!error && !list && <p className="hint">Checking the signatures...</p>}
        {list && list.length === 0 && <p className="hint">This file has a signature field, but nothing is signed in it.</p>}
        {list?.map((c) => {
          const s = sigState(c)
          return (
            <section key={c.field} className={`sig-card ${s}`} data-sig={c.field} data-sig-state={s}>
              <header>
                <strong>{c.signer || 'Unnamed signer'}</strong>
                <span className="sig-state">{STATE_LABEL[s]}</span>
              </header>
              <dl>
                <dt>Signed</dt>
                <dd>{when(c.signedAt)}</dd>
                {c.reason && (
                  <>
                    <dt>Reason</dt>
                    <dd>{c.reason}</dd>
                  </>
                )}
                {c.location && (
                  <>
                    <dt>Location</dt>
                    <dd>{c.location}</dd>
                  </>
                )}
                {c.issuer && (
                  <>
                    <dt>Certificate</dt>
                    <dd>
                      Issued by {c.issuer}, valid {day(c.validFrom)} to {day(c.validTo)}
                    </dd>
                  </>
                )}
                <dt>Field</dt>
                <dd>{c.field}</dd>
              </dl>
              <ul>
                {c.detail.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
              <div className="sig-actions">
                {c.laterChanges && c.integrity === 'intact' && (
                  <button type="button" className="btn" data-sig-open-signed onClick={() => void openSigned(c)}>
                    Open the signed version
                  </button>
                )}
                {c.certificate && (
                  <button type="button" className="btn" data-sig-save-cert onClick={() => void saveCert(c)}>
                    Save the certificate
                  </button>
                )}
              </div>
            </section>
          )
        })}
      </div>
    </Modal>
  )
}
