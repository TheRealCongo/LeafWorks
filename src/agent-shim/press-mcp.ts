/**
 * LeafWorks' MCP stdio shim, for AI apps that BaseWorks doesn't know and for PCs without BaseWorks. An AI app
 * starts `LeafWorks.exe mcp`, which runs this file as Node (ELECTRON_RUN_AS_NODE=1) from resources/mcp/leafworks-mcp.cjs.
 * It relays newline-delimited JSON-RPC from stdin to the running Press's local MCP server and writes the answers to
 * stdout. Logs go to stderr; stdout carries only the protocol.
 *
 * AI apps start the shim and handshake (initialize, tools/list) at the start of every session. While Press isn't running
 * the shim answers those itself from agent-tools.json (what Press last listed). Only real use (tools/call, or anything it
 * can't answer) starts Press hidden (`--background`), waits up to 20 s, and relays. Without agent-tools.json every message
 * starts Press. A busy Press (agent.json's pid still running, /health slow) is waited for, never started again.
 *
 * Environment:
 *   PRESS_AGENT_FILE  path of userData/agent.json ({port, token, pid, launch}); agent-tools.json sits beside it
 *   PRESS_LAUNCH      JSON array: the command that starts Press hidden (when agent.json has none)
 *   PRESS_CLIENT      the AI app's name, when the shim should not take it from the initialize message
 *   PRESS_RUN_ID      the run this process belongs to (default: one run per shim process)
 */
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { spawn } from 'node:child_process'
import { PROTOCOL_VERSIONS, clientLabel } from '../shared/agent/mcpProtocol'
import { SERVER_NAME } from '../shared/agent/tools'

interface Endpoint {
  port: number
  token: string
  /** The running Press's process id. */
  pid?: number
  launch?: string[]
}

const log = (...a: unknown[]): void => {
  process.stderr.write('[press-mcp] ' + a.map(String).join(' ') + '\n')
}

function readEndpoint(): Endpoint | null {
  const file = process.env.PRESS_AGENT_FILE
  if (!file) return null
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'))
    return typeof j.port === 'number' && typeof j.token === 'string' ? j : null
  } catch {
    return null
  }
}

function request(port: number, path: string, method: string, headers: Record<string, string>, body?: string, timeoutMs = 190_000): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path, method, headers: { ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) }, timeout: timeoutMs },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }))
      }
    )
    req.on('timeout', () => req.destroy(new Error('timed out')))
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

async function alive(e: Endpoint | null, timeoutMs = 2000): Promise<boolean> {
  if (!e) return false
  try {
    const r = await request(e.port, '/health', 'GET', { Host: `127.0.0.1:${e.port}` }, undefined, timeoutMs)
    return r.status === 200 && r.text.includes(SERVER_NAME)
  } catch {
    return false
  }
}

/** Whether a process with this id is running (agent.json's pid: Press's own). */
function running(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** How long a busy Press (its process running, /health slow) gets before the call fails. */
const BUSY_WAIT_MS = 30_000

let starting: Promise<Endpoint> | null = null

/** The running app's endpoint, starting Press (hidden) when it isn't running. */
function ensureApp(): Promise<Endpoint> {
  if (starting) return starting
  starting = (async () => {
    const e0 = readEndpoint()
    if (await alive(e0)) return e0!
    // A busy Press answers /health late, but its process is still there: wait for it, never start another.
    if (running(e0?.pid)) {
      log('LeafWorks is running but busy; waiting for it')
      const until = Date.now() + BUSY_WAIT_MS
      let e = e0
      while (e && running(e.pid)) {
        if (await alive(e, 10_000)) return e
        if (Date.now() >= until) throw new Error('LeafWorks is running but not answering. Try again in a moment.')
        await new Promise((r) => setTimeout(r, 500))
        e = readEndpoint()
      }
      // It closed while we waited: start it below.
    }
    let launch: string[] = []
    try {
      launch = JSON.parse(process.env.PRESS_LAUNCH || '[]')
    } catch {
      launch = []
    }
    if (!launch.length && e0?.launch?.length) launch = e0.launch
    if (!launch.length) throw new Error('LeafWorks is not running, and the shim does not know how to start it. Open LeafWorks.')
    log('starting LeafWorks:', launch.join(' '))
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const child = spawn(launch[0], launch.slice(1), { detached: true, stdio: 'ignore', env, windowsHide: true })
    child.unref()
    const until = Date.now() + 20_000
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 400))
      const e = readEndpoint()
      if (e && (await alive(e))) return e
    }
    throw new Error('LeafWorks did not start within 20 seconds.')
  })().finally(() => {
    starting = null
  })
  return starting
}

/** What Press last listed (userData/agent-tools.json, written when its agent server starts). */
export interface ToolsFile {
  version: string
  name?: string
  instructions?: string
  tools: unknown[]
}

export function readToolsFile(): ToolsFile | null {
  const file = process.env.PRESS_AGENT_FILE
  if (!file) return null
  try {
    const j = JSON.parse(readFileSync(join(dirname(file), 'agent-tools.json'), 'utf8'))
    return typeof j?.version === 'string' && Array.isArray(j.tools) ? j : null
  } catch {
    return null
  }
}

type Rpc = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: { protocolVersion?: unknown; clientInfo?: { name?: string } } }

/**
 * The shim's own answer while Press isn't running, the same one Press gives: a response, null for a notification
 * (nothing to send), or undefined when only Press can answer (tools/call, batches, anything unknown, or no
 * agent-tools.json).
 */
export function localAnswer(msg: unknown, saved: ToolsFile | null): Record<string, unknown> | null | undefined {
  if (!saved || typeof msg !== 'object' || msg === null || Array.isArray(msg)) return undefined
  const m = msg as Rpc
  if (m.jsonrpc !== '2.0' || typeof m.method !== 'string') return undefined
  if (!('id' in m)) return m.method.startsWith('notifications/') ? null : undefined
  const ok = (result: unknown): Record<string, unknown> => ({ jsonrpc: '2.0', id: m.id, result })
  switch (m.method) {
    case 'initialize': {
      const asked = typeof m.params?.protocolVersion === 'string' ? m.params.protocolVersion : ''
      return ok({
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: saved.name ?? SERVER_NAME, version: saved.version },
        ...(typeof saved.instructions === 'string' ? { instructions: saved.instructions } : {})
      })
    }
    case 'ping':
      return ok({})
    case 'tools/list':
      return ok({ tools: saved.tools })
    // Press offers no resources or prompts; some AI apps ask anyway.
    case 'resources/list':
      return ok({ resources: [] })
    case 'resources/templates/list':
      return ok({ resourceTemplates: [] })
    case 'prompts/list':
      return ok({ prompts: [] })
    default:
      return undefined
  }
}

let client = process.env.PRESS_CLIENT || 'Agent'
/** One run per shim process unless the caller names one. */
const runId = process.env.PRESS_RUN_ID || `s_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`

export async function forward(line: string, out: (s: string) => void = (s) => void process.stdout.write(s)): Promise<void> {
  let msg: { id?: unknown; method?: string; params?: { clientInfo?: { name?: string } } }
  try {
    msg = JSON.parse(line)
  } catch {
    out(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n')
    return
  }
  if (msg?.method === 'initialize' && !process.env.PRESS_CLIENT) client = clientLabel(msg.params?.clientInfo?.name)
  try {
    const e0 = readEndpoint()
    const up = await alive(e0)
    if (!up) {
      // Press isn't running: answer the session handshake from its saved tool list; real use starts it.
      const local = localAnswer(msg, readToolsFile())
      if (local !== undefined) {
        if (local) out(JSON.stringify(local) + '\n')
        return
      }
    }
    const e = up ? e0! : await ensureApp()
    const r = await request(
      e.port,
      '/mcp',
      'POST',
      {
        Host: `127.0.0.1:${e.port}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${e.token}`,
        'X-Works-Client': client,
        'X-Press-Run': runId
      },
      line
    )
    if (r.status === 202 || !r.text) return
    out(r.text.trim() + '\n')
  } catch (err) {
    log('error:', (err as Error).message)
    if (msg && 'id' in msg && msg.id !== undefined) {
      out(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: (err as Error).message } }) + '\n')
    }
  }
}

function main(): void {
  let buf = ''
  let chain = Promise.resolve()
  // The AI app closed its end (it quit): there is no one left to answer, so stop quietly instead of throwing EPIPE.
  process.stdout.on('error', () => process.exit(0))
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk: string) => {
    buf += chunk
    let i: number
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (line) chain = chain.then(() => forward(line))
    }
  })
  process.stdin.on('end', () => {
    void chain.then(() => process.exit(0))
  })
}

// Tests import this file for localAnswer; only the bundle (resources/mcp/leafworks-mcp.cjs), run as a script, starts relaying.
if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) main()
