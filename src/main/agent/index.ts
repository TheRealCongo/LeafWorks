// Wires the agent side of the app: the MCP server, the bridge to the window, the document and PDF tools, the Agent
// panel's runs, the suggestions list, and the IPC for Settings › Agents. Set up before the window is made, so the
// window's first calls find their handlers.
import { app, BrowserWindow, ipcMain } from 'electron'
import { spawn } from 'child_process'
import { promises as fsp } from 'fs'
import type { AgentRunRequest, AgentStatus } from '@shared/api'
import { personAuthor } from '@shared/agent/author'
import { DEFAULT_PORT } from '@shared/agent/tools'
import type { Suggestion } from '@shared/review/sidecar'
import { changeSuggestions, type SuggestionChange } from '@shared/review/suggestions'
import { handle } from '../ipc'
import { appHistory } from '../history'
import { focusWindow } from '../window'
import { resourcesDir } from '../fileIpc'
import { listKits, testKitsDir } from '../kits'
import { requirePath } from '../files'
import { SidecarStore } from '../review'
import type { SettingsStore } from '../settings'
import { readSuiteSettings } from '../suite/suiteSettings'
import { Bridge } from './bridge'
import { HeadlessDocs } from './headless'
import { createAgentHost } from './host'
import { runnerAvailable, startRun, stopRun } from './runners'
import { Secrets } from './secrets'
import { AgentServer } from './server'
import { agentStatus } from './status'

export interface AgentRuntime {
  stop(): Promise<void>
  server: AgentServer
  /** Tells the bridge which window takes tool calls, so a reload or a crashed page is noticed. */
  attach(win: BrowserWindow): void
  /** When an AI app last called a tool (ms since the epoch; the start of the run until then). */
  lastCall(): number
  /** The one writer of every document's sidecar (the window's threads go through it too). */
  sidecars: SidecarStore
}

/** PRESS_MCP_PORT sets the port in test runs only (0 asks for any free one), so tests never meet a real Press. */
export function testPort(env: NodeJS.ProcessEnv = process.env): number | undefined {
  if (env['PRESS_TEST'] !== '1' || env['PRESS_MCP_PORT'] === undefined) return undefined
  const n = Number(env['PRESS_MCP_PORT'])
  return Number.isInteger(n) && n >= 0 && n < 65536 ? n : undefined
}

/** `--user-data-dir=...` when this run was started with one (tests), so a Press started for it uses the same folder. */
export function userDataArgs(): string[] {
  return app.commandLine.hasSwitch('user-data-dir') ? [`--user-data-dir=${app.commandLine.getSwitchValue('user-data-dir')}`] : []
}

/** The first argument of every Press command: the app folder when Press runs from source, nothing when it is installed. */
export function appArgs(): string[] {
  return app.isPackaged ? [] : [app.getAppPath()]
}

/** The command that starts Press with no window; the connector and the shim use it when Press is not running. */
export function launchCommand(): string[] {
  return [process.execPath, ...appArgs(), '--background', ...userDataArgs()]
}

export function setupAgents(settings: SettingsStore, getWin: () => BrowserWindow | null): AgentRuntime {
  const userData = app.getPath('userData')
  const send = (channel: string, payload: unknown): void => {
    const w = getWin()
    if (w && !w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send(channel, payload)
  }
  const sidecars = new SidecarStore((docPath) => send('press:review.changed', docPath))
  const headless = new HeadlessDocs(appHistory(userData), sidecars)
  const bridge = new Bridge(ipcMain, getWin)
  const secrets = new Secrets(userData)
  let last = Date.now()
  const inner = createAgentHost({
    settings,
    bridge,
    headless,
    sidecars,
    kits: () => listKits(resourcesDir(), testKitsDir()).then((l) => l.kits, () => []),
    send,
    version: app.getVersion(),
    exe: process.execPath,
    reveal: () => {
      const w = getWin()
      if (w && !w.isDestroyed()) focusWindow(w)
    }
  })
  const host: typeof inner = {
    ...inner,
    call: (name, args, meta) => {
      last = Date.now()
      return inner.call(name, args, meta)
    }
  }
  const port = testPort()
  const server = new AgentServer({
    dir: userData,
    host,
    version: app.getVersion(),
    launch: launchCommand(),
    ...(port !== undefined ? { port } : { preferredPort: DEFAULT_PORT }),
    ready: () => bridge.ready()
  })

  // Panel runs reach Press through its own server, like any other agent.
  const runEnv = {
    exe: process.execPath,
    mcpArgs: [...appArgs(), 'mcp', ...userDataArgs()],
    endpoint: () => server.endpoint(),
    host,
    emit: (e: Parameters<Parameters<typeof startRun>[1]['emit']>[0]) => send('press:agent.run', e),
    endpointKey: () => secrets.get('endpoint')
  }
  handle('press:agent.run', async (req: AgentRunRequest) => {
    if (!req || typeof req.prompt !== 'string' || !req.runner || typeof req.runner.kind !== 'string') throw new Error('The run was incomplete. Write a request in the Agent panel and try again.')
    void startRun(req, runEnv)
  })
  handle('press:agent.stop', (runId: string) => stopRun(String(runId)))
  handle('press:agent.runners', () => runnerAvailable())
  handle('press:agent.setKey', (key: string) => secrets.set('endpoint', String(key)))
  handle('press:agent.hasKey', () => secrets.has('endpoint'))
  handle('press:agent.status', async (): Promise<AgentStatus> => {
    const suite = await readSuiteSettings()
    return agentStatus({ port: server.endpoint()?.port ?? null, mode: (await settings.load()).agents.mode, suite, exe: process.execPath, agentFile: server.agentFile })
  })
  handle('press:agent.openSuite', async () => {
    const suite = await readSuiteSettings()
    if (!suite.SuitePath) throw new Error('BaseWorks is not set up for LeafWorks. Update BaseWorks and start it once.')
    try {
      await fsp.access(suite.SuitePath)
    } catch {
      throw new Error(`LeafWorks can't find BaseWorks at ${suite.SuitePath}. Reinstall or update BaseWorks.`)
    }
    // Tests never open another program's window.
    if (process.env['PRESS_TEST'] === '1') return
    spawn(suite.SuitePath, ['--ai-apps'], { detached: true, stdio: 'ignore', windowsHide: false }).unref()
  })

  // Suggestions: listed and decided here, because the sidecar file is main's to write. Every change is written at
  // once (one write per decision or batch), so review never waits for a save; a sidecar left empty is deleted.
  const STATUSES = ['open', 'accepted', 'rejected', 'detached']
  const changeIn = async (docPath: string, changes: SuggestionChange[]): Promise<Suggestion[]> => {
    if (!Array.isArray(changes) || changes.some((c) => !c || typeof c.id !== 'string' || !STATUSES.includes(c.status))) throw new Error('That is not a decision LeafWorks knows.')
    const clean = changes.map((c) => ({ id: c.id, status: c.status, ...(c.anchor && typeof c.anchor.quote === 'string' ? { anchor: { quote: c.anchor.quote, prefix: String(c.anchor.prefix ?? ''), suffix: String(c.anchor.suffix ?? ''), ...(typeof c.anchor.label === 'string' ? { label: c.anchor.label } : {}) } } : {}) }))
    const by = personAuthor((await settings.load()).profile)
    const at = new Date().toISOString()
    // Inside the sidecar's lock, so a decision never lands between an agent call's read and its write.
    const file = requirePath(docPath)
    const next = await sidecars.lock(file, () => sidecars.update(file, (s) => ({ ...s, suggestions: changeSuggestions(s.suggestions, clean, by, at) })))
    return next.suggestions
  }
  handle('press:review.suggestions', async (docPath: string): Promise<Suggestion[]> => (await sidecars.read(requirePath(docPath))).suggestions)
  handle('press:review.decide', async (docPath: string, id: string, status: 'accepted' | 'rejected' | 'detached'): Promise<Suggestion[]> => {
    if (status !== 'accepted' && status !== 'rejected' && status !== 'detached') throw new Error('That is not a decision LeafWorks knows.')
    return changeIn(docPath, [{ id: String(id), status }])
  })
  handle('press:review.change', (docPath: string, changes: SuggestionChange[]) => changeIn(docPath, changes))

  void server.start().catch(() => {
    // Without the server, agents can't reach Press. The window works as usual; Settings › Agents shows "Not listening".
  })

  return { server, stop: () => server.stop(), attach: (win) => bridge.watch(win), lastCall: () => last, sidecars }
}
