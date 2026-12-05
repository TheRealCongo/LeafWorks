// create_document in main (src/main/agent/createDoc.ts): built-in templates and writing-kit types, written to disk. And
// the agent host around it, with fake settings and no window: get_context's kit list and the template check.
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { checkKit } from '@shared/kits'
import type { Kit } from '@shared/kits'
import { parseTg } from '@shared/tg/parse'
import { History } from '../../../src/main/history'
import { SidecarStore } from '../../../src/main/review'
import { HeadlessDocs } from '../../../src/main/agent/headless'
import { createDocument } from '../../../src/main/agent/createDoc'
import { listKits, readKitFolder } from '../../../src/main/kits'

// The host imports the render windows, which need Electron; no call here reaches them.
vi.mock('../../../src/main/render/exportJob', () => ({ exportDocFile: vi.fn(), renderDocPage: vi.fn() }))
vi.mock('../../../src/main/render/exportPdf', () => ({ standardFonts: vi.fn() }))
vi.mock('../../../src/main/render/renderWindow', () => ({ renderPdfPage: vi.fn() }))
const { createAgentHost } = await import('../../../src/main/agent/host')

const RESOURCES = join(__dirname, '../../../resources')
const exampleKit: Kit = checkKit(await readKitFolder(join(RESOURCES, 'kits/example'))).kit!
const dir = (): string => mkdtempSync(join(tmpdir(), 'press-create-'))
const env = (over: Partial<Parameters<typeof createDocument>[1]> = {}): Parameters<typeof createDocument>[1] => ({
  base: null,
  kits: [exampleKit],
  author: 'Profile Name',
  now: new Date(2026, 9, 19),
  ...over
})
const text = (p: string): string => readFileSync(p, 'utf8').replace(/\r\n/g, '\n')

describe('create_document: a writing-kit type', () => {
  it('writes the document and returns the path and the number of unanswered parts', async () => {
    const path = join(dir(), 'Route Clearance.md')
    const r = await createDocument({ path, template: 'example/tg', title: 'Route Clearance', answers: { intro: 'Members clear the route.', fundamentals: ['Move in file.', 'Report each checkpoint.'] } }, env())
    expect(r).toEqual({ ok: true, path, unanswered: 11 })
    const t = text(path)
    expect(t).toContain('kit: example/tg')
    expect(t).toContain('1-1. Move in file.\n\n1-2. Report each checkpoint.')
    expect(t).toContain('[What is the main part of the guide called?]')
  })

  it('starts from an example', async () => {
    const path = join(dir(), 'Sponsors.md')
    const r = await createDocument({ path, template: 'example/mfr', title: 'Sponsors', example: 'EXCO New Member Mentors Memorandum for Record' }, env())
    expect(r).toEqual({ ok: true, path, unanswered: 0 })
    expect(text(path)).toContain('kit: example/mfr')
  })

  it('refuses an example with answers, and a part the type does not have, and writes nothing', async () => {
    const path = join(dir(), 'A.md')
    const both = { path, template: 'example/mfr', title: 'T', example: 'EXCO New Member Mentors Memorandum for Record', answers: { purpose: 'x' } }
    await expect(createDocument(both, env())).rejects.toThrow(/example or answers, not both/)
    await expect(createDocument({ path, template: 'example/mfr', title: 'T', answers: { nope: 'x' } }, env())).rejects.toThrow(/example\/mfr has no part "nope"\. Its parts are: "title", "source"/)
    expect(existsSync(path)).toBe(false)
  })

  it('never overwrites, and says so before it looks at the answers', async () => {
    const path = join(dir(), 'Keep.md')
    writeFileSync(path, 'mine')
    await expect(createDocument({ path, template: 'example/tg', title: 'T' }, env())).rejects.toThrow(`${path} already exists. create_document never overwrites; pick another path.`)
    expect(readFileSync(path, 'utf8')).toBe('mine')
  })

  it('starts a relative path from the folder of the focused document, and needs one', async () => {
    const d = dir()
    const r = await createDocument({ path: 'New.md', template: 'example/sop', title: 'T' }, env({ base: d }))
    expect(r.path).toBe(join(d, 'New.md'))
    expect(existsSync(join(d, 'New.md'))).toBe(true)
    await expect(createDocument({ path: 'New.md', template: 'example/sop', title: 'T' }, env())).rejects.toThrow(/relative path and no saved document is focused/)
    await expect(createDocument({ path: join(d, 'x.txt'), template: 'example/sop', title: 'T' }, env())).rejects.toThrow('A document\'s path ends in .md.')
  })

  it('uses the profile name for the author and meta for the rest', async () => {
    const path = join(dir(), 'M.md')
    await createDocument({ path, template: 'example/mfr', title: 'T', meta: { date: '1 May 2026' } }, env())
    const t = text(path)
    expect(t).toContain('author: Profile Name')
    expect(t).toContain('date: 1 May 2026')
  })
})

describe('create_document: a built-in template', () => {
  it('writes what it wrote before, and reports 0 unanswered', async () => {
    const path = join(dir(), 'Notes.md')
    const r = await createDocument({ path, template: 'memo', title: 'Notes for the test' }, env({ platform: 'linux' }))
    expect(r).toEqual({ ok: true, path, unanswered: 0 })
    expect(readFileSync(path, 'utf8')).toBe('---\ntitle: Notes for the test\nstyle: paper\ndate: 19 October 2026\n---\n\n## Summary\n\nSay it in one sentence.\n\n## Details\n\nGive the details.\n')
  })

  it('refuses answers and example, which are for kit types', async () => {
    const path = join(dir(), 'N.md')
    await expect(createDocument({ path, template: 'memo', title: 'T', answers: { a: 'b' } }, env())).rejects.toThrow('answers and example are for kit types such as example/tg; the template memo takes only a title and meta.')
    await expect(createDocument({ path, template: 'memo', title: 'T', example: 'x' }, env())).rejects.toThrow(/for kit types/)
    expect(existsSync(path)).toBe(false)
  })
})

describe('a kit document checked by preflight, headless', () => {
  const author = { id: 'agent:test', name: 'Test', color: '#8a94a6', kind: 'agent' as const }
  const call = { gate: 'run' as const, author, runId: 'r_1', now: '2026-10-19T10:00:00Z', newId: () => 'id1' }
  const preflight = async (path: string) => {
    const root = dir()
    const docs = new HeadlessDocs(new History(join(root, 'ud')), new SidecarStore())
    return (await docs.run('preflight', {}, path, call)) as { errors: number; issues: { code: string; severity: string; message: string }[] }
  }

  it('lists the unanswered parts of a example/tg as errors', async () => {
    const path = join(dir(), 'Unanswered.md')
    const r = await createDocument({ path, template: 'example/tg', title: 'Route Clearance', answers: { intro: 'Text.' } }, env())
    const p = await preflight(path)
    expect(p.errors).toBeGreaterThanOrEqual(r.unanswered)
    const open = p.issues.filter((i) => i.code === 'kit-unanswered')
    expect(open.length).toBeGreaterThan(0)
    // A question left on the cover (the second distribution line) is named by its field.
    expect(open.some((i) => i.message.includes('still asks "What is the full title of that source?"'))).toBe(true)
    expect(open.every((i) => i.severity === 'error')).toBe(true)
  })

  it('has no error left once every required part is answered', async () => {
    const path = join(dir(), 'Answered.md')
    const r = await createDocument(
      {
        path,
        template: 'example/mfr',
        title: 'Sponsor Duties',
        answers: { source: 'FM 3-90', source_title: 'Operations', purpose: 'Set the sponsor rules.', scope: 'This applies to every member.', topic_title: 'Sponsor Duties', topic: 'A sponsor guides one member.', contact: 'Platoon Leader', source_notes: 'Written from the unit SOPs.' }
      },
      env()
    )
    expect(r.unanswered).toBe(0)
    expect((await preflight(path)).errors).toBe(0)
  })

  it('an example/mfr from an example has no error', async () => {
    const path = join(dir(), 'Example.md')
    await createDocument({ path, template: 'example/mfr', title: 'T', example: 'EXCO New Member Mentors Memorandum for Record' }, env())
    const p = await preflight(path)
    expect(p.issues.filter((i) => i.severity === 'error')).toEqual([])
    expect(parseTg(text(path)).blocks.length).toBeGreaterThan(5)
  })
})

describe('the agent host', () => {
  async function host(mode: 'off' | 'suggest' | 'edit' = 'edit') {
    const root = dir()
    const sent: unknown[] = []
    const h = createAgentHost({
      settings: { load: async () => ({ agents: { mode }, profile: { name: 'Profile Name' }, recent: [] }) } as never,
      bridge: { whenReady: async () => false, call: async () => ({ content: [], isError: true }) } as never,
      headless: new HeadlessDocs(new History(join(root, 'ud')), new SidecarStore()),
      sidecars: new SidecarStore(),
      kits: async () => (await listKits(RESOURCES)).kits,
      send: (_c, p) => void sent.push(p),
      version: '1.0.0',
      exe: 'LeafWorks.exe',
      reveal: () => {}
    })
    const meta = { client: 'Test', runId: 'r_1' }
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await h.call(name, args, meta)
      const t = (r.content[0] as { text: string }).text
      return { isError: r.isError === true, text: t, data: t.startsWith('{') ? JSON.parse(t) : null }
    }
    return { call, root }
  }

  it('lists the kit types in get_context, small and without help text', async () => {
    const { call } = await host()
    const r = await call('get_context', {})
    expect(r.isError).toBe(false)
    expect(r.data.templates).toContain('memo')
    expect(r.data.kitTemplates.map((t: { template: string }) => t.template)).toEqual(['example/tg', 'example/qg', 'example/sop', 'example/drill', 'example/mfr', 'example/opord', 'example/warno', 'example/storyboard'])
    expect(r.data.kitTemplates[0].parts[0]).toEqual({ id: 'title', kind: 'line', question: expect.any(String) })
    expect(r.text).not.toContain('"help"')
    expect(r.text.length).toBeLessThan(16_000)
  })

  it('creates a kit document, and the template check follows the kits that are loaded', async () => {
    const { call, root } = await host()
    const path = join(root, 'Guide.md')
    const made = await call('create_document', { path, template: 'example/tg', title: 'Route Clearance', answers: { intro: 'Text.' } })
    expect(made.isError, made.text).toBe(false)
    expect(made.data).toEqual({ ok: true, path, unanswered: 12 })
    expect(text(path)).toContain('kit: example/tg')

    const bad = await call('create_document', { path: join(root, 'B.md'), template: 'example/nope', title: 'T' })
    expect(bad.isError).toBe(true)
    expect(bad.text).toContain('Argument "template" must be "blank"')
    expect(bad.text).toContain('"example/storyboard"')
    expect(existsSync(join(root, 'B.md'))).toBe(false)

    const answer = await call('create_document', { path: join(root, 'C.md'), template: 'example/tg', title: 'T', answers: { intro: 5 } })
    expect(answer.text).toContain('Argument "answers.intro" is not an answer')
  })

  it('reports an answer for a part the type does not have as the tool error', async () => {
    const { call, root } = await host()
    const r = await call('create_document', { path: join(root, 'D.md'), template: 'example/sop', title: 'T', answers: { goal: 'x' } })
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/^example\/sop has no part "goal"\. Its parts are: /)
  })

  it('follows the pdf-write row: refused when Agents are off, run in Suggest and Edit', async () => {
    const off = await host('off')
    const refused = await off.call('create_document', { path: join(off.root, 'E.md'), template: 'example/tg', title: 'T' })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('Agents are off')
    expect(existsSync(join(off.root, 'E.md'))).toBe(false)
    const suggest = await host('suggest')
    expect((await suggest.call('create_document', { path: join(suggest.root, 'F.md'), template: 'example/tg', title: 'T' })).isError).toBe(false)
  })
})
