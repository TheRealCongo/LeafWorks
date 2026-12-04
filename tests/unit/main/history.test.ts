import { createHash } from 'crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import path from 'path'
import { gunzipSync } from 'zlib'
import { describe, expect, it } from 'vitest'
import type { HistoryEntry } from '@shared/api'
import {
  History,
  KEEP_DAYS,
  KEEP_SNAPSHOTS,
  expired,
  historyKey,
  snapshotStamp
} from '../../../src/main/history'
import { tmpRoot } from './tmp'

const DAY = 24 * 3600_000
const T0 = Date.parse('2026-10-15T18:02:11.987Z')

/** A history whose clock is `clock.now`. */
function setup(): { h: History; root: string; doc: string; clock: { now: number }; dir: string } {
  const root = tmpRoot()
  const clock = { now: T0 }
  const doc = path.join(root, 'Docs', 'Guide.md')
  const h = new History(root, () => new Date(clock.now))
  return { h, root, doc, clock, dir: path.join(root, 'history', historyKey(doc)) }
}

const entry = (ms: number): HistoryEntry => ({
  file: `${snapshotStamp(new Date(ms))}.md.gz`,
  at: new Date(ms).toISOString(),
  reason: 'timer',
  bytes: 10
})

describe('the history key and stamps', () => {
  it('is 16 hex characters of the SHA-256 of the lower-cased absolute path', () => {
    const doc = path.join(tmpRoot(), 'Guide.md')
    const want = createHash('sha256').update(path.resolve(doc).toLowerCase()).digest('hex').slice(0, 16)
    expect(historyKey(doc)).toBe(want)
    expect(historyKey(doc)).toMatch(/^[0-9a-f]{16}$/)
    expect(historyKey(doc.toUpperCase())).toBe(want)
    expect(historyKey(path.join(path.dirname(doc), 'Other.md'))).not.toBe(want)
  })

  it.runIf(process.platform === 'win32')('treats / and \\ and any letter case as the same Windows path', () => {
    expect(historyKey('C:\\Users\\Me\\Docs\\Guide.md')).toBe(historyKey('c:/users/me/DOCS/guide.md'))
    expect(historyKey('C:\\Users\\Me\\Docs\\Guide.md')).not.toBe(historyKey('D:\\Users\\Me\\Docs\\Guide.md'))
  })

  it('writes a UTC stamp with colons as dashes and no milliseconds', () => {
    expect(snapshotStamp(new Date('2026-10-15T18:02:11.987Z'))).toBe('2026-10-15T18-02-11Z')
    expect(snapshotStamp(new Date('2026-01-02T03:04:05.000Z'))).toBe('2026-01-02T03-04-05Z')
  })
})

describe('snapshot, list and read', () => {
  it('stores the text gzipped, names it by stamp and records it in index.json', async () => {
    const { h, doc, dir } = setup()
    const text = '\uFEFF# Prefáce\r\n\r\nP-1. Ünïcode ✓\r\n'
    const e = await h.snapshot(doc, text, 'save')
    expect(e).toEqual({ file: '2026-10-15T18-02-11Z.md.gz', at: '2026-10-15T18:02:11.987Z', reason: 'save', bytes: Buffer.byteLength(text, 'utf8') })
    expect(e.bytes).toBeGreaterThan(text.length)
    expect(gunzipSync(readFileSync(path.join(dir, e.file))).toString('utf8')).toBe(text)
    expect(JSON.parse(readFileSync(path.join(dir, 'index.json'), 'utf8'))).toEqual([e])
    expect(readFileSync(path.join(dir, 'index.json'), 'utf8').endsWith('\n')).toBe(true)
    expect(readdirSync(dir).sort()).toEqual(['2026-10-15T18-02-11Z.md.gz', 'index.json'])
  })

  it('reads back exactly what was stored, BOM and CRLF included', async () => {
    const { h, doc } = setup()
    const text = '\uFEFF---\r\ntitle: A\r\n---\r\n\r\nOne.\r\n'
    const e = await h.snapshot(doc, text, 'before-reload')
    expect((await h.read(doc, e.file)) === text).toBe(true)
  })

  it('lists newest first, every reason kept', async () => {
    const { h, doc, clock } = setup()
    const reasons: HistoryEntry['reason'][] = ['save', 'timer', 'before-reload', 'before-agent', 'before-save']
    for (const [i, r] of reasons.entries()) {
      clock.now = T0 + i * 60_000
      await h.snapshot(doc, `text ${i}`, r)
    }
    const list = await h.list(doc)
    expect(list.map((e) => e.reason)).toEqual([...reasons].reverse())
    expect(list.map((e) => e.file)).toEqual([
      '2026-10-15T18-06-11Z.md.gz',
      '2026-10-15T18-05-11Z.md.gz',
      '2026-10-15T18-04-11Z.md.gz',
      '2026-10-15T18-03-11Z.md.gz',
      '2026-10-15T18-02-11Z.md.gz'
    ])
    expect(await h.read(doc, list[0].file)).toBe('text 4')
  })

  it('adds -2, -3 when snapshots are taken in the same second', async () => {
    const { h, doc } = setup()
    const files = []
    for (let i = 0; i < 3; i++) files.push((await h.snapshot(doc, `v${i}`, 'save')).file)
    expect(files).toEqual(['2026-10-15T18-02-11Z.md.gz', '2026-10-15T18-02-11Z-2.md.gz', '2026-10-15T18-02-11Z-3.md.gz'])
    expect(await h.read(doc, files[2])).toBe('v2')
    expect((await h.list(doc)).map((e) => e.file)).toEqual([...files].reverse())
  })

  it('keeps every snapshot when several are taken at once', async () => {
    const { h, doc } = setup()
    const made = await Promise.all(Array.from({ length: 8 }, (_, i) => h.snapshot(doc, `v${i}`, 'timer')))
    expect(new Set(made.map((e) => e.file)).size).toBe(8)
    const list = await h.list(doc)
    expect(list).toHaveLength(8)
    for (const [i, e] of made.entries()) expect(await h.read(doc, e.file)).toBe(`v${i}`)
  })

  it('keeps a folder for each document and lists nothing for one with no history', async () => {
    const { h, doc, root } = setup()
    const other = path.join(root, 'Docs', 'Other.md')
    await h.snapshot(doc, 'a', 'save')
    expect(await h.list(other)).toEqual([])
    await h.snapshot(other, 'b', 'save')
    expect(await h.list(doc)).toHaveLength(1)
    expect(readdirSync(path.join(root, 'history'))).toHaveLength(2)
  })

  it('treats an unreadable index as empty and keeps the broken file', async () => {
    const { h, doc, dir } = setup()
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'index.json'), '{ not json')
    expect(await h.list(doc)).toEqual([])
    await h.snapshot(doc, 'fresh', 'save')
    expect(await h.list(doc)).toHaveLength(1)
    expect(readFileSync(path.join(dir, 'index.unreadable.json'), 'utf8')).toBe('{ not json')
  })

  it('leaves no temporary files behind', async () => {
    const { h, doc, dir } = setup()
    await h.snapshot(doc, 'a', 'save')
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('refuses names that are not snapshots of the document, and says what to do', async () => {
    const { h, doc } = setup()
    const e = await h.snapshot(doc, 'a', 'save')
    for (const bad of ['index.json', '../index.json', '..\\x.md.gz', 'C:\\x.md.gz', '2026-10-15T18-02-11Z.md', '']) {
      await expect(h.read(doc, bad), bad).rejects.toThrow("That isn't a snapshot of this document. Pick one from the history list.")
    }
    await expect(h.read(doc, '2020-01-01T00-00-00Z.md.gz')).rejects.toThrow("Couldn't open that snapshot: it's no longer there.")
    expect(await h.read(doc, e.file)).toBe('a')
  })

  it('says so when a snapshot file is damaged', async () => {
    const { h, doc, dir } = setup()
    const e = await h.snapshot(doc, 'a', 'save')
    writeFileSync(path.join(dir, e.file), 'not gzip')
    await expect(h.read(doc, e.file)).rejects.toThrow("Couldn't open that snapshot: the file is damaged.")
  })

  it('refuses a reason it does not know', async () => {
    const { h, doc } = setup()
    await expect(h.snapshot(doc, 'a', 'whenever' as HistoryEntry['reason'])).rejects.toThrow("Couldn't take a snapshot")
    expect(await h.list(doc)).toEqual([])
  })
})

describe('retention: 200 snapshots or 30 days, whichever keeps more', () => {
  const now = new Date(T0)

  it('deletes only what is both outside the newest 200 and older than 30 days', () => {
    const at = (daysAgo: number, i: number): HistoryEntry => entry(T0 - daysAgo * DAY - i * 1000)
    // 250 snapshots from 40 days ago, newest first: the 50 beyond the newest 200 are old, so they go.
    const old = Array.from({ length: 250 }, (_, i) => at(40, i))
    expect(expired(old, now)).toEqual(old.slice(KEEP_SNAPSHOTS))
    // 250 within the last day: more than 200, but none is 30 days old, so all stay.
    const fresh = Array.from({ length: 250 }, (_, i) => at(0.5, i))
    expect(expired(fresh, now)).toEqual([])
    // 200 old ones are kept: they are the newest 200.
    expect(expired(old.slice(0, 200), now)).toEqual([])
    // Old ones inside the newest 200 stay; old ones beyond it go; fresh ones beyond it stay.
    const mixed = [...Array.from({ length: 150 }, (_, i) => at(1, i)), ...Array.from({ length: 100 }, (_, i) => at(40, i))]
    expect(expired(mixed, now)).toEqual(mixed.slice(200))
    const young = [...Array.from({ length: 200 }, (_, i) => at(1, i)), ...Array.from({ length: 10 }, (_, i) => at(20, i))]
    expect(expired(young, now)).toEqual([])
  })

  it('counts exactly 30 days as still kept', () => {
    const e = Array.from({ length: 201 }, (_, i) => entry(T0 - i))
    e[200] = entry(T0 - KEEP_DAYS * DAY)
    expect(expired(e, now)).toEqual([])
    e[200] = entry(T0 - KEEP_DAYS * DAY - 1)
    expect(expired(e, now)).toEqual([e[200]])
  })

  /** An index of `n` snapshots a minute apart ending `endDaysAgo` days ago, with a real file for each of `real`. */
  function seed(dir: string, n: number, endDaysAgo: number, real: number): HistoryEntry[] {
    mkdirSync(dir, { recursive: true })
    const entries = Array.from({ length: n }, (_, i) => entry(T0 - endDaysAgo * DAY - (n - i) * 60_000))
    entries.forEach((e, i) => {
      if (i < real) writeFileSync(path.join(dir, e.file), 'x')
    })
    writeFileSync(path.join(dir, 'index.json'), JSON.stringify(entries))
    return entries
  }

  it('prunes on disk after a snapshot, files and index together', async () => {
    const { h, doc, dir } = setup()
    const old = seed(dir, 205, 40, 5)
    const first = old.slice(0, 5)
    for (const e of first) expect(existsSync(path.join(dir, e.file))).toBe(true)
    await h.snapshot(doc, 'new', 'save')
    const list = await h.list(doc)
    // 205 old + 1 new = 206; the 6 beyond the newest 200 are all older than 30 days.
    expect(list).toHaveLength(KEEP_SNAPSHOTS)
    expect(list[0].reason).toBe('save')
    expect(list.map((e) => e.file)).not.toContain(old[0].file)
    expect(list.map((e) => e.file)).toContain(old[old.length - 1].file)
    for (const e of first) expect(existsSync(path.join(dir, e.file))).toBe(false)
  })

  it('keeps more than 200 snapshots while they are all inside 30 days', async () => {
    const { h, doc, dir } = setup()
    const young = seed(dir, 205, 1, 5)
    await h.snapshot(doc, 'new', 'save')
    expect(await h.list(doc)).toHaveLength(206)
    for (const e of young.slice(0, 5)) expect(existsSync(path.join(dir, e.file))).toBe(true)
  })

  it('keeps old snapshots while there are fewer than 200', async () => {
    const { h, doc, dir } = setup()
    seed(dir, 3, 90, 3)
    await h.snapshot(doc, 'new', 'save')
    expect(await h.list(doc)).toHaveLength(4)
  })

  it('also removes the sidecar and PDF kept with a pruned snapshot', async () => {
    const { h, doc, dir } = setup()
    const old = seed(dir, 201, 40, 0)
    const stem = old[0].file.replace(/\.md\.gz$/, '')
    for (const name of [old[0].file, `${stem}.press.json.gz`, `${stem}.pdf`]) writeFileSync(path.join(dir, name), 'x')
    await h.snapshot(doc, 'new', 'save')
    expect(readdirSync(dir).filter((f) => f.startsWith(stem))).toEqual([])
  })
})


describe('PDF copies', () => {
  it('keeps the original as <stamp>.pdf with the reason before-save, and reads it back', async () => {
    const { h, doc, dir } = setup()
    const pdf = path.join(path.dirname(doc), 'Plan.pdf')
    const original = new Uint8Array([37, 80, 68, 70, 45, 49, 0, 255, 10])
    const e = await h.snapshotPdf(pdf, original)
    expect(e.file).toBe('2026-10-15T18-02-11Z.pdf')
    expect(e).toMatchObject({ reason: 'before-save', bytes: 9 })
    expect([...new Uint8Array(readFileSync(path.join(dir.replace(historyKey(doc), historyKey(pdf)), e.file)))]).toEqual([...original])
    expect((await h.list(pdf)).map((x) => x.file)).toEqual([e.file])
    expect([...(await h.readPdf(pdf, e.file))]).toEqual([...original])
  })

  it('names a second copy in the same second with -2, and prunes as documents do', async () => {
    const { h, doc, clock } = setup()
    const pdf = path.join(path.dirname(doc), 'Plan.pdf')
    const a = await h.snapshotPdf(pdf, new Uint8Array([1]))
    const b = await h.snapshotPdf(pdf, new Uint8Array([2]))
    expect([a.file, b.file]).toEqual(['2026-10-15T18-02-11Z.pdf', '2026-10-15T18-02-11Z-2.pdf'])
    clock.now = T0 + 40 * DAY
    await h.snapshotPdf(pdf, new Uint8Array([3]))
    expect((await h.list(pdf)).length).toBe(3) // fewer than 200: all kept
  })

  it('refuses to read a file that is not a saved PDF copy', async () => {
    const { h, doc } = setup()
    await expect(h.readPdf(doc, '../../x.pdf')).rejects.toThrow("isn't a saved copy")
    await expect(h.readPdf(doc, '2026-10-15T18-02-11Z.md.gz')).rejects.toThrow("isn't a saved copy")
    await expect(h.readPdf(doc, '2026-10-15T18-02-11Z.pdf')).rejects.toThrow('no longer there')
  })
})

describe('Word document copies', () => {
  it('keeps a .docx as <stamp>.docx with its reason, lists it, reads it back, and prunes it like the rest', async () => {
    const { h, doc, clock } = setup()
    const word = path.join(path.dirname(doc), 'Brief.docx')
    const bytes = new Uint8Array([80, 75, 3, 4, 9])
    const a = await h.keepFile(word, bytes, 'docx', 'before-save')
    const b = await h.keepFile(word, new Uint8Array([1]), 'docx', 'before-reload')
    expect([a.file, b.file]).toEqual(['2026-10-15T18-02-11Z.docx', '2026-10-15T18-02-11Z-2.docx'])
    expect(a).toMatchObject({ reason: 'before-save', bytes: 5 })
    expect((await h.list(word)).map((e) => e.reason)).toEqual(['before-reload', 'before-save'])
    expect([...(await h.readFile(word, a.file))]).toEqual([...bytes])
    clock.now = T0 + 40 * DAY
    await h.keepFile(word, new Uint8Array([2]), 'docx', 'recovery')
    expect((await h.list(word)).length).toBe(3)
  })

  it('refuses names that are not kept copies, and kinds it does not know', async () => {
    const { h, doc } = setup()
    await expect(h.readFile(doc, '2026-10-15T18-02-11Z.md.gz')).rejects.toThrow("isn't a saved copy")
    await expect(h.readFile(doc, '..\\2026-10-15T18-02-11Z.docx')).rejects.toThrow("isn't a saved copy")
    await expect(h.keepFile(doc, new Uint8Array([1]), 'exe' as 'docx', 'save')).rejects.toThrow("doesn't know")
  })
})
