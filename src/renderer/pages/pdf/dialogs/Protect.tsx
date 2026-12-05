// Tools dialogs for Protect: apply redactions, remove hidden information, page marks and properties.
import { useEffect, useRef, useState } from 'react'
import { applyRedactions, type PageWay, type RenderPage } from '@shared/pdf/redact'
import { readRedactionMarks } from '@shared/pdf/annotate'
import { openWithPdfJs } from '@shared/pdf/pdfjs'
import { outputPath } from '@shared/pdf/outName'
import { sanitizeLine, stampLine } from '@shared/pdf/cliLine'
import { inspectHidden, sanitize, SANITIZE_DEFAULTS, type HiddenInfo, type SanitizeOptions } from '@shared/pdf/sanitize'
import { stampFiles, stampPdf, type PageMarks } from '@shared/pdf/stamp'
import { extract } from '@shared/pdf/pageOps'
import { claimNote, keepPdfA, REMOVED_OUTCOME, type ClaimOutcome } from '@shared/pdf/pdfaConvert'
import { readProperties, writeProperties, type Layout, type PdfProperties } from '@shared/pdf/properties'
import { Modal } from '../../../ui/dialogs'
import { Toggle } from '../../../ui/Toggle'
import { notify } from '../../../store/notices'
import { Cancelled, runWithProgress } from '../../../store/progress'
import { archiveLocked, bakedBytes, openPdf, transform, usePdfs, type PdfDoc } from '../../../store/pdfs'
import { setPage } from '../../../store/pages'
import { usePdfUi } from '../../../store/pdfUi'
import { drawPage } from '../renderPage'
import { closeDialog } from './dialogStore'
import { baseName, CopyCommand, reportError, Row, testDelay } from './common'

// ---------------------------------------------------------------- the checklist

const LABELS: { key: keyof SanitizeOptions; label: string; count: (h: HiddenInfo) => string }[] = [
  { key: 'info', label: 'Document information (title, author, keywords) and metadata', count: (h) => (h.info || h.xmp ? 'present' : 'none') },
  { key: 'attachments', label: 'Attached files', count: (h) => String(h.attachments) },
  { key: 'scripts', label: 'Scripts and actions', count: (h) => String(h.scripts) },
  { key: 'annotations', label: 'Notes, highlights and other markup', count: (h) => String(h.annotations) },
  { key: 'forms', label: 'Values typed into form fields', count: (h) => String(h.formValues) },
  { key: 'outline', label: 'Outline (bookmarks)', count: (h) => String(h.outline) }
]

function Checklist({ opts, onChange, hidden }: { opts: Required<SanitizeOptions>; onChange: (o: Required<SanitizeOptions>) => void; hidden: HiddenInfo | null }): JSX.Element {
  return (
    <div className="checklist" data-sanitize-list>
      {LABELS.map((l) => (
        <Toggle key={l.key} label={`${l.label}${hidden ? ` (${l.count(hidden)})` : ''}`} on={opts[l.key]} onChange={(on) => onChange({ ...opts, [l.key]: on })} />
      ))}
    </div>
  )
}

function useHidden(d: PdfDoc): HiddenInfo | null {
  const [h, setH] = useState<HiddenInfo | null>(null)
  useEffect(() => {
    let live = true
    void bakedBytes(d.id).then((b) => b && inspectHidden(b)).then((x) => live && x && setH(x)).catch(() => undefined)
    return () => {
      live = false
    }
  }, [d.id])
  return h
}

// ---------------------------------------------------------------- sanitize

export function SanitizeDialog({ d }: { d: PdfDoc }): JSX.Element {
  const hidden = useHidden(d)
  const [opts, setOpts] = useState<Required<SanitizeOptions>>({ ...SANITIZE_DEFAULTS })
  const run = async (): Promise<void> => {
    const ok = await transform(d.id, 'Removing hidden information', (b) => sanitize(b, opts))
    if (ok) {
      notify('ok', 'Hidden information removed. Save the PDF to keep the change.')
      closeDialog()
    }
  }
  return (
    <Modal
      title="Remove hidden information"
      onClose={closeDialog}
      actions={
        <>
          <CopyCommand line={() => sanitizeLine(d.path ?? d.name, `${baseName(d.name)} (edited).pdf`, opts)} />
          <button type="button" className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-dialog-ok onClick={() => void run()}>
            Remove
          </button>
        </>
      }
    >
      <p>Choose what to take out of this PDF. The pages and their text stay.</p>
      <Checklist opts={opts} onChange={setOpts} hidden={hidden} />
    </Modal>
  )
}

// ---------------------------------------------------------------- apply redactions

/** The one sentence said before redactions are applied: what the rebuilt file does not keep. */
export const REDACT_LOSS =
  'The redacted copy is a new file, so it does not keep the outline, named destinations, page labels or tagged structure, and form fields on the pages you keep can no longer be filled in.'

/** One sentence on how the marked pages went, for the toast after Apply redactions. */
export function redactSummary(pages: PageWay[]): string {
  const pictures = pages.filter((p) => p.way === 'picture').length
  const kept = pages.length - pictures
  const n = (k: number, one: string, many: string): string => `${k} ${k === 1 ? one : many}`
  if (pictures === 0) return kept === 1 ? 'The marked page kept its other text.' : 'Every marked page kept its other text.'
  if (kept === 0) return `${n(pictures, 'marked page became a picture', 'marked pages became pictures')}; the Redact tab says why.`
  return `${n(kept, 'marked page kept its other text', 'marked pages kept their other text')} and ${n(pictures, 'became a picture', 'became pictures')}; the Redact tab says why.`
}

export function RedactDialog({ d }: { d: PdfDoc }): JSX.Element {
  const hidden = useHidden(d)
  const [opts, setOpts] = useState<Required<SanitizeOptions>>({ ...SANITIZE_DEFAULTS })
  const [target, setTarget] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    started.current = true
    if (d.path) void outputPath(d.path, (p) => window.press.files.exists(p), 'redacted').then(setTarget)
  }, [d.path])

  const choose = async (): Promise<void> => {
    const suggested = d.path ? await outputPath(d.path, (p) => window.press.files.exists(p), 'redacted') : `${baseName(d.name)} (redacted).pdf`
    const p = await window.press.pdf.pickSave(suggested)
    if (p) setTarget(p)
  }

  const run = async (): Promise<void> => {
    let path = target
    if (!path) {
      await choose()
      return
    }
    setBusy(true)
    try {
      const bytes = await bakedBytes(d.id)
      if (!bytes) return
      const marks = await readRedactionMarks(bytes)
      if (marks.length === 0) {
        notify('warn', 'There are no redaction marks to apply.')
        return
      }
      closeDialog()
      const out = await runWithProgress(
        'Applying redactions',
        async (signal) => {
          await testDelay(signal)
          if (signal.aborted) throw new Cancelled()
          const doc = await openWithPdfJs(bytes, { password: d.password })
          try {
            const render: RenderPage = async (index, boxes) => {
              if (signal.aborted) throw new Cancelled()
              const r = await drawPage(doc, index, { dpi: 300, annotations: false, black: boxes })
              return { png: r.png, widthPx: r.widthPx, heightPx: r.heightPx }
            }
            const redacted = await applyRedactions(bytes, marks, render, { removeInfo: opts.info })
            if (signal.aborted) throw new Cancelled()
            let clean = await sanitize(redacted.bytes, opts)
            // The redacted copy of a PDF/A file comes without its claim. It is made PDF/A again, unless the document
            // information (and the claim with it) was removed on purpose.
            let pdfa: ClaimOutcome | null = null
            if (d.archive && opts.info) pdfa = REMOVED_OUTCOME
            else if (d.archive) {
              const k = await keepPdfA(clean, d.archive)
              clean = k.bytes
              pdfa = k.kept ? { kept: true, level: k.level } : { kept: false, why: k.why }
            }
            return { bytes: clean, pages: redacted.pages, pdfa }
          } finally {
            await doc.loadingTask.destroy().catch(() => undefined)
          }
        },
        { cancellable: true }
      )
      await window.press.pdf.save(path, out.bytes)
      path = path as string
      const id = await openPdf(path)
      if (id) {
        usePdfUi.setState((s) => ({ redactReport: { ...s.redactReport, [id]: out.pages } }))
        setPage('pdf')
      }
      notify('ok', `Saved ${path.split(/[\\/]/).pop()} with the marked content removed. ${redactSummary(out.pages)} The original is unchanged.${out.pdfa ? ` ${claimNote(out.pdfa)}` : ''}`)
    } catch (e) {
      if (e instanceof Cancelled) notify('info', 'Redaction cancelled. No file was written.')
      else reportError('LeafWorks could not apply the redactions', e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title="Apply redactions"
      wide
      onClose={closeDialog}
      actions={
        <>
          <button type="button" className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button type="button" className="btn primary danger" disabled={busy} data-dialog-ok onClick={() => void run()}>
            Apply redactions
          </button>
        </>
      }
    >
      <p data-redact-warning>
        This removes the marked content for good. Marked pages keep the rest of their text; a page that can't be cleaned that way, such as one with a picture under a mark, becomes an image of itself.
      </p>
      <p data-redact-loss>{REDACT_LOSS}</p>
      <Row label="Save the redacted copy as">
        <span className="row">
          <input className="field" readOnly value={target ?? '(choose a file)'} data-redact-target style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={() => void choose()}>
            Change...
          </button>
        </span>
      </Row>
      <div className="band-title">Remove hidden information</div>
      <Checklist opts={opts} onChange={setOpts} hidden={hidden} />
    </Modal>
  )
}

// ---------------------------------------------------------------- page marks

interface MarksForm {
  headerL: string
  headerC: string
  headerR: string
  footerL: string
  footerC: string
  footerR: string
  watermark: string
  opacity: number
  numbering: boolean
  prefix: string
  digits: number
  start: number
  scope: 'this' | 'all'
}

const EMPTY: MarksForm = { headerL: '', headerC: '', headerR: '', footerL: '', footerC: '{page} of {pages}', footerR: '', watermark: '', opacity: 0.15, numbering: false, prefix: '', digits: 4, start: 1, scope: 'this' }

export function toMarks(f: MarksForm): PageMarks {
  const slots = (l: string, c: string, r: string): { left?: string; center?: string; right?: string } | undefined => {
    const s = { ...(l ? { left: l } : {}), ...(c ? { center: c } : {}), ...(r ? { right: r } : {}) }
    return Object.keys(s).length ? s : undefined
  }
  const header = slots(f.headerL, f.headerC, f.headerR)
  const footer = slots(f.footerL, f.footerC, f.footerR)
  return {
    ...(header ? { header } : {}),
    ...(footer ? { footer } : {}),
    ...(f.watermark.trim() ? { watermark: { text: f.watermark.trim(), opacity: f.opacity } } : {}),
    ...(f.numbering ? { numbering: { prefix: f.prefix, digits: f.digits, start: f.start } } : {})
  }
}

export function PageMarksDialog({ d }: { d: PdfDoc }): JSX.Element {
  const docs = usePdfs((s) => s.docs)
  const [f, setF] = useState<MarksForm>(EMPTY)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [previewErr, setPreviewErr] = useState('')
  const set = <K extends keyof MarksForm>(k: K, v: MarksForm[K]): void => setF((cur) => ({ ...cur, [k]: v }))
  const marks = toMarks(f)
  const has = !!(marks.header || marks.footer || marks.watermark)
  const others = docs.filter((x) => !x.locked)

  // A preview of the page being read, redrawn a moment after each change.
  useEffect(() => {
    if (!has) {
      const c = canvas.current
      c?.getContext('2d')?.clearRect(0, 0, c.width, c.height)
      return
    }
    let live = true
    const t = window.setTimeout(() => {
      void (async () => {
        try {
          const bytes = await bakedBytes(d.id)
          if (!bytes || !live) return
          const one = await extract(bytes, d.page)
          const stamped = await stampPdf(one, marks, { firstNumber: (marks.numbering?.start ?? 1) + d.page - 1, file: d.name })
          const doc = await openWithPdfJs(stamped.bytes)
          try {
            const r = await drawPage(doc, 0, { dpi: 60, annotations: true })
            const c = canvas.current
            if (!c || !live) return
            const bmp = await createImageBitmap(new Blob([r.png as BlobPart]))
            c.width = bmp.width
            c.height = bmp.height
            c.getContext('2d')?.drawImage(bmp, 0, 0)
            bmp.close()
            setPreviewErr('')
          } finally {
            await doc.loadingTask.destroy().catch(() => undefined)
          }
        } catch (e) {
          if (live) setPreviewErr(e instanceof Error ? e.message : String(e))
        }
      })()
    }, 300)
    return () => {
      live = false
      window.clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(marks), d.id, d.page])

  const run = async (): Promise<void> => {
    if (!has) {
      notify('warn', 'Give a header, a footer or a watermark first.')
      return
    }
    try {
      closeDialog()
      if (f.scope === 'this') {
        await transform(d.id, 'Adding page marks', async (b) => (await stampPdf(b, marks, { file: d.name })).bytes)
        return
      }
      const files: { id: string; name: string; bytes: Uint8Array }[] = []
      for (const x of others) {
        const b = await bakedBytes(x.id)
        if (b) files.push({ id: x.id, name: x.name, bytes: b })
      }
      const out = await runWithProgress(
        'Adding page marks',
        async (signal) => {
          const r = await stampFiles(files, marks)
          if (signal.aborted) throw new Cancelled()
          return r
        },
        { cancellable: true }
      )
      for (let i = 0; i < files.length; i++) await transform(files[i].id, 'Adding page marks', async () => out[i], { cancellable: false })
    } catch (e) {
      if (e instanceof Cancelled) notify('info', 'Page marks cancelled. Nothing was changed.')
      else reportError('LeafWorks could not add the marks', e)
    }
  }

  const slot = (k: keyof MarksForm, label: string): JSX.Element => (
    <Row label={label}>
      <input className="field" value={f[k] as string} onChange={(e) => set(k, e.target.value as never)} />
    </Row>
  )
  return (
    <Modal
      title="Header, footer, watermark and numbers"
      wide
      onClose={closeDialog}
      actions={
        <>
          <CopyCommand
            line={() =>
              f.scope === 'all'
                ? stampLine(others.map((x) => x.path ?? x.name), 'Marked', marks)
                : stampLine([d.path ?? d.name], `${baseName(d.name)} (edited).pdf`, marks)
            }
          />
          <button type="button" className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-dialog-ok disabled={!has} onClick={() => void run()}>
            Add to the pages
          </button>
        </>
      }
    >
      <p className="hint">You can use {'{page}'}, {'{pages}'}, {'{date}'}, {'{file}'} and {'{number}'} in the text. The marks are drawn into the pages.</p>
      <div className="grid2">
        {slot('headerL', 'Header, left')}
        {slot('headerR', 'Header, right')}
        {slot('headerC', 'Header, centre')}
        {slot('footerC', 'Footer, centre')}
        {slot('footerL', 'Footer, left')}
        {slot('footerR', 'Footer, right')}
      </div>
      <Row label="Watermark (diagonal text)">
        <input className="field" value={f.watermark} onChange={(e) => set('watermark', e.target.value)} />
      </Row>
      <Row label={`Watermark strength: ${Math.round(f.opacity * 100)}%`}>
        <input type="range" min={0.05} max={0.6} step={0.05} value={f.opacity} onChange={(e) => set('opacity', Number(e.target.value))} />
      </Row>
      <Toggle label="Running number ({number})" on={f.numbering} onChange={(on) => set('numbering', on)} />
      {f.numbering && (
        <div className="grid2">
          <Row label="Prefix">
            <input className="field" value={f.prefix} onChange={(e) => set('prefix', e.target.value)} />
          </Row>
          <Row label="Digits">
            <input className="field num" inputMode="numeric" value={f.digits} onChange={(e) => set('digits', Math.min(10, Math.max(1, Number(e.target.value) || 1)))} />
          </Row>
          <Row label="Starts at">
            <input className="field num" inputMode="numeric" value={f.start} onChange={(e) => set('start', Math.max(0, Number(e.target.value) || 0))} />
          </Row>
        </div>
      )}
      {others.length > 1 && (
        <Row label="Apply to" hint="With all open PDFs the running number carries on from one file into the next, in tab order.">
          <select className="field" value={f.scope} onChange={(e) => set('scope', e.target.value as 'this' | 'all')}>
            <option value="this">This PDF</option>
            <option value="all">All {others.length} open PDFs</option>
          </select>
        </Row>
      )}
      <div className="preview-box" data-marks-preview>
        {has ? <canvas ref={canvas} /> : <span className="hint">The page shows here as you type.</span>}
        {previewErr && <span className="hint">{previewErr}</span>}
      </div>
    </Modal>
  )
}

// ---------------------------------------------------------------- properties

const PERMS: [number, string][] = [
  [0x04, 'Print'],
  [0x08, 'Change the document'],
  [0x10, 'Copy text and pictures'],
  [0x20, 'Add or change notes'],
  [0x100, 'Fill in form fields'],
  [0x200, 'Read aloud (accessibility)'],
  [0x400, 'Reorder and insert pages'],
  [0x800, 'Print in high quality']
]

export function PropertiesDialog({ d }: { d: PdfDoc }): JSX.Element {
  const [p, setP] = useState<PdfProperties | null>(null)
  const [perms, setPerms] = useState<Set<number> | null | undefined>(undefined)
  const [form, setForm] = useState({ title: '', author: '', subject: '', keywords: '', layout: '' as Layout | '', openPage: 1, showOutline: false })
  useEffect(() => {
    let live = true
    void bakedBytes(d.id).then(async (b) => {
      if (!b || !live) return
      const props = await readProperties(b).catch(() => null)
      if (props && live) {
        setP(props)
        setForm({ title: props.title, author: props.author, subject: props.subject, keywords: props.keywords, layout: props.layout ?? '', openPage: props.openPage, showOutline: props.showOutline })
      }
      const doc = await openWithPdfJs(b, { password: d.password }).catch(() => null)
      if (doc) {
        const flags = await doc.getPermissions().catch(() => null)
        if (live) setPerms(flags ? new Set(flags) : null)
        await doc.loadingTask.destroy().catch(() => undefined)
      }
    })
    return () => {
      live = false
    }
  }, [d.id, d.password])

  const save = async (): Promise<void> => {
    const ok = await transform(
      d.id,
      'Changing the properties',
      (b) => writeProperties(b, { title: form.title, author: form.author, subject: form.subject, keywords: form.keywords, layout: form.layout || null, openPage: form.openPage, showOutline: form.showOutline }),
      { cancellable: false }
    )
    if (ok) closeDialog()
  }
  const f = (k: 'title' | 'author' | 'subject' | 'keywords', label: string): JSX.Element => (
    <Row label={label}>
      <input className="field" value={form[k]} disabled={!!d.locked} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
    </Row>
  )
  return (
    <Modal
      title="Properties"
      wide
      onClose={closeDialog}
      actions={
        <>
          <button type="button" className="btn" onClick={closeDialog}>
            {d.locked ? 'Close' : 'Cancel'}
          </button>
          {!d.locked && (
            <button type="button" className="btn primary" data-dialog-ok onClick={() => void save()}>
              Save changes
            </button>
          )}
        </>
      }
    >
      <div className="band-title">Description</div>
      {f('title', 'Title')}
      {f('author', 'Author')}
      {f('subject', 'Subject')}
      {f('keywords', 'Keywords')}
      <div className="band-title">Security</div>
      <p className="hint" data-properties-security>
        {p ? `${p.pageCount} page${p.pageCount === 1 ? '' : 's'}. ` : ''}
        {p?.tagged ? 'Tagged for accessibility' : 'Not tagged for accessibility'}
        {p?.lang ? `, language ${p.lang}` : ', no language set'}.{p?.signed ? ' Signed.' : ''}
        {p?.standard ? ` Says it is ${p.standard}.` : ''}
        {archiveLocked(d) ? ' This file is an archive (PDF/A). Click Enable editing in the banner to change it.' : d.locked ? ' Protected: LeafWorks can read it but not change it.' : ''}
      </p>
      {perms === undefined ? null : perms === null ? (
        <p className="hint">The file sets no limits on what you can do with it.</p>
      ) : (
        <ul className="perm-list" data-properties-perms>
          {PERMS.map(([bit, label]) => (
            <li key={bit}>
              {label}: {perms.has(bit) ? 'allowed' : 'not allowed'}
            </li>
          ))}
        </ul>
      )}
      <div className="band-title">Initial view</div>
      <div className="grid2">
        <Row label="Layout">
          <select className="field" value={form.layout} disabled={!!d.locked} onChange={(e) => setForm({ ...form, layout: e.target.value as Layout | '' })}>
            <option value="">Reader's choice</option>
            <option value="continuous">Continuous</option>
            <option value="single">Single page</option>
            <option value="two-up">Two-up</option>
            <option value="two-up-cover">Two-up, cover alone</option>
          </select>
        </Row>
        <Row label="Open at page">
          <input className="field num" inputMode="numeric" disabled={!!d.locked} value={form.openPage} onChange={(e) => setForm({ ...form, openPage: Math.max(1, Number(e.target.value) || 1) })} />
        </Row>
      </div>
      <Toggle label="Open with the outline showing" on={form.showOutline} disabled={!!d.locked} onChange={(on) => setForm({ ...form, showOutline: on })} />
    </Modal>
  )
}
