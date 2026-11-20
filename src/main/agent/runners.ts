// The Agent panel's runners, ported from RoadWorks src/main/agent/runners.ts (2.2.5): Claude Code and Codex as
// child processes, an Anthropic or OpenAI-compatible endpoint through a tool loop, or a custom command. Every run
// reaches Press through its own MCP server, so it is subject to the Agents switch like any other agent. No Electron
// imports; main passes what it knows in RunnerEnv.
import { spawn, type ChildProcess } from 'child_process'
import { promises as fsp } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { AgentRunEvent, AgentRunRequest } from '@shared/api'
import type { McpHost, ToolResult } from '@shared/agent/mcpProtocol'
import { INSTRUCTIONS, SERVER_NAME, TOOLS } from '@shared/agent/tools'
import type { AgentEndpoint, CallMeta } from './server'
import { which } from './which'

export interface RunnerEnv {
  /** The program that runs Press, and the arguments that make it run the `mcp` command. */
  exe: string
  mcpArgs: string[]
  endpoint(): AgentEndpoint | null
  host: McpHost<CallMeta>
  emit(e: AgentRunEvent): void
  endpointKey(): Promise<string | null>
}

const running = new Map<string, { child?: ChildProcess; abort?: AbortController }>()
const RUNNER_NAMES: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', endpoint: 'Endpoint', custom: 'Agent' }
const RUN_ID = /^[0-9A-Za-z_-]{1,64}$/
const PRIVATE = { encoding: 'utf8', mode: 0o600 } as const

/** Quotes one argument for cmd.exe when a .cmd launcher forces a shell. */
function winQuote(a: string): string {
  return /[\s"&|<>^]/.test(a) ? '"' + a.replace(/"/g, '""') + '"' : a
}

/** A run's scratch folder: unguessable, and the files in it carry the server's token, so only this user may read them. */
function runDir(): Promise<string> {
  return fsp.mkdtemp(join(tmpdir(), 'press-agent-'))
}

/** Reads one line of Claude Code's stream-json or Codex's --json into events for the panel. */
export function parseLine(runId: string, line: string): AgentRunEvent[] {
  let j: any // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    j = JSON.parse(line)
  } catch {
    return line.trim() ? [{ runId, kind: 'text', text: line }] : []
  }
  const out: AgentRunEvent[] = []
  if (j.type === 'assistant' && Array.isArray(j.message?.content)) {
    for (const c of j.message.content) {
      if (c.type === 'text' && c.text?.trim()) out.push({ runId, kind: 'text', text: c.text })
      if (c.type === 'tool_use') out.push({ runId, kind: 'tool', tool: String(c.name).replace(/^mcp__leafworks__/, '') })
    }
  } else if (j.type === 'result') {
    out.push({ runId, kind: 'done', ok: !j.is_error, text: typeof j.result === 'string' ? j.result : undefined })
  }
  const item = j.item ?? j.msg
  if (j.type === 'item.completed' && item) {
    if (item.type === 'agent_message' && item.text) out.push({ runId, kind: 'text', text: item.text })
    if (item.type === 'mcp_tool_call') out.push({ runId, kind: 'tool', tool: String(item.tool ?? item.name ?? 'tool'), ok: item.status !== 'failed' })
    if (item.type === 'error' && item.message) out.push({ runId, kind: 'error', text: item.message })
  } else if (j.type === 'turn.failed' || j.type === 'error') {
    out.push({ runId, kind: 'error', text: String(j.error?.message ?? j.message ?? 'failed') })
  }
  return out
}

/** Claude Code over HTTP MCP: Press's tools only, the prompt on stdin, stream-json out. */
async function claudeArgs(req: AgentRunRequest, ep: AgentEndpoint, dir: string): Promise<{ cmd: string; args: string[] }> {
  const exe = which('claude')
  if (!exe) throw new Error('Claude Code (the claude command) is not installed or not on PATH. Choose another agent in the panel.')
  const cfg = join(dir, 'mcp.json')
  await fsp.writeFile(
    cfg,
    JSON.stringify({
      mcpServers: {
        [SERVER_NAME]: {
          type: 'http',
          url: `http://127.0.0.1:${ep.port}/mcp`,
          headers: { Authorization: `Bearer ${ep.token}`, 'X-Works-Client': 'Claude Code', 'X-Press-Run': req.runId }
        }
      }
    }),
    PRIVATE
  )
  return { cmd: exe, args: ['-p', '--output-format', 'stream-json', '--verbose', '--mcp-config', cfg, '--strict-mcp-config', '--allowedTools', `mcp__${SERVER_NAME}`, '--max-turns', '40'] }
}

/** Codex exec through the stdio command (`LeafWorks.exe mcp`): Codex's MCP support is stdio first. */
function codexArgs(req: AgentRunRequest, env: RunnerEnv): { cmd: string; args: string[] } {
  const exe = which('codex')
  if (!exe) throw new Error('Codex (the codex command) is not installed or not on PATH. Choose another agent in the panel.')
  const toml = (v: string): string => JSON.stringify(v)
  const entry = `mcp_servers.${SERVER_NAME}`
  const args = env.mcpArgs
  const envVars = { PRESS_RUN_ID: req.runId, PRESS_CLIENT: 'Codex' }
  return {
    cmd: exe,
    args: [
      'exec', '--json', '--skip-git-repo-check', '--sandbox', 'read-only',
      '-c', `${entry}.command=${toml(env.exe)}`,
      '-c', `${entry}.args=[${args.map(toml).join(',')}]`,
      '-c', `${entry}.env={${Object.entries(envVars).map(([k, v]) => `${k}=${toml(v)}`).join(',')}}`,
      '-c', `${entry}.startup_timeout_sec=30`,
      '-c', `${entry}.tool_timeout_sec=180`,
      '-c', 'approval_policy="never"',
      '-'
    ]
  }
}

async function runProcess(req: AgentRunRequest, env: RunnerEnv, cmd: string, args: string[], shell: boolean, dir: string): Promise<void> {
  // `shell` means `cmd` is a whole command line (the custom runner); a .cmd or .bat launcher needs a shell too, but
  // its path and arguments are quoted one by one.
  const launcher = !shell && process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd)
  const child = spawn(launcher ? winQuote(cmd) : cmd, launcher ? args.map(winQuote) : args, {
    cwd: dir,
    shell: shell || launcher,
    // On POSIX the child leads its own process group, so Stop can end the shell and the program it started together.
    detached: process.platform !== 'win32',
    windowsHide: true,
    env: { ...process.env, PRESS_RUN_ID: req.runId }
  })
  running.set(req.runId, { child })
  child.stdin?.end(req.prompt)
  let buf = ''
  let finalText: string | undefined
  let sawDone = false
  const onData = (chunk: Buffer): void => {
    buf += chunk.toString('utf8')
    let i: number
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      for (const ev of parseLine(req.runId, line)) {
        if (ev.kind === 'done') {
          sawDone = true
          finalText = ev.text
        } else env.emit(ev)
        if (ev.kind === 'text') finalText = ev.text
      }
    }
  }
  child.stdout?.on('data', onData)
  let errText = ''
  child.stderr?.on('data', (c: Buffer) => {
    errText = (errText + c.toString('utf8')).slice(-4000)
  })
  await new Promise<void>((resolve) => {
    child.on('error', (e) => {
      env.emit({ runId: req.runId, kind: 'error', text: e.message })
      resolve()
    })
    child.on('close', (code) => {
      if (buf.trim()) onData(Buffer.from('\n'))
      const ok = code === 0
      if (!ok && !sawDone && errText.trim()) env.emit({ runId: req.runId, kind: 'error', text: errText.trim().split('\n').slice(-6).join('\n') })
      env.emit({ runId: req.runId, kind: 'done', ok: ok || sawDone, text: finalText })
      resolve()
    })
  })
}

const asText = (r: ToolResult): string => r.content.map((c) => (c.type === 'text' ? c.text : '[a picture was shown to the user]')).join('\n').slice(0, 60_000)

/** An OpenAI-compatible (/chat/completions) or Anthropic Messages endpoint with a tool loop over Press's tools. */
async function runEndpoint(req: AgentRunRequest, env: RunnerEnv): Promise<void> {
  const cfg = req.runner.endpoint
  if (!cfg.baseUrl.trim() || !cfg.model.trim()) throw new Error('Set the endpoint address and model in the Agent panel first.')
  const key = (await env.endpointKey()) ?? ''
  const abort = new AbortController()
  running.set(req.runId, { abort })
  const meta: CallMeta = { client: cfg.name || 'Endpoint', runId: req.runId }
  const base = cfg.baseUrl.replace(/\/+$/, '')
  let last = ''
  try {
    if (cfg.api === 'anthropic') {
      const messages: unknown[] = [{ role: 'user', content: req.prompt }]
      for (let turn = 0; turn < 25; turn++) {
        const res = await fetch(base + '/v1/messages', {
          method: 'POST',
          signal: abort.signal,
          headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: cfg.model, max_tokens: 4096, system: INSTRUCTIONS, tools: TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })), messages })
        })
        if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 300)}`)
        const j = (await res.json()) as { content?: { type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }[] }
        messages.push({ role: 'assistant', content: j.content })
        const uses = (j.content ?? []).filter((c) => c.type === 'tool_use')
        for (const c of j.content ?? []) if (c.type === 'text' && c.text?.trim()) env.emit({ runId: req.runId, kind: 'text', text: (last = c.text) })
        if (!uses.length) break
        const results: unknown[] = []
        for (const u of uses) {
          env.emit({ runId: req.runId, kind: 'tool', tool: u.name! })
          const r = await env.host.call(u.name!, u.input ?? {}, meta)
          results.push({
            type: 'tool_result',
            tool_use_id: u.id,
            is_error: !!r.isError,
            content: r.content.map((c) => (c.type === 'text' ? { type: 'text', text: c.text } : { type: 'image', source: { type: 'base64', media_type: c.mimeType, data: c.data } }))
          })
        }
        messages.push({ role: 'user', content: results })
      }
    } else {
      const messages: unknown[] = [{ role: 'system', content: INSTRUCTIONS }, { role: 'user', content: req.prompt }]
      for (let turn = 0; turn < 25; turn++) {
        const res = await fetch(base + '/chat/completions', {
          method: 'POST',
          signal: abort.signal,
          headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
          body: JSON.stringify({ model: cfg.model, messages, tools: TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } })) })
        })
        if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 300)}`)
        const j = (await res.json()) as { choices?: { message?: { content?: string; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[] }
        const m = j.choices?.[0]?.message
        if (!m) throw new Error('the endpoint returned no message')
        messages.push(m)
        if (m.content?.trim()) env.emit({ runId: req.runId, kind: 'text', text: (last = m.content) })
        if (!m.tool_calls?.length) break
        for (const call of m.tool_calls) {
          let args: Record<string, unknown> = {}
          try {
            args = JSON.parse(call.function.arguments || '{}')
          } catch {
            args = {}
          }
          env.emit({ runId: req.runId, kind: 'tool', tool: call.function.name })
          const r = await env.host.call(call.function.name, args, meta)
          messages.push({ role: 'tool', tool_call_id: call.id, content: asText(r) })
        }
      }
    }
    env.emit({ runId: req.runId, kind: 'done', ok: true, text: last })
  } catch (e) {
    if (abort.signal.aborted) env.emit({ runId: req.runId, kind: 'done', ok: false, text: 'Stopped.' })
    else {
      env.emit({ runId: req.runId, kind: 'error', text: (e as Error).message })
      env.emit({ runId: req.runId, kind: 'done', ok: false })
    }
  }
}

export async function startRun(req: AgentRunRequest, env: RunnerEnv): Promise<void> {
  const ep = env.endpoint()
  env.emit({ runId: req.runId, kind: 'start', runner: RUNNER_NAMES[req.runner.kind] ?? req.runner.kind })
  let dir: string | null = null
  try {
    // The id comes from the window; it names headers and the running-map entry, so it is kept to what newId() makes.
    if (typeof req.runId !== 'string' || !RUN_ID.test(req.runId)) throw new Error('The run id is not valid.')
    if (!ep) throw new Error("LeafWorks' agent server is not running.")
    if (req.runner.kind === 'endpoint') return void (await runEndpoint(req, env))
    dir = await runDir()
    if (req.runner.kind === 'claude') {
      const { cmd, args } = await claudeArgs(req, ep, dir)
      return void (await runProcess(req, env, cmd, args, false, dir))
    }
    if (req.runner.kind === 'codex') {
      const { cmd, args } = codexArgs(req, env)
      return void (await runProcess(req, env, cmd, args, false, dir))
    }
    // Custom: a command line with {mcp_config} (a Claude-style JSON file for the HTTP server) and {prompt_file}.
    const cfg = join(dir, 'mcp.json')
    await fsp.writeFile(
      cfg,
      JSON.stringify({ mcpServers: { [SERVER_NAME]: { type: 'http', url: `http://127.0.0.1:${ep.port}/mcp`, headers: { Authorization: `Bearer ${ep.token}`, 'X-Works-Client': 'Agent', 'X-Press-Run': req.runId } } } }, null, 2),
      PRIVATE
    )
    const promptFile = join(dir, 'prompt.txt')
    await fsp.writeFile(promptFile, req.prompt, PRIVATE)
    const line = req.runner.customCommand.replace(/\{mcp_config\}/g, winQuote(cfg)).replace(/\{prompt_file\}/g, winQuote(promptFile))
    if (!line.trim()) throw new Error('Set the custom command in the Agent panel first.')
    await runProcess(req, env, line, [], true, dir)
  } catch (e) {
    env.emit({ runId: req.runId, kind: 'error', text: (e as Error).message })
    env.emit({ runId: req.runId, kind: 'done', ok: false })
  } finally {
    running.delete(req.runId)
    if (dir) void fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

export function stopRun(runId: string): void {
  const r = running.get(runId)
  if (!r) return
  r.abort?.abort()
  if (r.child && !r.child.killed) killTree(r.child)
}

/**
 * Ends a run's whole process tree. A command line runs under a shell (spawn with shell: true), so the child Press holds
 * is the shell, not the program: ending only that leaves the program running, still holding the output pipe, and the
 * run never finishes. Windows: taskkill /t. POSIX: the whole process group (see `detached` in runProcess), with a kill
 * for anything that ignores the first signal.
 */
function killTree(child: ChildProcess): void {
  const pid = child.pid
  if (!pid) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true })
    return
  }
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    child.kill('SIGTERM')
  }
  setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      // The group is gone.
    }
  }, 3000).unref()
}

export function runnerAvailable(): Record<string, boolean> {
  return { claude: !!which('claude'), codex: !!which('codex'), endpoint: true, custom: true }
}
