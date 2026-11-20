// Writing-kit documents through the agent tools: an AI app lists the kit types in get_context, makes a example/tg and a
// example/mfr with create_document, and checks them with preflight (docs/spec/agent-tools.md).
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { expect, test } from '@playwright/test'
import { agentEndpoint, callTool, type Endpoint } from './agent'
import { launch, settingsSaved, tmpDir, type Launched } from './helpers'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

async function start(mode: 'off' | 'suggest' | 'edit'): Promise<Endpoint> {
  const l = await launch()
  launched = l
  await l.page.locator(`[data-agents="${mode}"]`).click()
  await settingsSaved(l.page)
  return agentEndpoint(l.userData)
}

test('get_context lists the example kit types, and create_document starts an example/tg that preflight checks', async () => {
  test.setTimeout(120_000)
  const e = await start('suggest')
  const ctx = await callTool(e, 'get_context')
  expect(ctx.isError, ctx.text).toBe(false)
  const kitTemplates = ctx.data.kitTemplates as { template: string; label: string; parts: { id: string; kind: string; question: string }[]; examples: string[] }[]
  expect(kitTemplates.map((t) => t.template)).toEqual(['example/tg', 'example/qg', 'example/sop', 'example/drill', 'example/mfr', 'example/opord', 'example/warno', 'example/storyboard'])
  const tg = kitTemplates[0]
  expect(tg.parts.find((p) => p.id === 'fundamentals')?.kind).toBe('paragraphs')
  expect(tg.examples).toContain('EXCO TG 1 Reporting Contact')
  expect(ctx.text).not.toContain('"help"')

  const dir = tmpDir('press-agent-kits-')
  const path = join(dir, 'Route Clearance.md')
  const made = await callTool(e, 'create_document', {
    path,
    template: 'example/tg',
    title: 'Route Clearance',
    answers: { intro: 'Members clear the route before the convoy moves.', fundamentals: ['Move in file.', 'Report each checkpoint.'] }
  })
  expect(made.isError, made.text).toBe(false)
  expect(made.data.path).toBe(path)
  expect(made.data.unanswered).toBe(11)
  const text = readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
  expect(text).toContain('kit: example/tg')
  expect(text).toContain('1-1. Move in file.\n\n1-2. Report each checkpoint.')

  const pre = await callTool(e, 'preflight', { doc: path })
  expect(pre.isError, pre.text).toBe(false)
  expect(pre.data.errors).toBeGreaterThanOrEqual(11)
  const open = pre.data.issues.filter((i: { code: string }) => i.code === 'kit-unanswered')
  expect(open.length).toBeGreaterThan(0)

  const twice = await callTool(e, 'create_document', { path, template: 'example/tg', title: 'Other' })
  expect(twice.isError).toBe(true)
  expect(twice.text).toContain('already exists')
  expect(readFileSync(path, 'utf8').replace(/\r\n/g, '\n')).toBe(text)
})

test('create_document copies an example of example/mfr, which has no error, and refuses the wrong calls', async () => {
  test.setTimeout(120_000)
  const e = await start('edit')
  const dir = tmpDir('press-agent-kits-')
  const path = join(dir, 'Duties.md')
  const made = await callTool(e, 'create_document', { path, template: 'example/mfr', title: 'Duties', example: 'EXCO New Member Mentors Memorandum for Record' })
  expect(made.isError, made.text).toBe(false)
  expect(made.data.unanswered).toBe(0)
  expect(readFileSync(path, 'utf8')).toContain('kit: example/mfr')
  const pre = await callTool(e, 'preflight', { doc: path })
  expect(pre.isError, pre.text).toBe(false)
  // The finished examples have no error.
  const codes = new Set(pre.data.issues.filter((i: { severity: string }) => i.severity === 'error').map((i: { code: string }) => i.code))
  expect([...codes]).toEqual([])

  const both = await callTool(e, 'create_document', { path: join(dir, 'Both.md'), template: 'example/mfr', title: 'T', example: 'EXCO New Member Mentors Memorandum for Record', answers: { purpose: 'x' } })
  expect(both.isError).toBe(true)
  expect(both.text).toContain('example or answers, not both')
  const part = await callTool(e, 'create_document', { path: join(dir, 'Part.md'), template: 'example/mfr', title: 'T', answers: { nope: 'x' } })
  expect(part.isError).toBe(true)
  expect(part.text).toContain('example/mfr has no part "nope". Its parts are:')
  const kind = await callTool(e, 'create_document', { path: join(dir, 'Kind.md'), template: 'example/nope', title: 'T' })
  expect(kind.isError).toBe(true)
  expect(kind.text).toContain('Argument "template" must be "blank"')
  expect(existsSync(join(dir, 'Both.md')) || existsSync(join(dir, 'Part.md')) || existsSync(join(dir, 'Kind.md'))).toBe(false)
})

test('Agents off refuses create_document for a kit type', async () => {
  const e = await start('off')
  const dir = tmpDir('press-agent-kits-')
  const r = await callTool(e, 'create_document', { path: join(dir, 'Off.md'), template: 'example/tg', title: 'T' })
  expect(r.isError).toBe(true)
  expect(r.text).toContain('Agents are off')
  expect(existsSync(join(dir, 'Off.md'))).toBe(false)
})
