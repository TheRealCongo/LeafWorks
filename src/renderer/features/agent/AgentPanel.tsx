// The Agent panel (Ctrl+J): ask Claude Code, Codex, an Anthropic or OpenAI-compatible endpoint, or a custom command to work
// in Press. Every run reaches Press through its own MCP server, so the Agents switch applies to it like any other app.
import { useEffect, useState } from 'react'
import { Check, Loader2, Square, Undo2, Wrench, X } from 'lucide-react'
import { create } from 'zustand'
import type { RunnerConfig } from '@shared/api'
import { useDocs } from '../../store/documents'
import { notify } from '../../store/notices'
import { updateSettings, useSettings } from '../../store/settings'
import { Field, TextInput } from '../../ui/Field'
import { Pane } from '../../ui/Pane'
import { RUNNER_LABEL, canUndoRun, startRun, stopRun, undoRun, useRuns, wireRuns, type Run } from './runs'

export const useAgentDock = create<{ open: boolean }>(() => ({ open: false }))

export function toggleAgentPanel(): void {
  useAgentDock.setState((s) => ({ open: !s.open }))
}

const KINDS: RunnerConfig['kind'][] = ['claude', 'codex', 'endpoint', 'custom']

const EXAMPLES = [
  'Read the outline of this document and tell me what is missing from each chapter.',
  'Run preflight and fix what you can, then tell me what is left.',
  'Add a short summary paragraph at the start of Chapter 1.'
]

function RunView({ r }: { r: Run }): JSX.Element {
  // The Undo button depends on the documents, so the run re-checks whenever they change.
  useRuns((s) => s.touched[r.runId])
  useDocs((s) => s.docs)
  const tools = r.events.filter((e): e is Extract<typeof e, { kind: 'tool' }> => e.kind === 'tool')
  const texts = r.events.filter((e): e is Extract<typeof e, { kind: 'text' | 'error' }> => e.kind === 'text' || e.kind === 'error').slice(-6)
  return (
    <div className={`agent-run ${r.done ? (r.ok ? 'ok' : 'failed') : 'busy'}`} data-run={r.runId}>
      <div className="agent-run-head">
        <span className="agent-run-who">{r.runnerName}</span>
        <span className="agent-run-state">
          {!r.done ? (
            <>
              <Loader2 className="spin" /> working
            </>
          ) : r.ok ? (
            <>
              <Check /> done
            </>
          ) : (
            <>
              <X /> stopped
            </>
          )}
        </span>
        <span className="grow" />
        {!r.done && (
          <button type="button" className="iconbtn" title="Stop" aria-label="Stop the run" data-agent-stop onClick={() => stopRun(r.runId)}>
            <Square />
          </button>
        )}
        {r.done && canUndoRun(r.runId) && (
          <button type="button" className="btn sm" title="Undo everything this run changed" data-agent-undo onClick={() => undoRun(r.runId)}>
            <Undo2 />
            Undo run
          </button>
        )}
      </div>
      <p className="agent-run-prompt">{r.prompt}</p>
      {tools.length > 0 && (
        <div className="agent-run-tools" data-run-tools>
          {tools.map((t, i) => (
            <span key={i} className={t.ok === false ? 'agent-run-tool bad' : 'agent-run-tool'}>
              <Wrench /> {t.tool}
            </span>
          ))}
        </div>
      )}
      {texts.map((e, i) => (
        <p key={i} className={`agent-run-text ${e.kind}`}>
          {e.text}
        </p>
      ))}
    </div>
  )
}

/** The endpoint's address, model and key, or the custom command. The key is kept with the OS keychain, not in settings. */
function RunnerSettings({ runner }: { runner: RunnerConfig }): JSX.Element | null {
  const agents = useSettings((s) => s.settings.agents)
  const [key, setKey] = useState('')
  const [hasKey, setHasKey] = useState(false)
  useEffect(() => {
    if (runner.kind === 'endpoint') void window.press.agent.hasKey().then(setHasKey).catch(() => {})
  }, [runner.kind])
  const set = (patch: Partial<RunnerConfig>): void => updateSettings({ agents: { ...agents, runner: { ...runner, ...patch } } })
  const setEndpoint = (patch: Partial<RunnerConfig['endpoint']>): void => set({ endpoint: { ...runner.endpoint, ...patch } })
  if (runner.kind === 'endpoint') {
    const e = runner.endpoint
    return (
      <div className="stack agent-runner-settings" data-runner-settings="endpoint">
        <Field label="API">
          <select className="field" value={e.api} aria-label="API" onChange={(ev) => setEndpoint({ api: ev.target.value as 'openai' | 'anthropic' })}>
            <option value="anthropic">Anthropic Messages</option>
            <option value="openai">OpenAI-compatible</option>
          </select>
        </Field>
        <Field label="Address">
          <TextInput value={e.baseUrl} aria-label="Address" placeholder={e.api === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1'} onChange={(ev) => setEndpoint({ baseUrl: ev.target.value })} />
        </Field>
        <Field label="Model">
          <TextInput value={e.model} aria-label="Model" onChange={(ev) => setEndpoint({ model: ev.target.value })} />
        </Field>
        <Field label="Name">
          <TextInput value={e.name} aria-label="Name" placeholder="Endpoint" onChange={(ev) => setEndpoint({ name: ev.target.value })} />
        </Field>
        <Field label="Key">
          <span className="agent-key">
            <input
              type="password"
              className="field"
              value={key}
              aria-label="Key"
              placeholder={hasKey ? 'Saved. Type to replace.' : 'Not set'}
              onChange={(ev) => setKey(ev.target.value)}
              onKeyDown={(ev) => ev.stopPropagation()}
            />
            <button
              type="button"
              className="btn sm"
              disabled={!key.trim()}
              onClick={() =>
                void window.press.agent
                  .setKey(key.trim())
                  .then(() => {
                    setKey('')
                    setHasKey(true)
                    notify('ok', 'Saved the key with your Windows login.')
                  })
                  .catch(() => notify('error', "LeafWorks couldn't save the key. Try again."))
              }
            >
              Save
            </button>
          </span>
        </Field>
      </div>
    )
  }
  if (runner.kind === 'custom') {
    return (
      <div className="stack agent-runner-settings" data-runner-settings="custom">
        <Field label="Command">
          <textarea className="field" rows={3} value={runner.customCommand} aria-label="Command" onChange={(ev) => set({ customCommand: ev.target.value })} onKeyDown={(ev) => ev.stopPropagation()} />
        </Field>
        <p className="hint">Use {'{mcp_config}'} for the file that tells the program how to reach LeafWorks, and {'{prompt_file}'} for the file holding your request.</p>
      </div>
    )
  }
  return null
}

/** Ask an agent to work on the open document. */
export function AgentPanel(): JSX.Element {
  const runs = useRuns((s) => s.runs)
  const agents = useSettings((s) => s.settings.agents)
  const [prompt, setPrompt] = useState('')
  const [avail, setAvail] = useState<Record<string, boolean>>({})
  useEffect(() => {
    wireRuns()
    void window.press.agent.runners().then(setAvail).catch(() => {})
  }, [])
  const runner = agents.runner
  const busy = runs.some((r) => !r.done)
  const go = async (): Promise<void> => {
    const p = prompt.trim()
    if (!p) return
    setPrompt('')
    await startRun(p)
  }
  const label = (k: RunnerConfig['kind']): string => (k === 'endpoint' ? runner.endpoint.name || 'Endpoint' : RUNNER_LABEL[k])
  return (
    <Pane id="agent" title="Agent" actions={<button type="button" className="iconbtn" aria-label="Close the Agent panel" title="Close (Ctrl+J)" onClick={toggleAgentPanel}><X /></button>}>
      <div className="agent-panel" data-agent-panel>
        <div className="agent-runner">
          <select className="field" value={runner.kind} aria-label="Agent" onChange={(e) => updateSettings({ agents: { ...agents, runner: { ...runner, kind: e.target.value as RunnerConfig['kind'] } } })}>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {label(k)}
                {(k === 'claude' || k === 'codex') && avail[k] === false ? ' (not installed)' : ''}
              </option>
            ))}
          </select>
        </div>
        <RunnerSettings runner={runner} />
        <div className="agent-ask">
          <textarea
            className="field"
            value={prompt}
            rows={4}
            placeholder={`Ask ${label(runner.kind)} to work on this document… (Ctrl+Enter)`}
            aria-label="Prompt"
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter' && e.ctrlKey) {
                e.preventDefault()
                void go()
              }
            }}
          />
          <div className="agent-ask-row">
            <span className="grow" />
            <button type="button" className="btn primary sm" disabled={!prompt.trim()} data-agent-run onClick={() => void go()}>
              {busy ? 'Run another' : 'Run'}
            </button>
          </div>
          {agents.mode === 'off' && <p className="hint agent-note">Agents are off, so a run can read but not change anything. Switch them to Suggest or Edit in the status bar.</p>}
          {agents.mode === 'suggest' && <p className="hint agent-note">Agents are on Suggest: a run's edits arrive as suggestions in Review.</p>}
        </div>
        {runs.length === 0 ? (
          <div className="agent-empty">
            <p>Agents work on your documents through LeafWorks' own tools. In Edit mode everything a run changes is one undo step.</p>
            {EXAMPLES.map((x) => (
              <button key={x} type="button" className="agent-example" onClick={() => setPrompt(x)}>
                {x}
              </button>
            ))}
          </div>
        ) : (
          <div className="agent-runs">
            {runs.map((r) => (
              <RunView key={r.runId} r={r} />
            ))}
          </div>
        )}
      </div>
    </Pane>
  )
}
