// Review › Activity: every agent run in this session, newest first: who, the prompt (for runs started in the Agent
// panel), start and end, the tool calls with their arguments folded, the suggestions it made, and Undo run (what it
// changed in Edit mode) or Reject all from this run (what it suggested in Suggest mode).
import { Activity as ActivityIcon, Undo2, X } from 'lucide-react'
import type { AgentActivity } from '@shared/api'
import type { Suggestion } from '@shared/review/sidecar'
import { canUndoRun, undoRun, useRuns } from '../../features/agent/runs'
import { useDocs } from '../../store/documents'
import { KIND_LABEL, ofRun, rejectRun, useSuggestions } from '../../store/suggestions'
import { Pane } from '../../ui/Pane'
import { Placeholder } from '../../ui/Placeholder'

const time = (iso: string): string => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const STATUS: Record<Suggestion['status'], string> = { open: 'open', accepted: 'accepted', rejected: 'rejected', detached: 'detached' }

interface RunRow {
  runId: string
  who: string
  prompt: string | null
  start: string
  end: string | null
  calls: AgentActivity[]
  suggested: boolean
}

function Call({ a }: { a: AgentActivity }): JSX.Element {
  return (
    <details className={a.ok ? 'activity-item' : 'activity-item bad'} data-activity={a.tool}>
      <summary className="meta">
        <span className="tool">{a.tool}</span>
        <span>{a.client}</span>
        <span className="num">{time(a.at)}</span>
        {a.gate === 'suggest' && <span>suggested</span>}
      </summary>
      {a.args !== '{}' && <div className="args">{a.args}</div>}
      <div className="detail">{a.detail}</div>
    </details>
  )
}

function Run({ r, undoable }: { r: RunRow; undoable: boolean }): JSX.Element {
  // The suggestions of the open documents: the store keeps them in step with their sidecars.
  useSuggestions((s) => s.lists)
  const made = ofRun(r.runId)
  const open = made.filter((x) => x.s.status === 'open' || x.s.status === 'detached')
  return (
    <div className="activity-run" data-run={r.runId}>
      <div className="meta">
        <span className="who">{r.who}</span>
        <span className="num">{`${time(r.start)} to ${r.end ? time(r.end) : 'running'}`}</span>
        <span>{`${r.calls.length} call${r.calls.length === 1 ? '' : 's'}`}</span>
      </div>
      {r.prompt && <div className="prompt">{r.prompt}</div>}
      <div className="activity">
        {r.calls.map((a, i) => (
          <Call key={`${a.at}-${i}`} a={a} />
        ))}
      </div>
      {made.length > 0 && (
        <div className="run-suggestions" data-run-suggestions>
          {made.map(({ s }) => (
            <div key={s.id} className="meta" data-run-suggestion={s.id} data-status={s.status}>
              <span className="kind">{KIND_LABEL[s.kind]}</span>
              <span>{s.anchor.quote ? `"${s.anchor.quote.length > 48 ? `${s.anchor.quote.slice(0, 45)}...` : s.anchor.quote}"` : 'at the start'}</span>
              <span>{STATUS[s.status]}</span>
            </div>
          ))}
        </div>
      )}
      {(undoable || (r.suggested && open.length > 0)) && (
        <div className="acts">
          {undoable && (
            <button type="button" className="btn sm" data-activity-undo onClick={() => undoRun(r.runId)}>
              <Undo2 />
              Undo run
            </button>
          )}
          {r.suggested && open.length > 0 && (
            <button type="button" className="btn sm" data-activity-reject onClick={() => void rejectRun(r.runId)}>
              <X />
              Reject all from this run
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export function ActivityPane(): JSX.Element {
  const activity = useRuns((s) => s.activity)
  const runs = useRuns((s) => s.runs)
  // Documents changing is what makes a run undoable or not.
  useDocs((s) => s.docs)
  useRuns((s) => s.touched)
  const byRun = new Map<string, RunRow>()
  // The activity list is newest first; a run's calls read oldest first.
  for (const a of [...activity].reverse()) {
    const r = byRun.get(a.runId)
    if (r) {
      r.calls.push(a)
      r.end = a.at
      r.suggested ||= a.gate === 'suggest'
    } else {
      const panel = runs.find((x) => x.runId === a.runId)
      byRun.set(a.runId, {
        runId: a.runId,
        who: panel?.runnerName ?? a.client,
        prompt: panel?.prompt ?? null,
        start: panel?.startedAt ?? a.at,
        end: a.at,
        calls: [a],
        suggested: a.gate === 'suggest'
      })
    }
  }
  for (const r of byRun.values()) {
    const panel = runs.find((x) => x.runId === r.runId)
    if (panel && !panel.done) r.end = null
  }
  const rows = [...byRun.values()].reverse()
  return (
    <Pane id="activity" title="Activity" badge={rows.length || undefined}>
      {rows.length === 0 ? (
        <Placeholder icon={ActivityIcon} text="Nothing yet. When an AI app uses LeafWorks' tools, each run is listed here with its calls, what it suggested, and undo." />
      ) : (
        <div className="activity">
          {rows.map((r) => (
            <Run key={r.runId} r={r} undoable={canUndoRun(r.runId)} />
          ))}
        </div>
      )}
    </Pane>
  )
}
