// Main-process pieces that need no Electron: the bridge to the window (with a fake window), documents that are not
// open (parse, change, snapshot, write), and the sidecar store.
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { emptySidecar } from '@shared/review/sidecar'
import { GUIDE_PATH, read } from '../helpers'
import { Bridge } from '../../../src/main/agent/bridge'
import { HeadlessDocs, type HeadlessCall } from '../../../src/main/agent/headless'
import { History } from '../../../src/main/history'
import { SidecarStore } from '../../../src/main/review'

// ---------------------------------------------------------------- the bridge

type Handler = (event: { sender: { id: number } }, ...args: any[]) => void

function fakeWindow(id = 1) {
  const sent: unknown[][] = []
  const listeners = new Map<string, () => void>()
  const win = {
    isDestroyed: () => false,
    webContents: {
      id,
      send: (...a: unknown[]) => void sent.push(a),
      on: (ev: string, fn: () => void) => void listeners.set(ev, fn)
    }
  }
  const handlers = new Map<string, Handler>()
  const ipc = { on: (ch: string, fn: Handler) => void handlers.set(ch, fn) }
  const bridge = new Bridge(ipc as never, () => win as never)
  return { bridge, sent, handlers, listeners, win }
}

const meta = { client: 'Test', runId: 'r_1', gate: 'run' as const }
const ok = { content: [{ type: 'text' as const, text: '{}' }] }

describe('the bridge to the window', () => {
  it('holds a call until the page says it is ready, then sends it and returns the answer', async () => {
    const { bridge, sent, handlers } = fakeWindow()
    const result = bridge.call('context', {}, meta, 5000)
    expect(sent).toHaveLength(0)
    expect(bridge.ready()).toBe(false)
    handlers.get('press:agent.ready')!({ sender: { id: 1 } })
    expect(bridge.ready()).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0].slice(0, 1)).toEqual(['press:agent.call'])
    const [, id, tool, args, m] = sent[0] as [string, number, string, unknown, unknown]
    expect([tool, args, m]).toEqual(['context', {}, meta])
    handlers.get('press:agent.result')!({ sender: { id: 1 } }, id, ok)
    expect(await result).toEqual(ok)
  })

  it('ignores a ready from a page that is not the main window', () => {
    const { bridge, handlers } = fakeWindow()
    handlers.get('press:agent.ready')!({ sender: { id: 99 } })
    expect(bridge.ready()).toBe(false)
  })

  it('sends again to a new page when the old one went away before it answered', async () => {
    const { bridge, sent, handlers } = fakeWindow()
    handlers.get('press:agent.ready')!({ sender: { id: 1 } })
    const result = bridge.call('text', { docId: 'd_1' }, meta, 5000)
    expect(sent).toHaveLength(1)
    bridge.pageGone()
    expect(bridge.ready()).toBe(false)
    handlers.get('press:agent.ready')!({ sender: { id: 1 } })
    expect(sent).toHaveLength(2)
    handlers.get('press:agent.result')!({ sender: { id: 1 } }, (sent[1] as [string, number])[1], ok)
    expect(await result).toEqual(ok)
  })

  it('fails with a sentence after the time given, and when there is no window', async () => {
    const { bridge } = fakeWindow()
    const late = await bridge.call('context', {}, meta, 20)
    expect(late.isError).toBe(true)
    expect((late.content[0] as { text: string }).text).toMatch(/did not answer context within/)
    const none = new Bridge({ on: () => {} } as never, () => null)
    const r = await none.call('context', {}, meta)
    expect((r.content[0] as { text: string }).text).toMatch(/no window open/)
  })

  it('whenReady waits for the page, and gives up after the time given', async () => {
    const { bridge, handlers } = fakeWindow()
    const waiting = bridge.whenReady(2000)
    handlers.get('press:agent.ready')!({ sender: { id: 1 } })
    expect(await waiting).toBe(true)
    expect(await bridge.whenReady(10)).toBe(true)
    const never = fakeWindow().bridge
    expect(await never.whenReady(20)).toBe(false)
  })

  it('a reload or a crashed page resets it', () => {
    const { bridge, handlers, listeners, win } = fakeWindow()
    bridge.watch(win as never)
    handlers.get('press:agent.ready')!({ sender: { id: 1 } })
    listeners.get('did-navigate')!()
    expect(bridge.ready()).toBe(false)
    handlers.get('press:agent.ready')!({ sender: { id: 1 } })
    listeners.get('render-process-gone')!()
    expect(bridge.ready()).toBe(false)
  })
})

// ---------------------------------------------------------------- documents that are not open

const sha = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex')
const author = { id: 'agent:test', name: 'Test', color: '#8a94a6', kind: 'agent' as const }
let n = 0
const call = (over: Partial<HeadlessCall> = {}): HeadlessCall => ({ gate: 'run', author, runId: 'r_1', now: '2026-10-18T10:00:00Z', newId: () => `id${++n}`, ...over })

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'press-headless-'))
  const docPath = join(root, 'Guide.md')
  writeFileSync(docPath, read(GUIDE_PATH))
  const history = new History(join(root, 'ud'))
  const sidecars = new SidecarStore()
  return { root, docPath, history, sidecars, docs: new HeadlessDocs(history, sidecars) }
}

const INSERT = { at: { label: '2-4' }, where: 'after', markdown: '0-0. **Added.** A new paragraph.' }

describe('a document that is not open in a window', () => {
  it('Edit: parses, snapshots the original (before-agent), changes it, writes it atomically and says it was headless', async () => {
    const s = setup()
    const original = readFileSync(s.docPath, 'utf8')
    const r = (await s.docs.run('insert_markdown', INSERT, s.docPath, call())) as { ok: boolean; opened: string; labels: Record<string, string> }
    expect(r).toMatchObject({ ok: true, opened: 'headless' })
    expect(Object.values(r.labels)).toEqual(['2-5'])
    const after = readFileSync(s.docPath, 'utf8')
    expect(after).toContain('2-5. **Added.**')
    expect(after).toContain('2-6. **Viewer.**')
    const snaps = await s.history.list(s.docPath)
    expect(snaps).toHaveLength(1)
    expect(snaps[0].reason).toBe('before-agent')
    expect(await s.history.read(s.docPath, snaps[0].file)).toBe(original)
    expect(existsSync(join(s.root, 'Guide.press.json'))).toBe(false)
    expect(readdirSync(s.root).filter((f) => f.includes('.tmp'))).toEqual([])
  })

  it('takes one snapshot for a run, however many calls it makes, and a new one for the next run', async () => {
    const s = setup()
    await s.docs.run('insert_markdown', INSERT, s.docPath, call())
    await s.docs.run('replace_text', { find: 'Save often.', replace: 'Save often!' }, s.docPath, call())
    expect(await s.history.list(s.docPath)).toHaveLength(1)
    await s.docs.run('replace_text', { find: 'Save often!', replace: 'Save often.' }, s.docPath, call({ runId: 'r_2' }))
    expect(await s.history.list(s.docPath)).toHaveLength(2)
  })

  it('Suggest: leaves the file alone byte for byte and keeps the suggestion in the sidecar', async () => {
    const s = setup()
    const before = sha(s.docPath)
    const r = (await s.docs.run('insert_markdown', INSERT, s.docPath, call({ gate: 'suggest' }))) as { suggested: boolean; opened: string }
    expect(r).toMatchObject({ suggested: true, opened: 'headless' })
    expect(sha(s.docPath)).toBe(before)
    const side = JSON.parse(readFileSync(join(s.root, 'Guide.press.json'), 'utf8'))
    expect(side.suggestions).toHaveLength(1)
    expect(await s.history.list(s.docPath)).toHaveLength(0)
  })

  it('reads reflect the file as it is now, so an edit made by another program is seen', async () => {
    const s = setup()
    const first = (await s.docs.run('read_document', { from: { label: '1-1' }, to: { label: '1-1' } }, s.docPath, call())) as { opened: string } | string
    expect(first).toBeTruthy()
    writeFileSync(s.docPath, read(GUIDE_PATH).replace('Save often.', 'Save often, zebra.'))
    const found = (await s.docs.run('find', { query: 'zebra' }, s.docPath, call())) as { total: number }
    expect(found.total).toBe(1)
  })

  it('says what to do when the file is missing or the anchor is wrong, and writes nothing', async () => {
    const s = setup()
    await expect(s.docs.run('get_outline', {}, join(s.root, 'Missing.md'), call())).rejects.toThrow(/There is no file at .*Missing\.md\. Check the path, or open the document in LeafWorks\./)
    const before = sha(s.docPath)
    await expect(s.docs.run('insert_markdown', { ...INSERT, at: { label: '99-99' } }, s.docPath, call())).rejects.toThrow(/99-99/)
    expect(sha(s.docPath)).toBe(before)
    expect(await s.history.list(s.docPath)).toHaveLength(0)
  })

  it('keeps comments and suggestions together in the sidecar, one writer at a time', async () => {
    const s = setup()
    await Promise.all([
      s.docs.run('add_comment', { at: { label: '2-4' }, text: 'One.' }, s.docPath, call()),
      s.docs.run('add_comment', { at: { label: '2-5' }, text: 'Two.' }, s.docPath, call()),
      s.docs.run('insert_markdown', INSERT, s.docPath, call({ gate: 'suggest' }))
    ])
    const side = JSON.parse(readFileSync(join(s.root, 'Guide.press.json'), 'utf8'))
    expect(side.threads).toHaveLength(2)
    expect(side.suggestions).toHaveLength(1)
  })
})

describe('the sidecar store', () => {
  it('writes through changes one at a time, tells the window, and deletes the file when it would be empty', async () => {
    const root = mkdtempSync(join(tmpdir(), 'press-sidecar-'))
    const doc = join(root, 'A.md')
    const told: string[] = []
    const store = new SidecarStore((p) => told.push(p))
    expect(await store.read(doc)).toEqual(emptySidecar())
    await store.update(doc, (s) => ({ ...s, export: { style: 'guide' } }))
    expect(existsSync(join(root, 'A.press.json'))).toBe(true)
    await store.update(doc, (s) => ({ ...s, export: undefined }))
    expect(existsSync(join(root, 'A.press.json'))).toBe(false)
    expect(told).toEqual([doc, doc])
  })

  it('reads a broken file as empty rather than failing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'press-sidecar-'))
    writeFileSync(join(root, 'B.press.json'), '{ not json')
    expect(await new SidecarStore().read(join(root, 'B.md'))).toEqual(emptySidecar())
  })
})
