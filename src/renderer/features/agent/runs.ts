// The Agent panel's runs and the Activity list. A run is every tool call that shares a run id; the panel starts its own
// and shows their events as they come, and calls from other AI apps appear in Activity.
import { create } from 'zustand'
import type { AgentActivity, AgentRunEvent, RunnerConfig } from '@shared/api'
import { newId } from '@shared/ids'
import { info, useDocs } from '../../store/documents'
import { notify } from '../../store/notices'
import { useSettings } from '../../store/settings'
import { runUndoable, undoRunIn } from './executor'

export interface Run {
  runId: string
  runner: RunnerConfig['kind']
  runnerName: string
  prompt: string
  startedAt: string
  events: AgentRunEvent[]
  done: boolean
  ok?: boolean
  final?: string
}

export const RUNNER_LABEL: Record<RunnerConfig['kind'], string> = { claude: 'Claude Code', codex: 'Codex', endpoint: 'Endpoint', custom: 'Custom command' }

const MAX_ACTIVITY = 200

interface RunsState {
  runs: Run[]
  activity: AgentActivity[]
  /** Documents each run changed, by run id. */
  touched: Record<string, string[]>
}

export const useRuns = create<RunsState>(() => ({ runs: [], activity: [], touched: {} }))

/** The executor calls this when a run changes an open document. */
export function noteRunTouched(runId: string, docId: string): void {
  useRuns.setState((s) => {
    const have = s.touched[runId] ?? []
    return have.includes(docId) ? s : { touched: { ...s.touched, [runId]: [...have, docId] } }
  })
}

const patch = (runId: string, fn: (r: Run) => Run): void => useRuns.setState((s) => ({ runs: s.runs.map((r) => (r.runId === runId ? fn(r) : r)) }))

let wired = false

/** Listens for run events and activity from main. Safe to call more than once. */
export function wireRuns(): void {
  if (wired) return
  wired = true
  window.press.agent.onRun((e) => {
    patch(e.runId, (r) => {
      const next: Run = { ...r, events: e.kind === 'start' ? r.events : [...r.events, e] }
      if (e.kind === 'done') {
        next.done = true
        next.ok = e.ok
        next.final = e.text ?? [...r.events].reverse().find((x): x is Extract<AgentRunEvent, { kind: 'text' }> => x.kind === 'text')?.text
      }
      return next
    })
  })
  window.press.agent.onActivity((a) => useRuns.setState((s) => ({ activity: [a, ...s.activity].slice(0, MAX_ACTIVITY) })))
}

/** What the run is told about the open document, then the user's words. */
export function promptFor(prompt: string, docName: string | null): string {
  return [
    'You are working in LeafWorks, a document app for TG Markdown documents and PDFs, through the "leafworks" MCP tools.',
    docName ? `The user has ${docName} open.` : 'The user has no document open.',
    'Call get_context first, then get_outline before you read or change a document. Check your work with preflight and finish with one or two sentences saying what you did.',
    '',
    prompt
  ].join('\n')
}

/** Starts a run from the panel. Returns its id. */
export async function startRun(prompt: string): Promise<string> {
  wireRuns()
  const settings = useSettings.getState().settings
  const runner = settings.agents.runner
  const st = useDocs.getState()
  const docName = info(st.focused)?.name ?? null
  const runId = newId()
  const name = runner.kind === 'endpoint' ? runner.endpoint.name || 'Endpoint' : RUNNER_LABEL[runner.kind]
  useRuns.setState((s) => ({ runs: [{ runId, runner: runner.kind, runnerName: name, prompt, startedAt: new Date().toISOString(), events: [], done: false }, ...s.runs].slice(0, 30) }))
  try {
    await window.press.agent.run({ runId, prompt: promptFor(prompt, docName), runner })
  } catch (e) {
    patch(runId, (r) => ({ ...r, done: true, ok: false, events: [...r.events, { runId, kind: 'error', text: e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e) }] }))
  }
  return runId
}

export function stopRun(runId: string): void {
  void window.press.agent.stop(runId)
}

/** True when everything the run changed can be undone in one step (nothing else changed those documents since). */
export function canUndoRun(runId: string): boolean {
  const docs = useRuns.getState().touched[runId] ?? []
  return docs.length > 0 && docs.every((d) => runUndoable(runId, d))
}

/** Undoes everything a run changed. */
export function undoRun(runId: string): void {
  const docs = useRuns.getState().touched[runId] ?? []
  if (!docs.length || !docs.every((d) => runUndoable(runId, d))) {
    notify('warn', 'The document changed after this run, so it cannot be undone in one step. Undo step by step with Ctrl+Z.')
    return
  }
  for (const d of docs) undoRunIn(runId, d)
  useRuns.setState((s) => ({ touched: { ...s.touched, [runId]: [] } }))
  notify('ok', 'Undid what the run changed.')
}
