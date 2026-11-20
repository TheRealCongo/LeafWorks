// Ported from RoadWorks src/shared/agent/mcpProtocol.ts (2.2.5).
// Changed for Press: toolList reads a tool's `group` (Press's ToolDef has no `write` flag), and the comments say Press.
import type { ToolDef } from './tools'

/**
 * Minimal MCP (Model Context Protocol) server over Streamable HTTP, stateless, JSON responses.
 * Shared by the desktop app's local server and the hub. Handles initialize, ping, tools/list,
 * tools/call, and empty resources/prompts lists; notifications get HTTP 202.
 */

export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

export type ToolContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

export interface ToolResult {
  content: ToolContent[]
  isError?: boolean
}

export interface McpHost<Meta> {
  serverInfo: { name: string; version: string }
  instructions: string
  tools(meta: Meta): ToolDef[]
  call(name: string, args: Record<string, unknown>, meta: Meta): Promise<ToolResult>
}

interface Rpc {
  jsonrpc?: unknown
  id?: unknown
  method?: unknown
  params?: unknown
}

const err = (id: unknown, code: number, message: string): Record<string, unknown> => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })

/** Friendly agent name from the MCP client's self-description (initialize's clientInfo.name). */
export function clientLabel(name: unknown): string {
  const n = String(name ?? '').toLowerCase()
  if (n.includes('claude-code') || n === 'claude code') return 'Claude Code'
  if (n.includes('claude')) return 'Claude'
  if (n.includes('codex')) return 'Codex'
  if (n.includes('cursor')) return 'Cursor'
  const s = String(name ?? '').trim()
  return s ? s.slice(0, 40) : 'Agent'
}

/** The tools/list result for these tool definitions. */
export function toolList(defs: ToolDef[]): unknown[] {
  return defs.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: { title: t.title, readOnlyHint: t.group === 'read' || t.group === 'pdf-read', destructiveHint: t.name === 'delete_blocks' }
  }))
}

/** What a closed Press is answered from: initialize's server info and instructions, plus the tools/list result. */
export interface ToolsFile {
  version: string
  name: string
  instructions: string
  tools: unknown[]
}

/** The content of agent-tools.json (written by the running app) and agent-tools.default.json (shipped in the build). */
export function toolsFileOf(serverInfo: { name: string; version: string }, instructions: string, defs: ToolDef[]): ToolsFile {
  return { version: serverInfo.version, name: serverInfo.name, instructions, tools: toolList(defs) }
}

async function one<Meta>(msg: Rpc, host: McpHost<Meta>, meta: Meta): Promise<Record<string, unknown> | null> {
  if (typeof msg !== 'object' || msg === null || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return err(msg?.id, -32600, 'Invalid request')
  const isNotification = !('id' in msg)
  const params = (typeof msg.params === 'object' && msg.params !== null ? msg.params : {}) as Record<string, unknown>
  const ok = (result: unknown): Record<string, unknown> => ({ jsonrpc: '2.0', id: msg.id, result })
  switch (msg.method) {
    case 'initialize': {
      const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
      return ok({
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: host.serverInfo,
        instructions: host.instructions
      })
    }
    case 'ping':
      return isNotification ? null : ok({})
    case 'tools/list':
      return ok({ tools: toolList(host.tools(meta)) })
    case 'tools/call': {
      const name = typeof params.name === 'string' ? params.name : ''
      if (!host.tools(meta).some((t) => t.name === name)) return err(msg.id, -32602, `Unknown tool: ${name}`)
      const args = (typeof params.arguments === 'object' && params.arguments !== null ? params.arguments : {}) as Record<string, unknown>
      try {
        return ok(await host.call(name, args, meta))
      } catch (e) {
        return ok({ content: [{ type: 'text', text: (e as Error)?.message ?? String(e) }], isError: true })
      }
    }
    case 'resources/list':
      return ok({ resources: [] })
    case 'resources/templates/list':
      return ok({ resourceTemplates: [] })
    case 'prompts/list':
      return ok({ prompts: [] })
    // Some clients send these whatever the server offers; Works Connector gives the same answers while Press is closed.
    case 'logging/setLevel':
      return isNotification ? null : ok({})
    case 'completion/complete':
      return isNotification ? null : ok({ completion: { values: [] } })
    default:
      if (isNotification) return null
      return err(msg.id, -32601, `Method not found: ${msg.method}`)
  }
}

/** Handles one POST body. Returns the HTTP status and the JSON body (null = 202 with no body). */
export async function handleMcp<Meta>(payload: unknown, host: McpHost<Meta>, meta: Meta): Promise<{ status: number; body: unknown }> {
  if (Array.isArray(payload)) {
    const out = (await Promise.all(payload.map((m) => one(m as Rpc, host, meta)))).filter(Boolean)
    return out.length ? { status: 200, body: out } : { status: 202, body: null }
  }
  const r = await one(payload as Rpc, host, meta)
  return r ? { status: 200, body: r } : { status: 202, body: null }
}

export function textResult(value: unknown): ToolResult {
  return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 1) }] }
}

export function errorResult(message: string): ToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}
