import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { ToolError, isDocTool, runDocTool, type ToolContext } from '@shared/agent/docTools'
import { emptySidecar, type Author, type Sidecar } from '@shared/review/sidecar'
import { GUIDE_PATH, read } from '../helpers'

const agent: Author = { id: 'agent:test', name: 'Test agent', color: '#8a94a6', kind: 'agent' }
let n = 0
const ctx = (gate: 'run' | 'suggest' = 'run'): ToolContext => ({ gate, author: agent, runId: 'r_1', now: '2026-10-18T10:00:00.000Z', newId: () => `id${++n}` })
const guide = () => parseTg(read(GUIDE_PATH))
const run = (name: string, args: Record<string, unknown>, gate: 'run' | 'suggest' = 'run', sidecar: Sidecar = emptySidecar()) => runDocTool(name, args, guide(), sidecar, ctx(gate))

describe('the read tools', () => {
  it('get_outline lists the parts with their sections, paragraphs and issue counts', () => {
    const { result } = run('get_outline', {})
    const r = result as { title: string; parts: { kind: string; label: string; sections: { items: { label?: string }[] }[]; issues: { errors: number } }[] }
    expect(r.title).toBe('Bifrost Studio User Guide')
    const chapter2 = r.parts.find((p) => p.label === 'Chapter 2')!
    expect(chapter2.kind).toBe('chapter')
    expect(chapter2.sections.flatMap((s) => s.items).some((i) => i.label === '2-4')).toBe(true)
    expect(r.parts.every((p) => p.issues.errors === 0)).toBe(true)
  })

  it('read_document returns the Markdown of a range, with ids on request', () => {
    const plain = run('read_document', { from: { label: '2-4' }, to: { label: '2-5' } }).result as string
    expect(plain).toContain('2-4. **Copy a camera card.**')
    expect(plain).toContain('2-5. **Viewer.**')
    expect(plain).not.toContain('2-6.')
    const withIds = run('read_document', { from: { label: '2-4' }, to: { label: '2-4' }, with_ids: true }).result as string
    expect(withIds).toMatch(/<!-- id: b_[\w-]+ -->/)
  })

  it('find returns matches with ids, labels and a snippet, and the total', () => {
    const r = run('find', { query: 'camera card', limit: 3 }).result as { matches: { id: string; label?: string; snippet: string }[]; total: number }
    expect(r.matches.length).toBeLessThanOrEqual(3)
    expect(r.total).toBeGreaterThanOrEqual(1)
    expect(r.matches[0].snippet.toLowerCase()).toContain('camera card')
  })

  it('preflight returns the error and warning counts and the issues', () => {
    const r = run('preflight', {}).result as { errors: number; warnings: number; issues: unknown[] }
    expect(r.errors).toBe(0)
    expect(Array.isArray(r.issues)).toBe(true)
  })

  it('a bad anchor gives a sentence that says what to do', () => {
    expect(() => run('read_document', { from: { label: '9-99' } })).toThrow(ToolError)
    expect(() => run('read_document', { from: { label: '9-99' } })).toThrow(/9-99/)
  })
})

describe('the write tools', () => {
  const para = { at: { label: '2-4' }, where: 'after', markdown: '0-0. **Added.** A new paragraph.' }

  it('in run mode they return the op to apply and the labels the agent needs', () => {
    const out = run('insert_markdown', para)
    expect(out.op).toBeTruthy()
    expect(out.suggestions).toBeUndefined()
    const r = out.result as { ok: boolean; added: string[]; labels: Record<string, string>; renumbered: Record<string, string>; preflight: { errors: number } }
    expect(r.ok).toBe(true)
    expect(Object.values(r.labels)).toEqual(['2-5'])
    expect(r.renumbered['2-5']).toBe('2-6')
    expect(r.preflight.errors).toBe(0)
    expect(serializeTg(out.op!.doc)).toContain('2-5. **Added.**')
  })

  it('in suggest mode they return suggestions and no op, and add them to the sidecar', () => {
    const out = run('insert_markdown', para, 'suggest')
    expect(out.op).toBeUndefined()
    const r = out.result as { suggested: boolean; suggestions: string[]; preview: string }
    expect(r.suggested).toBe(true)
    expect(r.suggestions).toHaveLength(1)
    expect(r.preview).toContain('**Added.**')
    expect(out.sidecar!.suggestions).toHaveLength(1)
    expect(out.sidecar!.suggestions[0]).toMatchObject({ kind: 'insert', runId: 'r_1', status: 'open' })
  })

  it('keeps the suggestions already in the sidecar', () => {
    const first = run('insert_markdown', para, 'suggest')
    const second = run('replace_text', { find: 'Save often.', replace: 'Save often!' }, 'suggest', first.sidecar!)
    expect(second.sidecar!.suggestions).toHaveLength(2)
  })

  it('front matter cannot be suggested, and says what to do', () => {
    expect(() => run('set_meta', { changes: { title: 'X' } }, 'suggest')).toThrow(/can't be suggested/)
  })

  it('each write tool is a document tool; the others are not', () => {
    for (const name of ['insert_markdown', 'replace_blocks', 'replace_text', 'delete_blocks', 'move_blocks', 'set_meta', 'insert_figure', 'insert_table', 'renumber', 'get_outline', 'add_comment', 'suggest_edit']) {
      expect(isDocTool(name), name).toBe(true)
    }
    for (const name of ['export_pdf', 'pdf_info', 'get_context', 'save']) expect(isDocTool(name), name).toBe(false)
  })
})

describe('the review tools', () => {
  it('add_comment, reply and resolve_thread keep a thread in the sidecar', () => {
    const added = run('add_comment', { at: { label: '2-4' }, text: 'Check this with @sam.' })
    expect(added.op).toBeUndefined()
    const t = added.sidecar!.threads[0]
    expect(t.comments[0]).toMatchObject({ text: 'Check this with @sam.', mentions: ['sam'], author: agent })
    expect('quote' in t.anchor && t.anchor.label).toBe('2-4')
    const id = (added.result as { thread: string }).thread
    const replied = run('reply', { thread: id, text: 'Done.' }, 'run', added.sidecar!)
    expect(replied.sidecar!.threads[0].comments).toHaveLength(2)
    const resolved = run('resolve_thread', { thread: id }, 'run', replied.sidecar!)
    expect(resolved.sidecar!.threads[0].resolved?.by).toEqual(agent)
    const open = run('get_comments', { open_only: true }, 'run', resolved.sidecar!).result as { threads?: unknown[] }
    expect(JSON.stringify(open)).not.toContain('Done.')
  })

  it('reply answers a person\'s thread as the agent, in either gate, and leaves the document and the first comment alone', () => {
    const person: Author = { id: 'u1', name: 'Ana', color: '#4ea3f2', kind: 'person' }
    const sidecar: Sidecar = {
      ...emptySidecar(),
      threads: [{ id: 't_ana', anchor: { quote: 'Copy a camera card', prefix: '', suffix: '', label: '2-4' }, comments: [{ id: 'c_1', author: person, text: '@claude is this still right?', createdAt: '2026-10-18T09:00:00.000Z', mentions: ['claude'] }] }]
    }
    for (const gate of ['run', 'suggest'] as const) {
      const out = run('reply', { thread: 't_ana', text: 'Yes, see @Ana for the screenshot.' }, gate, sidecar)
      expect(out.op).toBeUndefined()
      expect(out.result).toEqual({ ok: true, thread: 't_ana' })
      const comments = out.sidecar!.threads[0].comments
      expect(comments).toHaveLength(2)
      expect(comments[0]).toEqual(sidecar.threads[0].comments[0])
      expect(comments[1]).toMatchObject({ author: agent, text: 'Yes, see @Ana for the screenshot.', mentions: ['Ana'], createdAt: '2026-10-18T10:00:00.000Z' })
      expect(out.sidecar!.suggestions).toEqual([])
    }
    // The first run left the sidecar it was given as it was.
    expect(sidecar.threads[0].comments).toHaveLength(1)
  })

  it('a thread that does not exist lists the ones that do', () => {
    const added = run('add_comment', { at: { label: '2-4' }, text: 'x' })
    expect(() => run('reply', { thread: 't_nope', text: 'y' }, 'run', added.sidecar!)).toThrow(/t_nope/)
    expect(() => run('reply', { thread: 't_nope', text: 'y' })).toThrow(/no threads yet/)
  })

  it('suggest_edit adds a suggestion in either mode', () => {
    const out = run('suggest_edit', { at: { label: '2-4' }, kind: 'delete', markdown: '', note: 'Not needed.' }, 'run')
    expect(out.sidecar!.suggestions[0]).toMatchObject({ kind: 'delete', note: 'Not needed.' })
    expect((out.result as { suggested: boolean }).suggested).toBe(true)
  })
})
