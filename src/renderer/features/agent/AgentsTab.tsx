// Settings › Agents: status only. BaseWorks connects AI apps to Press (its AI APPS page); Press never writes an AI
// app's configuration. The tab shows whether the agent server is listening, what the Agents switch is set to, and the
// way to connect: BaseWorks' page, a note to update BaseWorks, or a setup to copy.
import { useEffect, useState } from 'react'
import { Copy, ExternalLink } from 'lucide-react'
import type { AgentMode, AgentStatus } from '@shared/api'
import { notify } from '../../store/notices'
import { useSettings } from '../../store/settings'

const MODE_TEXT: Record<AgentMode, string> = {
  off: 'Off. AI apps can read nothing but documents and PDFs they are pointed at, and can change nothing.',
  suggest: 'Suggest. AI apps can read and comment. Their edits arrive as suggestions you accept or reject: in Review for a TG document, as tracked changes in the Word bar for a Word document.',
  edit: 'Edit. AI apps change documents directly. Each run is one undo step (each change, in a Word document), with a copy kept in History first.'
}

async function copy(label: string, text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    notify('ok', `Copied the ${label} setup.`)
  } catch {
    notify('error', `LeafWorks couldn't copy to the clipboard. Select the ${label} text and copy it yourself.`)
  }
}

function Snippet({ label, text }: { label: string; text: string }): JSX.Element {
  return (
    <div className="stack" data-snippet={label}>
      <div className="snippet-head">
        <span className="hint">{label}</span>
        <button type="button" className="btn sm" onClick={() => void copy(label, text)}>
          <Copy />
          Copy
        </button>
      </div>
      <pre className="snippet">{text}</pre>
    </div>
  )
}

export function AgentsTab(): JSX.Element {
  const mode = useSettings((s) => s.settings.agents.mode)
  const [status, setStatus] = useState<AgentStatus | null>(null)

  useEffect(() => {
    let live = true
    void window.press.agent.status().then((s) => live && setStatus(s)).catch(() => {})
    return () => {
      live = false
    }
  }, [mode])

  if (!status) return <p className="hint">Reading the agent server's state…</p>
  const { server } = status
  return (
    <div className="stack" data-agents-tab>
      <div className="section-head">Agent server</div>
      <dl className="kv" data-agents-server>
        <dt>Status</dt>
        <dd data-agents-listening={server.listening}>{server.listening ? 'Listening' : 'Not listening'}</dd>
        <dt>Address</dt>
        <dd>{server.port === null ? '—' : `127.0.0.1:${server.port}`}</dd>
        <dt>Connection file</dt>
        <dd>{server.agentFile}</dd>
      </dl>
      <p className="hint">The server answers this PC only, and only with the token in the connection file.</p>

      <div className="section-head">Agents</div>
      <p data-agents-mode={mode}>{MODE_TEXT[mode]}</p>
      <p className="hint">Change it with the Agents switch in the status bar.</p>

      <div className="section-head">AI apps</div>
      {status.connector === 'connect' && (
        <>
          <p>BaseWorks connects AI apps such as Claude Code and Codex to LeafWorks.</p>
          <div className="btnrow">
            <button type="button" className="btn outline" data-agents-connect onClick={() => void window.press.agent.openSuite().catch((e: unknown) => notify('error', e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)))}>
              <ExternalLink />
              Connect in BaseWorks
            </button>
          </div>
        </>
      )}
      {status.connector === 'update-suite' && <p data-agents-update>Update BaseWorks to connect AI apps. This version of BaseWorks doesn't have the AI APPS page yet.</p>}
      {status.connector !== 'setup' && status.setup && (
        <details className="agents-other" data-agents-other>
          <summary>An AI app BaseWorks doesn't list</summary>
          <p className="hint">Copy the setup that fits it. LeafWorks starts itself when the app uses a tool.</p>
          <Snippet label="JSON (Claude Code, Claude Desktop, Cursor)" text={status.setup.json} />
          <Snippet label="TOML (Codex)" text={status.setup.toml} />
          <Snippet label="HTTP (an app that calls a URL)" text={status.setup.http} />
        </details>
      )}
      {status.connector === 'setup' && status.setup && (
        <>
          <p data-agents-setup>BaseWorks isn't installed here, so connect an AI app yourself. Copy the setup that fits it. LeafWorks starts itself when the app uses a tool.</p>
          <Snippet label="JSON (Claude Code, Claude Desktop, Cursor)" text={status.setup.json} />
          <Snippet label="TOML (Codex)" text={status.setup.toml} />
          <Snippet label="HTTP (an app that calls a URL)" text={status.setup.http} />
        </>
      )}
    </div>
  )
}
