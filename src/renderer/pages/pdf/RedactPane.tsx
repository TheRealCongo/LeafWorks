// The Redact tab: reasons, finding text to mark, and the list of marks. Marks only mark; Apply redactions (a
// dialog) removes the content. In the redacted copy it opens, the tab lists how each marked page was redacted.
import { useEffect, useMemo, useState } from 'react'
import { Plus, Trash, X } from 'lucide-react'
import { removeRedactAnnots, redactionAnnots, type RedactAnnot } from '@shared/pdf/annotate'
import { findInPdf, PATTERNS, type PatternId } from '@shared/pdf/matches'
import { notify } from '../../store/notices'
import { addMark, removeMarks, transform, type PdfDoc } from '../../store/pdfs'
import { DEFAULT_REASONS, setReasons, setTool, setUi, usePdfUi } from '../../store/pdfUi'
import { Cancelled, runWithProgress } from '../../store/progress'
import { Chip } from '../../ui/Chip'
import { Toggle } from '../../ui/Toggle'
import { openDialog } from './dialogs/host'
import { useBridge } from './viewerBridge'

export function RedactPane({ d }: { d: PdfDoc }): JSX.Element {
  const ui = usePdfUi()
  const bridge = useBridge((s) => s.current)
  const [terms, setTerms] = useState('')
  const [patterns, setPatterns] = useState<PatternId[]>([])
  const [matchCase, setMatchCase] = useState(false)
  const [editReasons, setEditReasons] = useState(false)
  const [newReason, setNewReason] = useState('')
  const [result, setResult] = useState<string | null>(null)
  const [inFile, setInFile] = useState<RedactAnnot[]>([])
  const locked = !!d.locked
  const pending = useMemo(() => d.pending.filter((m) => m.kind === 'redact'), [d.pending])
  const report = ui.redactReport[d.id]

  useEffect(() => {
    let live = true
    if (locked) {
      setInFile([])
      return
    }
    void redactionAnnots(d.bytes)
      .then((l) => live && setInFile(l))
      .catch(() => live && setInFile([]))
    return () => {
      live = false
    }
  }, [d.bytes, locked])

  const markAll = async (): Promise<void> => {
    const list = terms.split('\n').map((t) => t.trim()).filter(Boolean)
    if (list.length === 0 && patterns.length === 0) {
      notify('info', 'Type a word or phrase, or choose a pattern, first.')
      return
    }
    try {
      const { matches, unreadable } = await runWithProgress(
        'Finding matches',
        async (signal) => {
          const r = await findInPdf(d.bytes, { terms: list, patterns, matchCase, password: d.password })
          if (signal.aborted) throw new Cancelled()
          return r
        },
        { cancellable: true }
      )
      for (const m of matches) addMark(d.id, { kind: 'redact', page: m.page, rects: m.rects, reason: ui.reason })
      const pagesHit = new Set(matches.map((m) => m.page)).size
      const named = unreadable.length ? ` LeafWorks couldn't read page${unreadable.length === 1 ? '' : 's'} ${unreadable.slice(0, 12).join(', ')}${unreadable.length > 12 ? ' and more' : ''}: ${unreadable.length === 1 ? 'it has' : 'they have'} no text.` : ''
      setResult(`${matches.length} match${matches.length === 1 ? '' : 'es'} marked on ${pagesHit} page${pagesHit === 1 ? '' : 's'}.${named}`)
    } catch (e) {
      if (e instanceof Cancelled) setResult('Cancelled. Nothing was marked.')
      else notify('error', e instanceof Error ? e.message : String(e))
    }
  }

  const total = pending.length + inFile.length
  return (
    <div className="tools-tab" data-redact-tab>
      <p className="hint">
        Draw a box with the Redaction mark tool (R), mark selected text, or find matches below. Marks only mark. Nothing is removed until you apply them.
      </p>
      <button type="button" className={ui.tool === 'redact' ? 'btn lit' : 'btn'} disabled={locked} title={d.locked ?? ''} data-redact-draw onClick={() => setTool('redact')}>
        Draw redaction boxes
      </button>

      <div className="band-title">Reason for new marks</div>
      <div className="row">
        <select className="field" aria-label="Reason" value={ui.reason} onChange={(e) => setUi({ reason: e.target.value })} data-redact-reason>
          {ui.reasons.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
        <Chip lit={editReasons} onClick={() => setEditReasons(!editReasons)}>
          Edit list
        </Chip>
      </div>
      {editReasons && (
        <div className="reasons">
          <ul>
            {ui.reasons.map((r) => (
              <li key={r}>
                <span>{r}</span>
                <button type="button" className="iconbtn" aria-label={`Remove ${r}`} onClick={() => setReasons(ui.reasons.filter((x) => x !== r))}>
                  <X />
                </button>
              </li>
            ))}
          </ul>
          <div className="row">
            <input className="field" placeholder="New reason" aria-label="New reason" value={newReason} onChange={(e) => setNewReason(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (setReasons([...ui.reasons, newReason]), setNewReason(''))} />
            <button type="button" className="btn sm" onClick={() => (setReasons([...ui.reasons, newReason]), setNewReason(''))}>
              <Plus />
              Add
            </button>
            <button type="button" className="btn sm" onClick={() => setReasons(DEFAULT_REASONS)}>
              Reset
            </button>
          </div>
        </div>
      )}
      <Toggle label="Show reasons on the boxes" on={ui.showReasons} onChange={(on) => setUi({ showReasons: on })} />

      <div className="band-title">Mark all matches</div>
      <textarea className="field" rows={3} aria-label="Words or phrases, one per line" placeholder="Words or phrases, one per line" value={terms} onChange={(e) => setTerms(e.target.value)} data-redact-terms />
      <div className="chips">
        {(Object.keys(PATTERNS) as PatternId[]).map((id) => (
          <Chip key={id} lit={patterns.includes(id)} data-pattern={id} onClick={() => setPatterns(patterns.includes(id) ? patterns.filter((p) => p !== id) : [...patterns, id])}>
            {PATTERNS[id].label}
          </Chip>
        ))}
        <Chip lit={matchCase} onClick={() => setMatchCase(!matchCase)}>
          Match case
        </Chip>
      </div>
      <button type="button" className="btn" disabled={locked} title={d.locked ?? ''} data-redact-mark-all onClick={() => void markAll()}>
        Mark all matches
      </button>
      {result && (
        <p className="hint" data-redact-result>
          {result}
        </p>
      )}

      <div className="band-title">
        Marks <span className="num">{total}</span>
      </div>
      {total === 0 ? (
        <p className="hint">No marks yet.</p>
      ) : (
        <ul className="mark-list" data-redact-list>
          {pending.map((m) => (
            <li key={m.id} data-redact-mark={m.page}>
              <button type="button" className="go" onClick={() => bridge && (bridge.viewer.currentPageNumber = m.page)}>
                <span className="num">p. {m.page}</span>
                <span>{m.kind === 'redact' ? m.reason : ''}</span>
              </button>
              <button type="button" className="iconbtn" aria-label="Remove the mark" onClick={() => removeMarks(d.id, [m.id])}>
                <Trash />
              </button>
            </li>
          ))}
          {inFile.map((m) => (
            <li key={`f${m.page}-${m.index}`} data-redact-mark={m.page}>
              <button type="button" className="go" onClick={() => bridge && (bridge.viewer.currentPageNumber = m.page)}>
                <span className="num">p. {m.page}</span>
                <span>{m.reason ?? 'In the file'}</span>
              </button>
              <button
                type="button"
                className="iconbtn"
                aria-label="Remove the mark"
                onClick={() => void transform(d.id, 'Remove a redaction mark', (b) => removeRedactAnnots(b, [{ page: m.page, index: m.index }]), { cancellable: false })}
              >
                <Trash />
              </button>
            </li>
          ))}
        </ul>
      )}
      {report && report.length > 0 && (
        <>
          <div className="band-title">Last redaction</div>
          <ul className="mark-list" data-redact-report>
            {report.map((p) => (
              <li key={p.page} data-redact-outcome={p.page} data-way={p.way}>
                <button type="button" className="go" onClick={() => bridge && (bridge.viewer.currentPageNumber = p.page)}>
                  <span className="num">p. {p.page}</span>
                  <span>{p.way === 'text' ? 'text kept' : `made a picture${p.why ? `: ${p.why}` : ''}`}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <button type="button" className="btn primary" disabled={locked || total === 0} title={locked ? (d.locked ?? '') : total === 0 ? 'Mark something first.' : ''} data-redact-apply onClick={() => openDialog({ kind: 'redact', docId: d.id })}>
        Apply redactions...
      </button>
    </div>
  )
}
