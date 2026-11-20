// Helpers for the agent end-to-end tests: find the running Press's endpoint (agent.json in its user-data folder) and talk
// to its MCP server from the test process over HTTP with the token.
import { readFileSync } from 'fs'
import { join } from 'path'
import { expect } from '@playwright/test'

export interface Endpoint {
  port: number
  token: string
  pid: number
  version: string
  launch: string[]
}

/** Waits for agent.json and for /health to answer 200 (the window can take tool calls). */
export async function agentEndpoint(userData: string): Promise<Endpoint> {
  let e: Endpoint | null = null
  await expect
    .poll(
      async () => {
        try {
          e = JSON.parse(readFileSync(join(userData, 'agent.json'), 'utf8')) as Endpoint
          const r = await fetch(`http://127.0.0.1:${e.port}/health`)
          return r.status
        } catch {
          return 0
        }
      },
      { timeout: 30_000 }
    )
    .toBe(200)
  return e!
}

export interface Reply {
  status: number
  json: any
}

/** One JSON-RPC request. */
export async function rpc(e: Endpoint, method: string, params?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  const r = await fetch(`http://127.0.0.1:${e.port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${e.token}`, 'X-Works-Client': 'Test client', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  })
  const text = await r.text()
  return { status: r.status, json: text ? JSON.parse(text) : null }
}

export interface ToolReply {
  isError: boolean
  text: string
  /** The text parsed as JSON, or null when it is not JSON. */
  data: any
}

/** Calls a tool and unwraps the content. */
export async function callTool(e: Endpoint, name: string, args: Record<string, unknown> = {}, headers: Record<string, string> = {}): Promise<ToolReply> {
  const r = await rpc(e, 'tools/call', { name, arguments: args }, headers)
  const result = r.json?.result
  if (!result) throw new Error(`tools/call ${name} gave no result: ${JSON.stringify(r.json)}`)
  const first = (result.content as { type: string; text?: string }[]).find((c) => c.type === 'text')
  const text = first?.text ?? ''
  let data: unknown = null
  try {
    data = JSON.parse(text)
  } catch {
    data = null
  }
  return { isError: result.isError === true, text, data }
}
