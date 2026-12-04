import { describe, expect, it } from 'vitest'
import { handleMcp } from '@shared/agent/mcpProtocol'
import {
  DEFAULT_PORT,
  INSTRUCTIONS,
  SERVER_NAME,
  TOOLS,
  TOOL_BY_NAME,
  toolFile,
  type ToolDef
} from '@shared/agent/tools'
import { validateSchema } from '@shared/agent/validate'
import { specInstructions, specText, specTools } from './spec'
import { TEMPLATES } from '@shared/agent/templates'

const spec = specTools()

type Schema = Record<string, unknown>
const isObject = (v: unknown): v is Schema => typeof v === 'object' && v !== null && !Array.isArray(v)

const KEYWORDS = new Set([
  'type',
  'properties',
  'required',
  'enum',
  'items',
  'oneOf',
  'additionalProperties',
  'minimum',
  'maximum',
  'minItems',
  'description',
  'title',
  'examples'
])
const TYPES = new Set(['string', 'integer', 'number', 'boolean', 'array', 'object', 'null'])

/** What is wrong with a schema node and the ones inside it, as readable lines. */
function problems(node: unknown, path: string): string[] {
  if (!isObject(node)) return [`${path}: not an object`]
  const out: string[] = []
  const bad = Object.keys(node).filter((k) => !KEYWORDS.has(k))
  if (bad.length) out.push(`${path}: unknown keyword ${bad.join(', ')}`)
  const types = Array.isArray(node.type) ? node.type : node.type === undefined ? [] : [node.type]
  if (!types.length && !Array.isArray(node.oneOf)) out.push(`${path}: no type and no oneOf`)
  for (const t of types) if (!TYPES.has(t as string)) out.push(`${path}: type ${String(t)}`)
  if (node.enum !== undefined && (!Array.isArray(node.enum) || !node.enum.length)) out.push(`${path}: empty enum`)
  if (node.oneOf !== undefined) {
    if (!Array.isArray(node.oneOf) || node.oneOf.length < 2) out.push(`${path}: oneOf needs two or more forms`)
    else node.oneOf.forEach((alt, i) => out.push(...problems(alt, `${path}.oneOf[${i}]`)))
  }
  if (types.includes('object')) {
    const props = node.properties
    if (props !== undefined && !isObject(props)) out.push(`${path}: properties is not an object`)
    for (const [k, v] of Object.entries(isObject(props) ? props : {})) out.push(...problems(v, `${path}.${k}`))
    for (const r of Array.isArray(node.required) ? node.required : []) {
      if (!isObject(props) || !(r in props)) out.push(`${path}: required ${String(r)} is not a property`)
    }
    const extra = node.additionalProperties
    if (isObject(extra)) out.push(...problems(extra, `${path}.*`))
    else if (extra !== undefined && extra !== false) out.push(`${path}: additionalProperties must be false or a schema`)
    if (props === undefined && !isObject(extra)) out.push(`${path}: an object with no properties`)
  }
  if (types.includes('array')) {
    if (isObject(node.items)) out.push(...problems(node.items, `${path}[]`))
    else out.push(`${path}: an array with no items schema`)
  }
  // Every example has to be something the schema accepts.
  if (Array.isArray(node.examples)) {
    node.examples.forEach((ex, i) => {
      const why = validateSchema(node, ex, 'example')
      if (why) out.push(`${path}: example ${i} fails: ${why}`)
    })
  }
  return out
}

describe('the tool list', () => {
  it("has exactly the spec's tools, in the spec's order", () => {
    expect(spec).toHaveLength(39)
    expect(TOOLS.map((t) => t.name)).toEqual(spec.map((t) => t.name))
    expect(new Set(TOOLS.map((t) => t.name)).size).toBe(TOOLS.length)
  })

  it('puts every tool in the spec’s group', () => {
    for (const s of spec) expect(TOOL_BY_NAME.get(s.name)?.group, s.name).toBe(s.group)
    const groups = new Set<string>(TOOLS.map((t) => t.group))
    expect([...groups].sort()).toEqual(['pdf-read', 'pdf-write', 'read', 'review', 'write'])
  })

  it("takes the arguments the spec names, and requires the ones it doesn't mark with ?", () => {
    for (const s of spec) {
      const schema = TOOL_BY_NAME.get(s.name)!.inputSchema
      const props = Object.keys(schema.properties as Schema).sort()
      expect(props, `${s.name} arguments`).toEqual(s.args.map((a) => a.name).sort())
      const required = ((schema.required as string[] | undefined) ?? []).slice().sort()
      expect(required, `${s.name} required`).toEqual(
        s.args
          .filter((a) => !a.optional)
          .map((a) => a.name)
          .sort()
      )
    }
  })

  it('gives each tool a unique title and a description written for the model', () => {
    const titles = TOOLS.map((t) => t.title)
    expect(new Set(titles).size).toBe(TOOLS.length)
    for (const t of TOOLS) {
      expect(t.title.trim(), t.name).not.toBe('')
      expect(t.title, t.name).not.toMatch(/[.!?]$/)
      expect(t.description.length, t.name).toBeGreaterThan(20)
      // One or two sentences: what it does, when to use it, what comes back.
      const sentences = t.description.match(/[.!?](?=\s+[A-Z])/g) ?? []
      expect(sentences.length + 1, `${t.name}: ${t.description}`).toBeLessThanOrEqual(2)
      expect(t.description, t.name).toMatch(/[.!?"\]]$/)
    }
  })

  it('describes every top-level argument', () => {
    for (const t of TOOLS) {
      for (const [k, v] of Object.entries((t.inputSchema.properties ?? {}) as Schema)) {
        const d = (v as Schema).description
        expect(typeof d === 'string' && d.length > 0, `${t.name}.${k} has a description`).toBe(true)
      }
    }
  })

  it('has a plain JSON Schema object for every tool', () => {
    for (const t of TOOLS) {
      expect(t.inputSchema.type, t.name).toBe('object')
      expect(isObject(t.inputSchema.properties), t.name).toBe(true)
      expect(t.inputSchema.additionalProperties, t.name).toBe(false)
      expect(problems(t.inputSchema, t.name), t.name).toEqual([])
      // Nothing but plain data: it survives JSON as it is.
      expect(JSON.parse(JSON.stringify(t.inputSchema))).toEqual(t.inputSchema)
    }
  })

  it('writes the anchor as one of label, heading, quote, id, "start" or "end"', () => {
    const anchor = (TOOL_BY_NAME.get('insert_markdown')!.inputSchema.properties as Schema).at as Schema
    const forms = anchor.oneOf as Schema[]
    expect(forms.map((f) => (f.type === 'object' ? Object.keys(f.properties as Schema) : f.enum))).toEqual([
      ['label'],
      ['heading'],
      ['quote', 'occurrence'],
      ['id'],
      ['start'],
      ['end']
    ])
    expect(forms[2].required).toEqual(['quote'])
    for (const name of ['read_document', 'move_blocks', 'replace_blocks', 'delete_blocks', 'replace_text', 'suggest_edit']) {
      const props = TOOL_BY_NAME.get(name)!.inputSchema.properties as Schema
      for (const key of ['at', 'from', 'to', 'target', 'within']) {
        if (key in props) expect((props[key] as Schema).oneOf, `${name}.${key}`).toEqual(anchor.oneOf)
      }
    }
  })

  it('lists the templates the spec names, and takes kit types besides', () => {
    const props = TOOL_BY_NAME.get('create_document')!.inputSchema.properties as Schema
    // The kit types are the kits Press has loaded, so the host adds them (kitDocs.ts); here the template is text.
    expect(props.template).toMatchObject({ type: 'string' })
    expect((props.template as Schema).enum).toBeUndefined()
    expect(TEMPLATES).toEqual(['blank', 'guide', 'opord', 'minutes', 'memo', 'sop', 'mod-readme'])
    expect(specText()).toContain('`blank`, `guide`, `opord`, `minutes`, `memo`, `sop`, `mod-readme`')
    expect(Object.keys(props)).toEqual(['path', 'template', 'title', 'meta', 'answers', 'example', 'markdown'])
  })

  it('takes the page edits pdf_pages lists', () => {
    const ops = (TOOL_BY_NAME.get('pdf_pages')!.inputSchema.properties as Schema).ops as Schema
    const forms = (ops.items as Schema).oneOf as Schema[]
    expect(forms.map((f) => ((f.properties as Schema).op as Schema).enum)).toEqual([
      ['rotate'],
      ['delete'],
      ['move'],
      ['insert_blank'],
      ['insert_from']
    ])
  })
})

describe('the server constants', () => {
  it('names the server and the port as the spec does', () => {
    expect(SERVER_NAME).toBe('leafworks')
    expect(DEFAULT_PORT).toBe(47841)
    expect(specText()).toContain('`127.0.0.1:47841`')
    expect(specText()).toContain('"leafworks"')
  })

  it('returns the spec’s instructions word for word', () => {
    expect(specInstructions().startsWith('LeafWorks edits TG Markdown documents')).toBe(true)
    expect(INSTRUCTIONS).toBe(specInstructions())
  })
})

describe('tools/list', () => {
  const host = {
    serverInfo: { name: SERVER_NAME, version: '0.1.0' },
    instructions: INSTRUCTIONS,
    tools: () => TOOLS,
    call: async () => ({ content: [] })
  }

  it("returns exactly the spec's tool names, each with a valid object schema", async () => {
    const r = await handleMcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, host, {})
    const tools = (r.body as { result: { tools: { name: string; inputSchema: Schema }[] } }).result.tools
    expect(tools.map((t) => t.name)).toEqual(spec.map((t) => t.name))
    for (const t of tools) {
      expect(t.inputSchema.type).toBe('object')
      expect(problems(t.inputSchema, t.name)).toEqual([])
    }
  })
})

describe('toolFile', () => {
  const sample = toolFile('1.2.3')

  it('has the shape of agent-tools.json: version, name, instructions and tools', () => {
    expect(Object.keys(sample)).toEqual(['version', 'name', 'instructions', 'tools'])
    expect(sample.version).toBe('1.2.3')
    expect(sample.name).toBe('leafworks')
    expect(sample.instructions).toBe(INSTRUCTIONS)
    expect(sample.tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name))
  })

  it('carries each tool’s name, title, description and schema, and no group', () => {
    for (const [i, t] of sample.tools.entries()) {
      const def: ToolDef = TOOLS[i]
      expect(t).toMatchObject({ name: def.name, title: def.title, description: def.description })
      expect(t.inputSchema).toEqual(def.inputSchema)
      expect(t).not.toHaveProperty('group')
    }
  })

  it('is the tools/list result the running server gives for the same version', async () => {
    const host = {
      serverInfo: { name: SERVER_NAME, version: '1.2.3' },
      instructions: INSTRUCTIONS,
      tools: () => TOOLS,
      call: async () => ({ content: [] })
    }
    const listed = (await handleMcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, host, {})).body as {
      result: { tools: unknown[] }
    }
    expect(sample.tools).toEqual(listed.result.tools)
    const init = (await handleMcp({ jsonrpc: '2.0', id: 2, method: 'initialize', params: {} }, host, {})).body as {
      result: { serverInfo: unknown; instructions: string }
    }
    expect(init.result.serverInfo).toEqual({ name: sample.name, version: sample.version })
    expect(init.result.instructions).toBe(sample.instructions)
  })

  it('survives JSON unchanged', () => {
    expect(JSON.parse(JSON.stringify(sample))).toEqual(sample)
  })
})
