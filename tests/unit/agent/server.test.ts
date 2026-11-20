import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { errorResult, textResult, toolsFileOf, type McpHost } from '@shared/agent/mcpProtocol'
import { DEFAULT_PORT, INSTRUCTIONS, SERVER_NAME, TOOLS } from '@shared/agent/tools'
import { AgentServer, type CallMeta } from '../../../src/main/agent/server'

const dir = (): string => mkdtempSync(join(tmpdir(), 'press-server-'))

/** A host that answers get_context with the caller, so tests can see what the server passed. */
const host = (): McpHost<CallMeta> => ({
  serverInfo: { name: SERVER_NAME, version: '9.9.9' },
  instructions: INSTRUCTIONS,
  tools: () => TOOLS,
  call: async (name, args, meta) => (name === 'get_context' ? textResult({ args, meta }) : errorResult(`no ${name}`))
})

let servers: AgentServer[] = []
afterEach(async () => {
  await Promise.all(servers.map((s) => s.stop()))
  servers = []
})

async function started(over: Partial<ConstructorParameters<typeof AgentServer>[0]> = {}): Promise<{ s: AgentServer; d: string; base: string; token: string }> {
  const d = over.dir ?? dir()
  const s = new AgentServer({ dir: d, host: host(), version: '9.9.9', launch: ['LeafWorks.exe', '--background'], port: 0, ...over })
  servers.push(s)
  const e = await s.start()
  return { s, d, base: `http://127.0.0.1:${e.port}`, token: e.token }
}

const json = async (r: Response): Promise<any> => r.json()

const rpc = (base: string, token: string | null, headers: Record<string, string> = {}, body: unknown = { jsonrpc: '2.0', id: 1, method: 'ping' }) =>
  fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify(body) })

describe('the agent server', () => {
  it('uses port 47841 by default and the name leafworks', () => {
    expect(DEFAULT_PORT).toBe(47841)
    expect(SERVER_NAME).toBe('leafworks')
  })

  it('writes agent.json with port, token, pid, version and launch', async () => {
    const { d, s } = await started()
    const j = JSON.parse(readFileSync(join(d, 'agent.json'), 'utf8'))
    expect(Object.keys(j).sort()).toEqual(['launch', 'pid', 'port', 'token', 'version'])
    expect(j).toMatchObject({ pid: process.pid, version: '9.9.9', launch: ['LeafWorks.exe', '--background'], port: s.endpoint()!.port })
    expect(j.token.length).toBeGreaterThanOrEqual(32)
  })

  it('writes agent-tools.json: the name, version, instructions and the exact tools/list result', async () => {
    const { d, base, token } = await started()
    const file = JSON.parse(readFileSync(join(d, 'agent-tools.json'), 'utf8'))
    expect(file).toEqual(JSON.parse(JSON.stringify(toolsFileOf({ name: SERVER_NAME, version: '9.9.9' }, INSTRUCTIONS, TOOLS))))
    const list = await json(await rpc(base, token, {}, { jsonrpc: '2.0', id: 2, method: 'tools/list' }))
    expect(list.result.tools).toEqual(file.tools)
  })

  it('answers /health with 200 and no token, saying who it is', async () => {
    const { base } = await started()
    const r = await fetch(`${base}/health`)
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ ok: true, ready: true, name: 'leafworks', version: '9.9.9' })
  })

  it('answers /health with 503 until the window can take calls', async () => {
    let ready = false
    const { base } = await started({ ready: () => ready })
    expect((await fetch(`${base}/health`)).status).toBe(503)
    ready = true
    expect((await fetch(`${base}/health`)).status).toBe(200)
  })

  it('falls back to a free port when the one it asks for is taken', async () => {
    const taken = createServer()
    await new Promise<void>((r) => taken.listen(0, '127.0.0.1', r))
    const busy = (taken.address() as { port: number }).port
    try {
      const { s, base } = await started({ port: undefined, preferredPort: busy })
      expect(s.endpoint()!.port).not.toBe(busy)
      expect((await fetch(`${base}/health`)).status).toBe(200)
    } finally {
      taken.close()
    }
  })

  it('wants the token, no Origin and a local Host', async () => {
    const { base, token } = await started()
    expect((await rpc(base, null)).status).toBe(401)
    expect((await rpc(base, 'wrong-token')).status).toBe(401)
    expect((await rpc(base, token, { Origin: 'http://evil.example' })).status).toBe(403)
    expect((await rpc(base, token)).status).toBe(200)
    expect((await fetch(`${base}/mcp`, { method: 'GET', headers: { Authorization: `Bearer ${token}` } })).status).toBe(405)
    expect((await fetch(`${base}/elsewhere`)).status).toBe(404)
    // A request for another host name (DNS rebinding) is refused.
    const status = await new Promise<number>((resolve, reject) => {
      const port = Number(new URL(base).port)
      import('node:http').then(({ request }) => {
        const req = request({ host: '127.0.0.1', port, path: '/health', headers: { Host: 'evil.example' } }, (res) => resolve(res.statusCode ?? 0))
        req.on('error', reject)
        req.end()
      })
    })
    expect(status).toBe(403)
  })

  it('listens on 127.0.0.1 only', async () => {
    const { s } = await started()
    expect(s.endpoint()).toBeTruthy()
    // Reaching it through another interface is not possible: the socket is bound to the loopback address.
    const { networkInterfaces } = await import('node:os')
    const other = Object.values(networkInterfaces()).flat().find((i) => i && !i.internal && i.family === 'IPv4')
    if (other) await expect(fetch(`http://${other.address}:${s.endpoint()!.port}/health`, { signal: AbortSignal.timeout(1500) })).rejects.toThrow()
  })

  it('names the AI app from X-Works-Client and carries the run from X-Press-Run', async () => {
    const { base, token } = await started()
    const call = (headers: Record<string, string>) => rpc(base, token, headers, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_context', arguments: {} } }).then(json)
    const named = await call({ 'X-Works-Client': 'claude-code', 'X-Press-Run': 'r_abc' })
    expect(JSON.parse(named.result.content[0].text)).toEqual({ args: {}, meta: { client: 'Claude Code', runId: 'r_abc' } })
    const anon = await call({})
    expect(JSON.parse(anon.result.content[0].text).meta).toEqual({ client: 'Agent' })
  })

  it('refuses a body over 32 MB without reading it all into memory', async () => {
    const { base, token } = await started()
    const r = await fetch(`${base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: Buffer.alloc(33 * 1024 * 1024, 32) })
    expect(r.status).toBe(413)
  })

  it('removes agent.json when it stops and keeps agent-tools.json', async () => {
    const { s, d } = await started()
    await s.stop()
    expect(existsSync(join(d, 'agent.json'))).toBe(false)
    expect(existsSync(join(d, 'agent-tools.json'))).toBe(true)
  })

  it('keeps the token of a run that did not stop cleanly, so a connector holding it still works', async () => {
    const first = await started()
    const token = first.token
    // Simulate a crash: the server goes away but agent.json stays.
    await new Promise<void>((r) => (first.s as unknown as { server: { close(cb: () => void): void } }).server.close(() => r()))
    ;(first.s as unknown as { server: null; current: null }).server = null
    ;(first.s as unknown as { server: null; current: null }).current = null
    const second = await started({ dir: first.d })
    expect(second.token).toBe(token)
  })
})
