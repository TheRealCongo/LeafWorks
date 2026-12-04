import { promises as fsp, writeFileSync } from 'fs'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import type { FileChange } from '@shared/api'
import { writeAtomic } from '../../../src/main/fsAtomic'
import { Watcher, fingerprint, isBinaryDoc } from '../../../src/main/watch'
import type { WatcherOptions } from '../../../src/main/watch'
import { tmpRoot } from './tmp'

// Real files and real timers: a short debounce and poll keep the tests quick, and every wait is generous.
const FAST: WatcherOptions = { debounceMs: 60, pollMs: 150 }
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
/** Longer than a debounce plus a poll, so a change that is going to be reported has been. */
const SETTLE = 900

async function waitFor(ok: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error('Timed out waiting')
    await sleep(20)
  }
}

let open: Watcher[] = []
afterEach(() => {
  for (const w of open) w.close()
  open = []
})

function start(opts: WatcherOptions = FAST): { w: Watcher; seen: FileChange[] } {
  const seen: FileChange[] = []
  const w = new Watcher((c) => seen.push(c), opts)
  open.push(w)
  return { w, seen }
}

function newDoc(text = 'one\n'): string {
  const file = path.join(tmpRoot(), 'Guide.md')
  writeFileSync(file, text)
  return file
}

describe('Watcher', () => {
  it('reports a write by another program, with the new text and time', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start()
    await w.watch(file)
    await fsp.writeFile(file, 'two\n')
    await waitFor(() => seen.length > 0)
    expect(seen).toHaveLength(1)
    expect(seen[0].path).toBe(file)
    expect(seen[0].text).toBe('two\n')
    expect(seen[0].mtimeMs).toBeGreaterThan(0)
  })

  it('keeps the BOM and CRLF in the text it reports', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start()
    await w.watch(file)
    await fsp.writeFile(file, '\uFEFF# A\r\n\r\nB\r\n')
    await waitFor(() => seen.length > 0)
    expect(seen[0].text).toBe('\uFEFF# A\r\n\r\nB\r\n')
  })

  it('ignores our own save, and still reports the next write by another program', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start()
    await w.watch(file)
    await w.writing(file, 'mine\n', () => writeAtomic(file, 'mine\n'))
    await sleep(SETTLE)
    expect(seen).toEqual([])
    await fsp.writeFile(file, 'theirs\n')
    await waitFor(() => seen.length > 0)
    expect(seen.map((c) => c.text)).toEqual(['theirs\n'])
  })

  it('ignores several saves in a row', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start()
    await w.watch(file)
    for (const t of ['a\n', 'b\n', 'c\n']) await w.writing(file, t, () => writeAtomic(file, t))
    await sleep(SETTLE)
    expect(seen).toEqual([])
  })

  it('reports another program’s write that comes right after our save', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start()
    await w.watch(file)
    await w.writing(file, 'mine\n', () => writeAtomic(file, 'mine\n'))
    await fsp.writeFile(file, 'theirs\n')
    await waitFor(() => seen.length > 0)
    await sleep(300)
    expect(seen.map((c) => c.text)).toEqual(['theirs\n'])
  })

  it('does not take a slow save for a change, before or after it lands', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start()
    await w.watch(file)
    await w.writing(file, 'slow\n', async () => {
      await sleep(250)
      await writeAtomic(file, 'slow\n')
      await sleep(250)
    })
    await sleep(SETTLE)
    expect(seen).toEqual([])
  })

  it('ignores a write that leaves the text as it was', async () => {
    const file = newDoc('same\n')
    const { w, seen } = start()
    await w.watch(file)
    await fsp.writeFile(file, 'same\n')
    const later = new Date(Date.now() + 5000)
    await fsp.utimes(file, later, later)
    await sleep(SETTLE)
    expect(seen).toEqual([])
  })

  it('reports one change with the final text for a burst of writes', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start({ debounceMs: 300, pollMs: 5000 })
    await w.watch(file)
    for (const t of ['b1\n', 'b2\n', 'b3\n']) await fsp.writeFile(file, t)
    await waitFor(() => seen.length > 0)
    await sleep(500)
    expect(seen.at(-1)?.text).toBe('b3\n')
    expect(seen.length).toBeLessThanOrEqual(2)
  })

  it('sees a rename-save, where a program writes a temp file and renames it over the document', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start({ debounceMs: 60, pollMs: 60_000 })
    await w.watch(file)
    await fsp.writeFile(file + '.other', 'renamed in\n')
    await fsp.rename(file + '.other', file)
    await waitFor(() => seen.length > 0)
    expect(seen[0].text).toBe('renamed in\n')
  })

  it('is not stirred by other files in the same folder', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start({ debounceMs: 60, pollMs: 60_000 })
    await w.watch(file)
    await fsp.writeFile(path.join(path.dirname(file), 'Other.md'), 'x\n')
    await fsp.writeFile(path.join(path.dirname(file), 'Guide.md.bak'), 'x\n')
    await sleep(SETTLE)
    expect(seen).toEqual([])
  })

  it('reports a deleted file as null text, once, and the file coming back', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start()
    await w.watch(file)
    await fsp.rm(file)
    await waitFor(() => seen.length > 0)
    await sleep(SETTLE)
    expect(seen).toEqual([{ path: file, text: null, mtimeMs: 0 }])
    await fsp.writeFile(file, 'back\n')
    await waitFor(() => seen.length > 1)
    expect(seen[1].text).toBe('back\n')
  })

  it('finds a change with the poll alone when file events are off', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start({ debounceMs: 30, pollMs: 100, events: false })
    await w.watch(file)
    await fsp.writeFile(file, 'polled\n')
    await waitFor(() => seen.length > 0)
    expect(seen[0].text).toBe('polled\n')
  })

  it('ignores our own save when only the poll is looking', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start({ debounceMs: 30, pollMs: 100, events: false })
    await w.watch(file)
    await w.writing(file, 'mine\n', () => writeAtomic(file, 'mine\n'))
    await sleep(SETTLE)
    expect(seen).toEqual([])
  })

  it('compares with the text the renderer read, so a change between its read and the watch is reported', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start()
    w.noteText(file, 'one\n')
    await fsp.writeFile(file, 'changed meanwhile\n')
    await w.watch(file)
    await waitFor(() => seen.length > 0)
    expect(seen[0].text).toBe('changed meanwhile\n')
  })

  it('is quiet when the file still has the text that was read', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start()
    w.noteText(file, 'one\n')
    await w.watch(file)
    await sleep(SETTLE)
    expect(seen).toEqual([])
  })

  it('takes a text read while watching as the new baseline', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start()
    await w.watch(file)
    await fsp.writeFile(file, 'two\n')
    w.noteText(file, 'two\n')
    await sleep(SETTLE)
    expect(seen).toEqual([])
    await fsp.writeFile(file, 'one\n')
    await waitFor(() => seen.length > 0)
    expect(seen[0].text).toBe('one\n')
  })

  it('remembers a save to a file that is not watched yet', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start()
    await w.writing(file, 'saved as\n', () => writeAtomic(file, 'saved as\n'))
    await w.watch(file)
    await sleep(SETTLE)
    expect(seen).toEqual([])
  })

  it('stops reporting after unwatch, and the document is no longer in the watched set', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start()
    await w.watch(file)
    expect(w.isWatched(file)).toBe(true)
    w.unwatch(file)
    expect(w.isWatched(file)).toBe(false)
    await fsp.writeFile(file, 'two\n')
    await sleep(SETTLE)
    expect(seen).toEqual([])
    w.unwatch(file)
  })

  it('watches a document once however many times it is asked to', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start()
    await Promise.all([w.watch(file), w.watch(file)])
    await w.watch(file)
    await fsp.writeFile(file, 'two\n')
    await waitFor(() => seen.length > 0)
    await sleep(SETTLE)
    expect(seen).toHaveLength(1)
  })

  it('watches a document whose folder is missing without failing, and reports it once it appears', async () => {
    const dir = path.join(tmpRoot(), 'later')
    const file = path.join(dir, 'Guide.md')
    const { w, seen } = start({ debounceMs: 30, pollMs: 100 })
    await w.watch(file)
    expect(w.isWatched(file)).toBe(true)
    await fsp.mkdir(dir)
    await fsp.writeFile(file, 'new\n')
    await waitFor(() => seen.length > 0)
    expect(seen[0].text).toBe('new\n')
  })

  it.runIf(process.platform === 'win32')('treats paths that differ in case or slashes as one document', async () => {
    const file = newDoc('one\n')
    const { w, seen } = start()
    await w.watch(file.toUpperCase())
    expect(w.isWatched(file.toLowerCase())).toBe(true)
    expect(w.isWatched(file.replace(/\\/g, '/'))).toBe(true)
    await w.writing(file.toLowerCase(), 'mine\n', () => writeAtomic(file, 'mine\n'))
    await sleep(SETTLE)
    expect(seen).toEqual([])
  })

  it('close stops everything', async () => {
    const a = newDoc('one\n')
    const b = newDoc('one\n')
    const { w, seen } = start()
    await w.watch(a)
    await w.watch(b)
    w.close()
    expect(w.isWatched(a) || w.isWatched(b)).toBe(false)
    await fsp.writeFile(a, 'two\n')
    await sleep(SETTLE)
    expect(seen).toEqual([])
  })
})

describe('Watcher, Word documents', () => {
  const docxFile = (bytes: Uint8Array): string => {
    const file = path.join(tmpRoot(), 'Brief.docx')
    writeFileSync(file, bytes)
    return file
  }

  it('compares a .docx by its bytes and reports a fingerprint, not its text', async () => {
    const file = docxFile(new Uint8Array([80, 75, 3, 4, 1]))
    const { w, seen } = start()
    await w.watch(file)
    // The same text when read as UTF-8 (both bytes are invalid), different bytes: still a change.
    await fsp.writeFile(file, new Uint8Array([80, 75, 3, 4, 0xff]))
    await waitFor(() => seen.length > 0)
    await fsp.writeFile(file, new Uint8Array([80, 75, 3, 4, 0xfe]))
    await waitFor(() => seen.length > 1)
    expect(seen[0].text).toBe(fingerprint(new Uint8Array([80, 75, 3, 4, 0xff])))
    expect(seen[1].text).toBe(fingerprint(new Uint8Array([80, 75, 3, 4, 0xfe])))
    expect(isBinaryDoc(file)).toBe(true)
    expect(isBinaryDoc('C:\\a\\Guide.md')).toBe(false)
  })

  it('ignores our own save of a .docx', async () => {
    const file = docxFile(new Uint8Array([1]))
    const { w, seen } = start()
    await w.watch(file)
    const mine = new Uint8Array([2, 3])
    await w.writing(file, fingerprint(mine), () => writeAtomic(file, mine))
    await sleep(SETTLE)
    expect(seen).toEqual([])
  })
})
