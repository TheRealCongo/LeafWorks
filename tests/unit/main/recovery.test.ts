import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import {
  RECOVERY_DELAY_MS,
  Recovery,
  dueIn,
  parseSession,
  recoveryDelay,
  sessionText,
  validId
} from '../../../src/main/recovery'
import { tmpRoot } from './tmp'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const item = (id: string, over: Record<string, unknown> = {}) => ({ id, path: `C:\\Docs\\${id}.md`, name: `${id}.md`, at: '2026-10-18T10:00:00.000Z', bytes: 4, ...over })

describe('the delay and the due time', () => {
  it('is 30 s, and only a test run may shorten it', () => {
    expect(recoveryDelay({})).toBe(RECOVERY_DELAY_MS)
    expect(recoveryDelay({ PRESS_RECOVERY_MS: '200' })).toBe(RECOVERY_DELAY_MS)
    expect(recoveryDelay({ PRESS_TEST: '1', PRESS_RECOVERY_MS: '200' })).toBe(200)
    expect(recoveryDelay({ PRESS_TEST: '1' })).toBe(RECOVERY_DELAY_MS)
    expect(recoveryDelay({ PRESS_TEST: '1', PRESS_RECOVERY_MS: 'soon' })).toBe(RECOVERY_DELAY_MS)
    expect(recoveryDelay({ PRESS_TEST: '1', PRESS_RECOVERY_MS: '-5' })).toBe(RECOVERY_DELAY_MS)
    expect(recoveryDelay({ PRESS_TEST: '1', PRESS_RECOVERY_MS: '' })).toBe(RECOVERY_DELAY_MS)
  })

  it('counts the wait from the last edit, never below zero', () => {
    expect(dueIn(1000, 1000, 30_000)).toBe(30_000)
    expect(dueIn(1000, 5000, 30_000)).toBe(26_000)
    expect(dueIn(1000, 99_000, 30_000)).toBe(0)
  })

  it('takes only ids that can name a file', () => {
    expect(validId('d_V1StGXR8_Z5j')).toBe(true)
    for (const bad of ['', '..', 'a/b', 'a\\b', 'a.md', 'x'.repeat(65), 7, null]) expect(validId(bad)).toBe(false)
  })
})

describe('session.json', () => {
  it('writes a list that reads back, with a final newline', () => {
    const items = [item('a'), item('b', { path: null })]
    const text = sessionText(items)
    expect(text.endsWith('}\n')).toBe(true)
    expect(JSON.parse(text)).toMatchObject({ format: 'press-recovery', version: 1 })
    expect(parseSession(text)).toEqual(items)
  })

  it('skips bad entries and survives junk', () => {
    const text = JSON.stringify({
      documents: [item('ok'), item('ok'), item('../x'), item('b', { at: 'never' }), item('c', { name: '' }), item('d', { path: 5 }), null, 'x', item('e', { bytes: 'many' })]
    })
    expect(parseSession(text).map((i) => i.id)).toEqual(['ok', 'e'])
    expect(parseSession(text)[1].bytes).toBe(0)
    for (const junk of ['', '{ not json', 'null', '[]', '{"documents": 4}']) expect(parseSession(junk)).toEqual([])
    expect(parseSession('\uFEFF' + sessionText([item('a')]))).toHaveLength(1)
  })
})

describe('recovery copies', () => {
  const edited = (): number => Date.now()

  it('writes a copy after the delay, overwrites it on the next, and lists it', async () => {
    const root = tmpRoot()
    const r = new Recovery(root, { delayMs: 40 })
    r.dirty('a', { path: 'C:\\Docs\\a.md', name: 'a.md', text: 'first', editedAt: edited() })
    expect(existsSync(join(r.dir, 'a.md'))).toBe(false)
    await sleep(150)
    await r.flush()
    expect(readFileSync(join(r.dir, 'a.md'), 'utf8')).toBe('first')
    const listed = parseSession(readFileSync(join(r.dir, 'session.json'), 'utf8'))
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ id: 'a', path: 'C:\\Docs\\a.md', name: 'a.md', bytes: 5 })

    r.dirty('a', { path: 'C:\\Docs\\a.md', name: 'a.md', text: 'second, longer', editedAt: edited() })
    await sleep(150)
    await r.flush()
    expect(readFileSync(join(r.dir, 'a.md'), 'utf8')).toBe('second, longer')
    expect(readdirSync(r.dir).filter((f) => f.endsWith('.md'))).toEqual(['a.md'])
    expect(parseSession(readFileSync(join(r.dir, 'session.json'), 'utf8'))[0].bytes).toBe(14)
  })

  it('waits the delay from the last edit: more edits push the copy back', async () => {
    const r = new Recovery(tmpRoot(), { delayMs: 120 })
    const t0 = Date.now()
    r.dirty('a', { path: null, name: 'Untitled.md', text: 'one', editedAt: t0 })
    await sleep(80)
    r.dirty('a', { path: null, name: 'Untitled.md', text: 'two', editedAt: Date.now() })
    await sleep(80)
    await r.flush()
    expect(existsSync(join(r.dir, 'a.md'))).toBe(false)
    await sleep(120)
    await r.flush()
    expect(readFileSync(join(r.dir, 'a.md'), 'utf8')).toBe('two')
  })

  it('counts from the edit, not from when main heard of it', async () => {
    const r = new Recovery(tmpRoot(), { delayMs: 60 })
    r.dirty('a', { path: null, name: 'Untitled.md', text: 'old edit', editedAt: Date.now() - 5000 })
    await sleep(40)
    await r.flush()
    expect(readFileSync(join(r.dir, 'a.md'), 'utf8')).toBe('old edit')
  })

  it('writes a copy even while edits never pause, once the longest wait is up', async () => {
    const r = new Recovery(tmpRoot(), { delayMs: 10_000, maxWaitMs: 100 })
    for (let i = 0; i < 4; i++) {
      r.dirty('a', { path: null, name: 'Untitled.md', text: `keystroke ${i}`, editedAt: Date.now() })
      await sleep(40)
    }
    await sleep(60)
    await r.flush()
    expect(readFileSync(join(r.dir, 'a.md'), 'utf8')).toMatch(/^keystroke \d$/)
  })

  it('removes the copy and the list when the document is saved or closed', async () => {
    const r = new Recovery(tmpRoot(), { delayMs: 10 })
    r.dirty('a', { path: null, name: 'a.md', text: 'x', editedAt: edited() })
    r.dirty('b', { path: null, name: 'b.md', text: 'y', editedAt: edited() })
    await sleep(100)
    await r.flush()
    expect(parseSession(readFileSync(join(r.dir, 'session.json'), 'utf8')).map((i) => i.id).sort()).toEqual(['a', 'b'])
    await r.clean('a')
    expect(existsSync(join(r.dir, 'a.md'))).toBe(false)
    expect(parseSession(readFileSync(join(r.dir, 'session.json'), 'utf8')).map((i) => i.id)).toEqual(['b'])
    await r.clean('b')
    expect(existsSync(join(r.dir, 'session.json'))).toBe(false)
    expect(readdirSync(r.dir)).toEqual([])
  })

  it('never writes a copy for a document that was saved before its turn', async () => {
    const r = new Recovery(tmpRoot(), { delayMs: 30 })
    r.dirty('a', { path: null, name: 'a.md', text: 'x', editedAt: edited() })
    await r.clean('a')
    await sleep(100)
    await r.flush()
    expect(existsSync(join(r.dir, 'a.md'))).toBe(false)
    expect(existsSync(join(r.dir, 'session.json'))).toBe(false)
  })

  it('ignores ids that are not safe file names', async () => {
    const r = new Recovery(tmpRoot(), { delayMs: 10 })
    r.dirty('../evil', { path: null, name: 'x.md', text: 'x', editedAt: edited() })
    await sleep(60)
    await r.flush()
    expect(existsSync(r.dir)).toBe(false)
  })
})

describe('after a crash', () => {
  /** A run that wrote copies and then stopped without a clean exit. */
  async function crashedRun(): Promise<string> {
    const root = tmpRoot()
    const first = new Recovery(root, { delayMs: 10 })
    first.dirty('d_old1', { path: 'C:\\Docs\\Guide.md', name: 'Guide.md', text: 'Guide, edited', editedAt: edited() })
    await sleep(40)
    first.dirty('d_old2', { path: null, name: 'Untitled.md', text: 'never saved', editedAt: edited() })
    await sleep(100)
    await first.flush()
    return root
  }
  const edited = (): number => Date.now()

  it('offers the copies the last run left, newest first, and reads their text', async () => {
    const r = new Recovery(await crashedRun())
    expect(r.list()).toEqual([])
    await r.load()
    expect(r.list().map((i) => i.id)).toEqual(['d_old2', 'd_old1'])
    expect(r.list()[1]).toMatchObject({ path: 'C:\\Docs\\Guide.md', name: 'Guide.md', bytes: 13 })
    expect(await r.read('d_old1')).toBe('Guide, edited')
    await expect(r.read('nope')).rejects.toThrow(/isn't there/)
  })

  it('drops entries whose copy is gone, and keeps an unreadable list aside', async () => {
    const root = await crashedRun()
    const dir = join(root, 'recovery')
    writeFileSync(join(dir, 'd_old1.md'), 'x')
    rmSync(join(dir, 'd_old2.md'))
    const r = new Recovery(root)
    await r.load()
    expect(r.list().map((i) => i.id)).toEqual(['d_old1'])
    expect(parseSession(readFileSync(join(dir, 'session.json'), 'utf8')).map((i) => i.id)).toEqual(['d_old1'])

    const root2 = tmpRoot()
    mkdirSync(join(root2, 'recovery'))
    writeFileSync(join(root2, 'recovery', 'session.json'), '{ broken')
    const r2 = new Recovery(root2)
    await r2.load()
    expect(r2.list()).toEqual([])
    expect(readFileSync(join(root2, 'recovery', 'session.unreadable.json'), 'utf8')).toBe('{ broken')
  })

  it('hands a copy to the document that now holds it, and keeps it safe until that document is saved', async () => {
    const root = await crashedRun()
    const r = new Recovery(root)
    await r.load()
    const got = await r.take('d_old1', 'd_new1')
    expect(got).toEqual({ text: 'Guide, edited', path: 'C:\\Docs\\Guide.md', name: 'Guide.md' })
    expect(r.list().map((i) => i.id)).toEqual(['d_old2'])
    const dir = join(root, 'recovery')
    expect(existsSync(join(dir, 'd_old1.md'))).toBe(false)
    expect(readFileSync(join(dir, 'd_new1.md'), 'utf8')).toBe('Guide, edited')
    expect(parseSession(readFileSync(join(dir, 'session.json'), 'utf8')).map((i) => i.id).sort()).toEqual(['d_new1', 'd_old2'])
    // Saving that document drops its copy; the other left-over copy stays on offer.
    await r.clean('d_new1')
    expect(existsSync(join(dir, 'd_new1.md'))).toBe(false)
    expect(parseSession(readFileSync(join(dir, 'session.json'), 'utf8')).map((i) => i.id)).toEqual(['d_old2'])
  })

  it('discards a copy for good, and the list goes with the last one', async () => {
    const root = await crashedRun()
    const dir = join(root, 'recovery')
    const r = new Recovery(root)
    await r.load()
    await r.discard('d_old1')
    expect(r.list().map((i) => i.id)).toEqual(['d_old2'])
    expect(existsSync(join(dir, 'd_old1.md'))).toBe(false)
    await r.discard('d_old2')
    expect(r.list()).toEqual([])
    expect(readdirSync(dir)).toEqual([])
    // The next start finds nothing to offer.
    const again = new Recovery(root)
    await again.load()
    expect(again.list()).toEqual([])
  })

  it('does not write over a left-over copy with a new run\'s own copy', async () => {
    const root = await crashedRun()
    const r = new Recovery(root, { delayMs: 10 })
    await r.load()
    r.dirty('d_fresh', { path: 'C:\\Docs\\Guide.md', name: 'Guide.md', text: 'this run', editedAt: Date.now() })
    await sleep(80)
    await r.flush()
    expect(await r.read('d_old1')).toBe('Guide, edited')
    expect(r.list().map((i) => i.id)).toEqual(['d_old2', 'd_old1'])
  })
})

describe('Word documents', () => {
  const docx = new Uint8Array([80, 75, 3, 4, 0, 255, 1, 2])

  it('keeps the whole file as <id>.docx, lists it as a Word copy, and removes it on save', async () => {
    const r = new Recovery(tmpRoot(), { delayMs: 20 })
    r.dirty('w_1', { path: 'C:\\Docs\\Brief.docx', name: 'Brief.docx', text: '', bytes: docx, editedAt: Date.now() })
    await sleep(100)
    await r.flush()
    expect([...new Uint8Array(readFileSync(join(r.dir, 'w_1.docx')))]).toEqual([...docx])
    expect(existsSync(join(r.dir, 'w_1.md'))).toBe(false)
    expect(parseSession(readFileSync(join(r.dir, 'session.json'), 'utf8'))[0]).toMatchObject({ id: 'w_1', name: 'Brief.docx', bytes: 8, kind: 'word' })
    await r.clean('w_1')
    expect(readdirSync(r.dir)).toEqual([])
  })

  it('offers a Word copy after a crash and hands its bytes to the new document', async () => {
    const root = tmpRoot()
    const dir = join(root, 'recovery')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'w_old.docx'), docx)
    writeFileSync(join(dir, 'session.json'), sessionText([{ id: 'w_old', path: 'C:\\Docs\\Brief.docx', name: 'Brief.docx', at: '2026-12-04T10:00:00.000Z', bytes: 8, kind: 'word' }]))
    const r = new Recovery(root)
    await r.load()
    expect(r.list()).toEqual([expect.objectContaining({ id: 'w_old', kind: 'word' })])
    const taken = await r.take('w_old', 'w_new')
    expect(taken).toMatchObject({ kind: 'word', path: 'C:\\Docs\\Brief.docx', name: 'Brief.docx' })
    expect([...taken.bytes!]).toEqual([...docx])
    await r.flush()
    expect(existsSync(join(dir, 'w_old.docx'))).toBe(false)
    expect([...new Uint8Array(readFileSync(join(dir, 'w_new.docx')))]).toEqual([...docx])
    expect(parseSession(readFileSync(join(dir, 'session.json'), 'utf8'))).toEqual([expect.objectContaining({ id: 'w_new', kind: 'word' })])
    await r.discard('w_new')
    expect(readdirSync(dir)).toEqual([])
  })

  it('reads a list without kinds as TG copies (files from older versions)', () => {
    expect(parseSession(sessionText([item('a')]))[0].kind).toBeUndefined()
    expect(parseSession(JSON.stringify({ documents: [item('a', { kind: 'spreadsheet' })] }))[0].kind).toBeUndefined()
  })
})
