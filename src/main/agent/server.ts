// The local MCP server, in the connector pattern of RoadWorks 2.2.5 and VoxWorks 0.6.4. Streamable HTTP
// with plain JSON answers: POST http://127.0.0.1:<port>/mcp. Only this PC: requests from browsers (an Origin header),
// for another host name, or without the bearer token are refused, which blocks DNS-rebinding pages. GET /health
// answers without the token, so Works Connector can tell Press is up.
//
// Two files in the user-data folder (%APPDATA%\LeafWorks) tell BaseWorks' connector how to reach Press:
//   agent.json        {port, token, pid, version, launch}, there while the server listens
//   agent-tools.json  {name, version, instructions, tools}, what the connector answers from while Press is closed
// No Electron imports, so tests load it with plain Node (tests/unit/agent/server.test.ts).
import http from 'http'
import { randomBytes, timingSafeEqual } from 'crypto'
import { promises as fsp } from 'fs'
import { join } from 'path'
import { clientLabel, handleMcp, toolsFileOf, type McpHost } from '@shared/agent/mcpProtocol'
import { DEFAULT_PORT, INSTRUCTIONS, SERVER_NAME, TOOLS } from '@shared/agent/tools'
import { writeAtomic } from '../fsAtomic'

export { DEFAULT_PORT }

const MAX_BODY = 32 * 1024 * 1024

/** What the connector and the shim need to reach this server. */
export interface AgentEndpoint {
  port: number
  token: string
  pid: number
  version: string
  /** The program and arguments that start Press hidden (`LeafWorks.exe --background`). */
  launch: string[]
}

/** Who is calling a tool: the AI app's name (X-Works-Client) and, when it sends one, the run (X-Press-Run). */
export interface CallMeta {
  client: string
  runId?: string
}

export interface AgentServerOptions {
  /** The user-data folder: agent.json and agent-tools.json go here. */
  dir: string
  host: McpHost<CallMeta>
  version: string
  launch: string[]
  /** Test runs: the port to use (0 is any free port). */
  port?: number
  /** Tried first; a taken port falls back to any free one. Default 47841. */
  preferredPort?: number
  /** Whether Press can take tool calls yet. Until then /health answers 503, which the connector waits out. */
  ready?: () => boolean
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

function listen(srv: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onErr = (e: Error): void => {
      srv.off('listening', onOk)
      reject(e)
    }
    const onOk = (): void => {
      srv.off('error', onErr)
      resolve((srv.address() as { port: number }).port)
    }
    srv.once('error', onErr)
    srv.once('listening', onOk)
    srv.listen(port, '127.0.0.1')
  })
}

/** The request body, or null when it is over MAX_BODY (the rest is read and dropped, so the answer still arrives). */
function readBody(req: http.IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let n = 0
    req.on('data', (c: Buffer) => {
      n += c.length
      if (n <= MAX_BODY) chunks.push(c)
    })
    req.on('end', () => resolve(n > MAX_BODY ? null : Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

const header = (v: string | string[] | undefined): string => (Array.isArray(v) ? (v[0] ?? '') : (v ?? ''))

export class AgentServer {
  private server: http.Server | null = null
  private current: AgentEndpoint | null = null
  readonly agentFile: string
  readonly toolsFile: string

  constructor(private readonly o: AgentServerOptions) {
    this.agentFile = join(o.dir, 'agent.json')
    this.toolsFile = join(o.dir, 'agent-tools.json')
  }

  endpoint(): AgentEndpoint | null {
    return this.current
  }

  /** Listens on the port it had last time, else 47841, else any free one, and writes agent.json and agent-tools.json. */
  async start(): Promise<AgentEndpoint> {
    if (this.current) return this.current
    let old: { port?: unknown; token?: unknown } = {}
    try {
      old = JSON.parse(await fsp.readFile(this.agentFile, 'utf8'))
    } catch {
      /* none yet */
    }
    const token = typeof old.token === 'string' && old.token.length >= 32 ? old.token : randomBytes(32).toString('base64url')
    let port = 0
    const srv = http.createServer((req, res) => {
      const send = (status: number, body?: unknown, headers: Record<string, string> = {}): void => {
        res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers })
        res.end(body === undefined ? '' : JSON.stringify(body))
      }
      const serve = async (): Promise<void> => {
        const host = header(req.headers.host).toLowerCase()
        if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(403, { error: 'bad host' })
        if (req.headers.origin) return send(403, { error: 'browsers may not call LeafWorks' })
        const path = (req.url ?? '/').split('?')[0]
        if (path === '/health') {
          const ready = this.o.ready ? this.o.ready() : true
          return send(ready ? 200 : 503, { ok: ready, ready, name: SERVER_NAME, version: this.o.version })
        }
        if (path !== '/mcp') return send(404, { error: 'not found' })
        const auth = header(req.headers.authorization)
        if (!auth.startsWith('Bearer ') || !same(auth.slice(7).trim(), token)) return send(401, { error: 'missing or wrong token' })
        if (req.method !== 'POST') return send(405, { error: 'POST only' }, { Allow: 'POST' })
        const body = await readBody(req)
        if (!body) return send(413, { error: 'too large' })
        let payload: unknown
        try {
          payload = JSON.parse(body.toString('utf8'))
        } catch {
          return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
        }
        // Stateless: every POST stands alone, so Works Connector can answer initialize itself while Press is closed
        // and send tools/call here first. It names the AI app in X-Works-Client; the shim sends X-Press-Run.
        const named = header(req.headers['x-works-client']).trim()
        const run = header(req.headers['x-press-run']).trim().slice(0, 60)
        const meta: CallMeta = { client: named ? clientLabel(named) : 'Agent', ...(run ? { runId: run } : {}) }
        const r = await handleMcp(payload, this.o.host, meta)
        if (r.body === null) {
          res.writeHead(202)
          res.end()
        } else send(r.status, r.body)
      }
      serve().catch(() => {
        if (!res.headersSent) send(500, { error: 'internal error' })
      })
    })
    // The port it had last time (agent.json is still there after a crash) when it is free, else 47841, else any free one.
    const last = typeof old.port === 'number' && Number.isInteger(old.port) && old.port > 0 && old.port < 65536 ? old.port : null
    const asked = this.o.port ?? last ?? this.o.preferredPort ?? DEFAULT_PORT
    try {
      port = await listen(srv, asked)
    } catch {
      port = await listen(srv, 0)
    }
    this.server = srv
    this.current = { port, token, pid: process.pid, version: this.o.version, launch: this.o.launch }
    await writeAtomic(this.agentFile, JSON.stringify(this.current, null, 2) + '\n')
    await this.writeToolsFile().catch(() => {})
    return this.current
  }

  /** Writes agent-tools.json: the exact tools/list result, the server name, version and instructions. */
  async writeToolsFile(): Promise<void> {
    const file = toolsFileOf({ name: SERVER_NAME, version: this.o.version }, INSTRUCTIONS, TOOLS)
    await writeAtomic(this.toolsFile, JSON.stringify(file, null, 2) + '\n')
  }

  /** Stops listening and removes agent.json, so the connector sees Press as closed. */
  async stop(): Promise<void> {
    const s = this.server
    this.server = null
    this.current = null
    if (s) await new Promise<void>((r) => s.close(() => r()))
    await fsp.rm(this.agentFile, { force: true }).catch(() => {})
  }
}
