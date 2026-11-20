import { existsSync, promises as fsp } from 'fs'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Payload } from '@shared/suite/link'
import { APP_FOLDERS, StandaloneLink, type StandaloneOptions } from '../../../src/main/suite/standalone'
import { tmpRoot } from './tmp'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function waitFor(ok: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error('Timed out waiting')
    await sleep(20)
  }
}

const transcript: Payload = { kind: 'transcript', from: 'scribe', title: 'Sync', recorded: '2026-10-18', lines: [{ t: 1, speaker: 'Alex', text: 'Hello.' }], marks: [] }
const planner = { app: 'planner' as const, board: 'b1', frame: 'f1' }
const PNG = Buffer.from('89504e470d0a1a0a', 'hex')

let links: StandaloneLink[] = []
afterEach(() => {
  for (const l of links) l.close()
  links = []
})

interface Rig {
  link: StandaloneLink
  root: string
  inbox: string
  got: Payload[]
  refused: { file: string; reason: string }[]
  stop: () => void
}

function rig(opts: Partial<StandaloneOptions> = {}, listen = true): Rig {
  const root = tmpRoot()
  const inbox = path.join(root, 'LeafWorks', 'inbox')
  const refused: Rig['refused'] = []
  const link = new StandaloneLink({
    inbox,
    appData: root,
    member: async () => 'Alex',
    onRefused: (file, reason) => refused.push({ file, reason }),
    pollMs: 40,
    settleMs: 0,
    ...opts
  })
  links.push(link)
  const got: Payload[] = []
  const stop = listen ? link.onPayload((p) => got.push(p)) : () => {}
  return { link, root, inbox, got, refused, stop }
}

/**
 * Puts a payload file in the inbox as a sender should: written and dated aside, then renamed into place, so the
 * watcher never meets it half-written or before it is dated.
 */
const drop = async (inbox: string, name: string, body: unknown, ageMs = 10_000): Promise<string> => {
  await fsp.mkdir(inbox, { recursive: true })
  const file = path.join(inbox, name)
  const aside = `${file}.tmp`
  await fsp.writeFile(aside, typeof body === 'string' ? body : JSON.stringify(body))
  const t = new Date(Date.now() - ageMs)
  await fsp.utimes(aside, t, t)
  await fsp.rename(aside, file)
  return file
}
const done = (inbox: string): Promise<string[]> => fsp.readdir(path.join(inbox, 'done')).then((n) => n.sort())
const left = async (inbox: string): Promise<string[]> => (await fsp.readdir(inbox)).filter((n) => n !== 'done').sort()

describe('StandaloneLink', () => {
  it('is the standalone link, and gives the member it was told or null', async () => {
    const a = rig({}, false)
    expect(a.link.name).toBe('standalone')
    expect(await a.link.member()).toEqual({ name: 'Alex' })
    expect(await rig({ member: async () => '  ' }, false).link.member()).toBeNull()
    expect(await rig({ member: async () => { throw new Error('x') } }, false).link.member()).toBeNull()
  })

  it('processes a payload file once, then moves it to done', async () => {
    const r = rig()
    await drop(r.inbox, 'one.json', transcript)
    await r.link.scan()
    expect(r.got).toEqual([transcript])
    expect(await left(r.inbox)).toEqual([])
    expect(await done(r.inbox)).toEqual(['one.json'])
    await r.link.scan()
    await r.link.scan()
    expect(r.got).toHaveLength(1)
  })

  it('moves a payload to done also when the done folder is not there yet, or was removed while LeafWorks runs', async () => {
    const r = rig()
    const doneDir = path.join(r.inbox, 'done')
    // The watcher's start makes the folder; remove it again so that the next file finds none.
    await waitFor(() => existsSync(doneDir))
    await fsp.rm(doneDir, { recursive: true, force: true })
    await drop(r.inbox, 'one.json', transcript)
    await r.link.scan()
    expect(r.got).toEqual([transcript])
    expect(await left(r.inbox)).toEqual([])
    expect(await done(r.inbox)).toEqual(['one.json'])
    // A refused file needs the folder too.
    await fsp.rm(doneDir, { recursive: true, force: true })
    await drop(r.inbox, 'bad.json', '{"kind": "transc', 10_000)
    await r.link.scan()
    expect(await done(r.inbox)).toEqual(['bad.rejected.json'])
    expect(r.refused.map((x) => x.file)).toEqual(['bad.json'])
  })

  it('a scan that is asked for returns after one round of its own, however often the polling asks for more', async () => {
    // Files that stay (they have not settled) make every round take a few file reads, longer than the polling gap, so
    // the polling asks for another round all the time. A caller must not wait for those: one round that began after
    // its call is what it is owed.
    const r = rig({ pollMs: 1, settleMs: 600_000 })
    for (let i = 0; i < 6; i++) await drop(r.inbox, `wait-${i}.json`, transcript, 0)
    const outcome = await Promise.race([r.link.scan().then(() => 'returned'), sleep(3000).then(() => 'still waiting')])
    expect(outcome).toBe('returned')
    expect(r.got).toHaveLength(0)
    expect(await left(r.inbox)).toHaveLength(6)
  })

  it('does not process the same name twice: a second file with the same name is a new payload, kept beside the first in done', async () => {
    const r = rig()
    await drop(r.inbox, 'same.json', transcript)
    await r.link.scan()
    await drop(r.inbox, 'same.json', { ...transcript, title: 'Second' })
    await r.link.scan()
    expect(r.got.map((p) => (p.kind === 'transcript' ? p.title : ''))).toEqual(['Sync', 'Second'])
    expect(await done(r.inbox)).toEqual(['same (2).json', 'same.json'])
  })

  it('notices a file dropped while it is watching, without a scan being asked for', async () => {
    const r = rig()
    await sleep(100)
    await drop(r.inbox, 'live.json', transcript)
    await waitFor(() => r.got.length === 1)
    expect(await done(r.inbox)).toEqual(['live.json'])
  })

  it('delivers what was waiting in the inbox when it starts listening, oldest first', async () => {
    const r = rig({}, false)
    await drop(r.inbox, 'b.json', { ...transcript, title: 'B' }, 5000)
    await drop(r.inbox, 'a.json', { ...transcript, title: 'A' }, 9000)
    const got: Payload[] = []
    r.link.onPayload((p) => got.push(p))
    await waitFor(() => got.length === 2)
    expect(got.map((p) => (p.kind === 'transcript' ? p.title : ''))).toEqual(['A', 'B'])
  })

  it('moves a picture beside its payload to done with it, and points the payload at the new place', async () => {
    const r = rig()
    await fsp.mkdir(r.inbox, { recursive: true })
    await fsp.writeFile(path.join(r.inbox, 'frame.png'), PNG)
    await drop(r.inbox, 'frame.json', { kind: 'figure', from: 'planner', png: 'frame.png', caption: 'Route Blue', source: planner })
    await r.link.scan()
    expect(r.got).toHaveLength(1)
    const p = r.got[0]
    expect(p.kind === 'figure' && p.png).toBe(path.join(r.inbox, 'done', 'frame.png'))
    expect(await done(r.inbox)).toEqual(['frame.json', 'frame.png'])
    expect(await left(r.inbox)).toEqual([])
    expect((await fsp.readFile(path.join(r.inbox, 'done', 'frame.png'))).equals(PNG)).toBe(true)
  })

  it('leaves a picture that lives elsewhere where it is', async () => {
    const r = rig()
    const elsewhere = path.join(r.root, 'Planboard', 'exports', 'still.png')
    await fsp.mkdir(path.dirname(elsewhere), { recursive: true })
    await fsp.writeFile(elsewhere, PNG)
    await drop(r.inbox, 'still.json', { kind: 'figure', from: 'planner', png: elsewhere, caption: '', source: planner })
    await r.link.scan()
    const p = r.got[0]
    expect(p.kind === 'figure' && p.png).toBe(elsewhere)
    expect((await fsp.stat(elsewhere)).isFile()).toBe(true)
    expect(await done(r.inbox)).toEqual(['still.json'])
  })

  it('waits for a payload that may still be written, and for a picture that may still be arriving', async () => {
    // Only the clock is held still, so that the ages below do not depend on how busy the PC is; files and timers are real.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const r = rig({ settleMs: 600 })
      await drop(r.inbox, 'young.json', transcript, 0)
      await r.link.scan()
      expect(r.got).toHaveLength(0)
      await drop(r.inbox, 'half.json', '{"kind": "transc', 1000)
      await drop(r.inbox, 'nopic.json', { kind: 'figure', from: 'planner', png: 'later.png', caption: 'x', source: planner }, 1000)
      await r.link.scan()
      expect(await left(r.inbox)).toEqual(['half.json', 'nopic.json', 'young.json'])
      expect(r.refused).toEqual([])
      vi.advanceTimersByTime(700)
      await r.link.scan()
      expect(r.got).toHaveLength(1) // young.json has settled; the other two still wait
      expect(await left(r.inbox)).toEqual(['half.json', 'nopic.json'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses a broken or invalid payload: moved to done as rejected, never delivered, with the reason', async () => {
    const r = rig()
    await drop(r.inbox, 'broken.json', '{"kind": "transc', 10_000)
    await drop(r.inbox, 'invalid.json', { kind: 'transcript', from: 'planner' })
    await drop(r.inbox, 'unknown.json', { kind: 'launch' })
    await drop(r.inbox, 'nopic.json', { kind: 'figure', from: 'planner', png: 'gone.png', caption: 'x', source: planner }, 10_000)
    await r.link.scan()
    expect(r.got).toHaveLength(0)
    expect(await left(r.inbox)).toEqual([])
    expect(await done(r.inbox)).toEqual(['broken.rejected.json', 'invalid.rejected.json', 'nopic.rejected.json', 'unknown.rejected.json'])
    const why = Object.fromEntries(r.refused.map((x) => [x.file, x.reason]))
    expect(why['broken.json']).toMatch(/not valid JSON/)
    expect(why['invalid.json']).toMatch(/must come from scribe/)
    expect(why['unknown.json']).toMatch(/not a payload kind/)
    expect(why['nopic.json']).toMatch(/gone\.png/)
  })

  it('ignores other files, files already in done, and rejected ones', async () => {
    const r = rig()
    await drop(r.inbox, 'notes.txt', 'hello')
    await fsp.mkdir(path.join(r.inbox, 'done'), { recursive: true })
    await fsp.writeFile(path.join(r.inbox, 'done', 'old.json'), JSON.stringify(transcript))
    await r.link.scan()
    expect(r.got).toHaveLength(0)
  })

  it('stops delivering when the listener is removed', async () => {
    const r = rig()
    r.stop()
    await drop(r.inbox, 'late.json', transcript)
    await r.link.scan()
    await sleep(120)
    expect(r.got).toHaveLength(0)
    expect(await left(r.inbox)).toEqual(['late.json'])
  })

  it('a listener that throws does not stop the others', async () => {
    const r = rig()
    r.link.onPayload(() => {
      throw new Error('boom')
    })
    const second: Payload[] = []
    r.link.onPayload((p) => second.push(p))
    await drop(r.inbox, 'x.json', transcript)
    await r.link.scan()
    expect(r.got).toHaveLength(1)
    expect(second).toHaveLength(1)
  })

  describe('send', () => {
    it("to LeafWorks writes a payload file in its own inbox, which it then receives", async () => {
      const r = rig()
      expect(await r.link.send('press', transcript)).toEqual({ ok: true })
      await waitFor(() => r.got.length === 1)
      expect(r.got[0]).toEqual(transcript)
    })

    it("to an app that has no inbox says BaseWorks isn't running", async () => {
      const r = rig({}, false)
      for (const to of ['planner', 'studio', 'scribe'] as const) {
        expect(await r.link.send(to, { kind: 'open', path: 'C:\\Docs\\Order.md' })).toEqual({ ok: false, message: "BaseWorks isn't running" })
      }
    })

    it('to an app that has an inbox writes the payload there', async () => {
      const r = rig({}, false)
      const inbox = path.join(r.root, APP_FOLDERS.planner, 'inbox')
      await fsp.mkdir(inbox, { recursive: true })
      const pdf: Payload = { kind: 'pdf', from: 'press', path: 'C:\\Docs\\Order.pdf', title: 'Order' }
      expect(await r.link.send('planner', pdf)).toEqual({ ok: true })
      const files = (await fsp.readdir(inbox)).filter((n) => n.endsWith('.json'))
      expect(files).toHaveLength(1)
      expect(JSON.parse(await fsp.readFile(path.join(inbox, files[0]), 'utf8'))).toEqual(pdf)
    })

    it('refuses a payload that is not valid, and says why', async () => {
      const r = rig({}, false)
      const bad = { kind: 'pdf', from: 'press', path: '', title: 't' } as Payload
      const res = await r.link.send('press', bad)
      expect(res.ok).toBe(false)
      expect(res.message).toMatch(/no path/)
    })
  })

  it('has no way to render a figure on its own', async () => {
    expect(await rig({}, false).link.requestRender(planner)).toBeNull()
  })

  it('notify records the call, and shows it only when it was given a way to', () => {
    const quiet = rig({}, false)
    quiet.link.notify({ title: 'Minutes ready', body: 'Sync' })
    expect(quiet.link.notices).toEqual([{ title: 'Minutes ready', body: 'Sync' }])

    const shown: string[] = []
    const loud = rig({ show: (n) => shown.push(n.title) }, false)
    loud.link.notify({ title: 'Hello', body: 'x' })
    expect(shown).toEqual(['Hello'])
    expect(loud.link.notices).toHaveLength(1)
  })
})
