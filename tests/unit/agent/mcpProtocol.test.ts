// Ported from RoadWorks tests/unit/agent/connector.test.ts and shim.test.ts (2.2.5): the tests that exercise
// mcpProtocol.ts. Planner's server, shim and bridge tests stay in Planner; Press tests those in brief 05's main code.
import { describe, expect, it } from 'vitest'
import {
  PROTOCOL_VERSIONS,
  clientLabel,
  errorResult,
  handleMcp,
  textResult,
  toolList,
  toolsFileOf,
  type McpHost,
  type ToolResult
} from '@shared/agent/mcpProtocol'
import { INSTRUCTIONS, SERVER_NAME, TOOLS, type ToolDef } from '@shared/agent/tools'

interface Meta {
  client: string
}
const META: Meta = { client: 'x' }

const DEMO: ToolDef[] = [
  {
    name: 'get_context',
    title: 'Get context',
    description: 'Reads the context.',
    inputSchema: { type: 'object', properties: {} },
    group: 'read'
  },
  {
    name: 'insert_markdown',
    title: 'Insert Markdown',
    description: 'Inserts blocks.',
    inputSchema: { type: 'object', properties: { markdown: { type: 'string' } }, required: ['markdown'] },
    group: 'write'
  },
  {
    name: 'delete_blocks',
    title: 'Delete blocks',
    description: 'Deletes blocks.',
    inputSchema: { type: 'object', properties: {} },
    group: 'write'
  }
]

function host(
  call: McpHost<Meta>['call'] = async (name) => ({ content: [{ type: 'text', text: `ran ${name}` }] }),
  tools: ToolDef[] = DEMO
): McpHost<Meta> {
  return {
    serverInfo: { name: 'leafworks', version: '9.9.9' },
    instructions: 'Use LeafWorks tools.',
    tools: () => tools,
    call
  }
}

const rpc = (method: string, params?: unknown, id: unknown = 1): unknown => ({ jsonrpc: '2.0', id, method, params })
const post = async (body: unknown, h: McpHost<Meta> = host()): Promise<{ status: number; body: unknown }> =>
  handleMcp(body, h, META)
const result = async (method: string, params?: unknown, id: unknown = 1): Promise<unknown> => (await post(rpc(method, params, id))).body

describe('initialize', () => {
  it('answers with the server info, instructions and the tools capability', async () => {
    expect(await result('initialize', { protocolVersion: '2025-06-18' })).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'leafworks', version: '9.9.9' },
        instructions: 'Use LeafWorks tools.'
      }
    })
  })

  it('supports the four protocol versions and offers the newest to a client that asks for another', async () => {
    expect(PROTOCOL_VERSIONS).toEqual(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'])
    for (const v of PROTOCOL_VERSIONS) {
      const r = (await result('initialize', { protocolVersion: v })) as { result: { protocolVersion: string } }
      expect(r.result.protocolVersion).toBe(v)
    }
    const old = (await result('initialize', { protocolVersion: '1999-01-01' })) as { result: { protocolVersion: string } }
    expect(old.result.protocolVersion).toBe('2025-11-25')
    const none = (await result('initialize')) as { result: { protocolVersion: string } }
    expect(none.result.protocolVersion).toBe('2025-11-25')
  })
})

describe('ping, notifications and requests it does not know', () => {
  it('answers ping with an empty result and says nothing to a ping notification', async () => {
    expect(await result('ping', undefined, 5)).toEqual({ jsonrpc: '2.0', id: 5, result: {} })
    expect(await post({ jsonrpc: '2.0', method: 'ping' })).toEqual({ status: 202, body: null })
  })

  it('gives notifications HTTP 202 and no body', async () => {
    expect(await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).toEqual({ status: 202, body: null })
    expect(await post({ jsonrpc: '2.0', method: 'notifications/cancelled', params: {} })).toEqual({ status: 202, body: null })
  })

  it('answers the list methods and the optional ones the same way a closed LeafWorks is answered', async () => {
    expect(await result('prompts/list')).toEqual({ jsonrpc: '2.0', id: 1, result: { prompts: [] } })
    expect(await result('resources/list')).toEqual({ jsonrpc: '2.0', id: 1, result: { resources: [] } })
    expect(await result('resources/templates/list')).toEqual({ jsonrpc: '2.0', id: 1, result: { resourceTemplates: [] } })
    expect(await result('logging/setLevel')).toEqual({ jsonrpc: '2.0', id: 1, result: {} })
    expect(await result('completion/complete')).toEqual({ jsonrpc: '2.0', id: 1, result: { completion: { values: [] } } })
  })

  it('refuses unknown methods with -32601 and says nothing to notifications', async () => {
    expect(await result('sampling/createMessage', {}, 7)).toEqual({
      jsonrpc: '2.0',
      id: 7,
      error: { code: -32601, message: 'Method not found: sampling/createMessage' }
    })
    expect(await post({ jsonrpc: '2.0', method: 'logging/setLevel', params: { level: 'info' } })).toEqual({
      status: 202,
      body: null
    })
    expect(await post({ jsonrpc: '2.0', method: 'something/else' })).toEqual({ status: 202, body: null })
  })

  it('refuses a request that is not JSON-RPC 2.0', async () => {
    const bad = { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } }
    expect((await post({ id: 3, method: 'ping' })).body).toEqual({ ...bad, id: 3 })
    expect((await post({ jsonrpc: '1.0', id: 3, method: 'ping' })).body).toEqual({ ...bad, id: 3 })
    expect((await post({ jsonrpc: '2.0', id: 3 })).body).toEqual({ ...bad, id: 3 })
    expect((await post('ping')).body).toEqual(bad)
    expect((await post(null)).body).toEqual(bad)
  })
})

describe('tools/list', () => {
  it('lists the host tools with name, title, description, schema and annotations', async () => {
    const r = (await result('tools/list')) as { result: { tools: Record<string, unknown>[] } }
    expect(r.result.tools.map((t) => t.name)).toEqual(['get_context', 'insert_markdown', 'delete_blocks'])
    expect(r.result.tools[1]).toEqual({
      name: 'insert_markdown',
      title: 'Insert Markdown',
      description: 'Inserts blocks.',
      inputSchema: DEMO[1].inputSchema,
      annotations: { title: 'Insert Markdown', readOnlyHint: false, destructiveHint: false }
    })
  })

  it("marks read and pdf-read tools read-only and delete_blocks destructive (LeafWorks' groups, not Planner's write flag)", () => {
    const list = toolList(TOOLS) as { name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }[]
    for (const t of TOOLS) {
      const a = list.find((x) => x.name === t.name)!.annotations
      expect(a.readOnlyHint).toBe(t.group === 'read' || t.group === 'pdf-read')
      expect(a.destructiveHint).toBe(t.name === 'delete_blocks')
    }
  })

  it('is what agent-tools.json holds: the server name and version, the instructions and the same tools', async () => {
    const h = host()
    const file = toolsFileOf(h.serverInfo, h.instructions, DEMO)
    expect(Object.keys(file)).toEqual(['version', 'name', 'instructions', 'tools'])
    expect(file).toMatchObject({ version: '9.9.9', name: 'leafworks', instructions: 'Use LeafWorks tools.' })
    const listed = (await post(rpc('tools/list'), h)).body as { result: { tools: unknown[] } }
    expect(file.tools).toEqual(listed.result.tools)
  })

  it("serves LeafWorks' own tools and instructions", async () => {
    const h: McpHost<Meta> = { serverInfo: { name: SERVER_NAME, version: '1.0.0' }, instructions: INSTRUCTIONS, tools: () => TOOLS, call: host().call }
    const init = (await post(rpc('initialize', { protocolVersion: '2025-11-25' }), h)).body as {
      result: { serverInfo: unknown; instructions: string }
    }
    expect(init.result.serverInfo).toEqual({ name: 'leafworks', version: '1.0.0' })
    expect(init.result.instructions).toBe(INSTRUCTIONS)
    const list = (await post(rpc('tools/list'), h)).body as { result: { tools: unknown[] } }
    expect(list.result.tools).toHaveLength(TOOLS.length)
  })
})

describe('tools/call', () => {
  it('runs the tool with its arguments and the caller meta, and returns what it returns', async () => {
    const seen: unknown[] = []
    const h = host(async (name, args, meta) => {
      seen.push([name, args, meta])
      return { content: [{ type: 'text', text: 'done' }] }
    })
    const r = await post(rpc('tools/call', { name: 'insert_markdown', arguments: { markdown: '0-0. New.' } }), h)
    expect(r).toEqual({ status: 200, body: { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'done' }] } } })
    expect(seen).toEqual([['insert_markdown', { markdown: '0-0. New.' }, META]])
  })

  it('passes empty arguments when there are none', async () => {
    const seen: unknown[] = []
    const h = host(async (_n, args) => {
      seen.push(args)
      return { content: [] }
    })
    await post(rpc('tools/call', { name: 'get_context' }), h)
    await post(rpc('tools/call', { name: 'get_context', arguments: null }), h)
    expect(seen).toEqual([{}, {}])
  })

  it('refuses a tool the host does not list, with -32602', async () => {
    expect(await result('tools/call', { name: 'format_disk', arguments: {} }, 4)).toEqual({
      jsonrpc: '2.0',
      id: 4,
      error: { code: -32602, message: 'Unknown tool: format_disk' }
    })
    expect(((await result('tools/call', {})) as { error: { message: string } }).error.message).toBe('Unknown tool: ')
  })

  it('turns a thrown error into an error result with the message, never a stack', async () => {
    const h = host(async () => {
      throw new Error('Quote "save often" appears 3 times; add "occurrence" (1-3) or use a label.')
    })
    const r = (await post(rpc('tools/call', { name: 'get_context' }), h)).body as { result: ToolResult }
    expect(r.result).toEqual({
      content: [{ type: 'text', text: 'Quote "save often" appears 3 times; add "occurrence" (1-3) or use a label.' }],
      isError: true
    })
    const odd = host(async () => Promise.reject('plain text'))
    const o = (await post(rpc('tools/call', { name: 'get_context' }), odd)).body as { result: ToolResult }
    expect(o.result).toEqual({ content: [{ type: 'text', text: 'plain text' }], isError: true })
  })

  it('asks the host for its tools each time, so a changing list is respected', async () => {
    let tools = DEMO.slice(0, 1)
    const h: McpHost<Meta> = { ...host(), tools: () => tools }
    expect(((await post(rpc('tools/call', { name: 'insert_markdown' }), h)).body as { error?: unknown }).error).toBeDefined()
    tools = DEMO
    expect(((await post(rpc('tools/call', { name: 'insert_markdown' }), h)).body as { error?: unknown }).error).toBeUndefined()
  })
})

describe('batches', () => {
  it('answers each request in a batch and leaves out the answers to notifications', async () => {
    const r = await post([rpc('ping', undefined, 1), { jsonrpc: '2.0', method: 'notifications/initialized' }, rpc('tools/list', undefined, 2)])
    expect(r.status).toBe(200)
    const body = r.body as { id: number }[]
    expect(body.map((x) => x.id)).toEqual([1, 2])
  })

  it('gives 202 when a batch holds only notifications', async () => {
    expect(await post([{ jsonrpc: '2.0', method: 'notifications/initialized' }])).toEqual({ status: 202, body: null })
  })
})

describe('clientLabel', () => {
  it("names the AI app from the client's own description, as the activity list shows it", () => {
    expect(clientLabel('claude-code')).toBe('Claude Code')
    expect(clientLabel('Claude Code')).toBe('Claude Code')
    expect(clientLabel('claude-ai')).toBe('Claude')
    expect(clientLabel('codex-mcp-client')).toBe('Codex')
    expect(clientLabel('cursor-vscode')).toBe('Cursor')
    expect(clientLabel('my-agent')).toBe('my-agent')
    expect(clientLabel('x'.repeat(60))).toBe('x'.repeat(40))
  })

  it('falls back to Agent', () => {
    expect(clientLabel(undefined)).toBe('Agent')
    expect(clientLabel(null)).toBe('Agent')
    expect(clientLabel('   ')).toBe('Agent')
  })
})

describe('results', () => {
  it('textResult keeps a string and writes anything else as JSON', () => {
    expect(textResult('hello')).toEqual({ content: [{ type: 'text', text: 'hello' }] })
    expect(textResult({ ok: true })).toEqual({ content: [{ type: 'text', text: '{\n "ok": true\n}' }] })
  })

  it('errorResult marks the result as an error', () => {
    expect(errorResult('No such document.')).toEqual({ content: [{ type: 'text', text: 'No such document.' }], isError: true })
  })
})
