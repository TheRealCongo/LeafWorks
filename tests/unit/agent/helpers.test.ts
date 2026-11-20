import { describe, expect, it } from 'vitest'
import { localAnswer } from '../../../src/agent-shim/press-mcp'
import { toolsFileOf } from '@shared/agent/mcpProtocol'
import { INSTRUCTIONS, SERVER_NAME, TOOLS } from '@shared/agent/tools'
import { samePath } from '@shared/agent/outPath'
import { templateText, longDate, TEMPLATES } from '@shared/agent/templates'
import { agentAuthor, personAuthor } from '@shared/agent/author'
import { getMeta } from '@shared/tg/model'
import { parseTg } from '@shared/tg/parse'
import { preflightSource } from '@shared/preflight/source'
import { which } from '../../../src/main/agent/which'
import { parseLine } from '../../../src/main/agent/runners'

// parseLine lives in a file that imports node modules only, so it loads here.

const saved = JSON.parse(JSON.stringify(toolsFileOf({ name: SERVER_NAME, version: '1.2.3' }, INSTRUCTIONS, TOOLS)))

describe('the stdio shim answers the handshake itself while LeafWorks is closed', () => {
  const rpc = (method: string, params?: unknown, id: unknown = 7) => ({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })

  it('initialize reports the saved name, version and instructions, and the version the AI app asked for', () => {
    const r = localAnswer(rpc('initialize', { protocolVersion: '2025-06-18' }), saved) as { id: number; result: any }
    expect(r.id).toBe(7)
    expect(r.result.protocolVersion).toBe('2025-06-18')
    expect(r.result.serverInfo).toEqual({ name: 'leafworks', version: '1.2.3' })
    expect(r.result.instructions).toBe(INSTRUCTIONS)
    expect((localAnswer(rpc('initialize', { protocolVersion: '1999-01-01' }), saved) as any).result.protocolVersion).toBe('2025-11-25')
  })

  it('tools/list returns the saved list; resources and prompts are empty; ping answers', () => {
    expect((localAnswer(rpc('tools/list'), saved) as any).result.tools).toHaveLength(TOOLS.length)
    expect((localAnswer(rpc('resources/list'), saved) as any).result).toEqual({ resources: [] })
    expect((localAnswer(rpc('prompts/list'), saved) as any).result).toEqual({ prompts: [] })
    expect((localAnswer(rpc('ping'), saved) as any).result).toEqual({})
  })

  it('a notification needs no answer, and a tool call needs LeafWorks', () => {
    expect(localAnswer({ jsonrpc: '2.0', method: 'notifications/initialized' }, saved)).toBeNull()
    expect(localAnswer(rpc('tools/call', { name: 'get_context', arguments: {} }), saved)).toBeUndefined()
    expect(localAnswer([rpc('ping')], saved)).toBeUndefined()
    expect(localAnswer(rpc('initialize'), null)).toBeUndefined()
  })
})

describe('comparing the paths of files', () => {
  it('knows the same file under either separator and any case', () => {
    expect(samePath('C:\\A\\b.pdf', 'c:/a/B.PDF')).toBe(true)
    expect(samePath('C:\\A\\b.pdf', 'C:\\A\\c.pdf')).toBe(false)
  })
})

describe('create_document templates', () => {
  const today = new Date(Date.UTC(2026, 9, 18))
  it('every template is valid TG Markdown with a title and no preflight errors', () => {
    for (const t of TEMPLATES) {
      const text = templateText(t, 'Notes for Alpha', {}, today)
      const doc = parseTg(text)
      expect(getMeta(doc, 'title'), t).toBe('Notes for Alpha')
      expect(preflightSource(doc).errors, `${t}: ${JSON.stringify(preflightSource(doc).issues)}`).toBe(0)
    }
  })

  it('puts the date in long form, lets meta override or add keys, and keeps the file\'s line endings', () => {
    expect(longDate(today)).toBe('18 October 2026')
    const text = templateText('memo', 'Memo', { author: 'A. Smith', date: '1 May 2026' }, today, '\r\n')
    expect(text).toContain('date: 1 May 2026')
    expect(text).toContain('author: A. Smith')
    expect(text.split('\r\n').length).toBeGreaterThan(5)
    expect(text.replace(/\r\n/g, '')).not.toContain('\n')
  })

  it('keeps a title with a line break on one line', () => {
    expect(templateText('blank', 'One\nTwo', {}, today)).toContain('title: One Two')
  })
})

describe('who an agent is in a document', () => {
  it('names the AI app, adds the owner, and keeps a colour for the ones it knows', () => {
    expect(agentAuthor('Claude Code', 'Sam')).toEqual({ id: 'agent:claude', name: "Claude Code (Sam's agent)", color: '#d97757', kind: 'agent' })
    expect(agentAuthor('', '')).toMatchObject({ id: 'agent:agent', name: 'Agent', kind: 'agent' })
    expect(agentAuthor('Some-Tool 2').id).toBe('agent:some')
    expect(personAuthor({ clientId: 'c1', name: 'Sam', color: '#fff' })).toEqual({ id: 'c1', name: 'Sam', color: '#fff', kind: 'person' })
  })
})

describe('finding a program on PATH', () => {
  it('uses PATHEXT on Windows and the plain name elsewhere, and finds nothing for a missing command', () => {
    expect(which('definitely-not-a-program-xyz', { PATH: '' }, 'linux')).toBeNull()
    expect(which('node', process.env)).toBeTruthy()
  })
})

describe("reading what the Agent panel's command-line runners print", () => {
  it('turns stream-json lines into text, tool and done events', () => {
    const text = parseLine('r1', JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', name: 'mcp__leafworks__get_outline' }] } }))
    expect(text).toEqual([{ runId: 'r1', kind: 'text', text: 'Looking.' }, { runId: 'r1', kind: 'tool', tool: 'get_outline' }])
    expect(parseLine('r1', JSON.stringify({ type: 'result', is_error: false, result: 'Done.' }))).toEqual([{ runId: 'r1', kind: 'done', ok: true, text: 'Done.' }])
  })

  it('reads Codex lines, and passes plain text through', () => {
    expect(parseLine('r1', JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Hi' } }))).toEqual([{ runId: 'r1', kind: 'text', text: 'Hi' }])
    expect(parseLine('r1', JSON.stringify({ type: 'item.completed', item: { type: 'mcp_tool_call', tool: 'preflight', status: 'failed' } }))).toEqual([{ runId: 'r1', kind: 'tool', tool: 'preflight', ok: false }])
    expect(parseLine('r1', JSON.stringify({ type: 'turn.failed', error: { message: 'no key' } }))).toEqual([{ runId: 'r1', kind: 'error', text: 'no key' }])
    expect(parseLine('r1', 'just text')).toEqual([{ runId: 'r1', kind: 'text', text: 'just text' }])
    expect(parseLine('r1', '   ')).toEqual([])
  })
})
