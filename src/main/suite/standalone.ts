// StandaloneLink: SuiteLink on its own, without BaseWorks. The other apps reach
// LeafWorks through a drop folder, `%APPDATA%\LeafWorks\inbox\`: a `*.json` payload file, and any PNG beside it. Each
// file is processed once and then moved, with its PNG, into `inbox\done\`. Electron stays out of this file so that
// tests load it; main/suite/index.ts passes in what needs Electron (notifications).
import { watch, promises as fsp, type FSWatcher } from 'fs'
import path from 'path'
import type { FigureSource } from '@shared/review/sidecar'
import type { Payload, SuiteLink } from '@shared/suite/link'
import { validatePayload } from '@shared/suite/payloads'
import { newId } from '@shared/ids'
import { writeAtomic } from '../fsAtomic'

export interface Notice {
  title: string
  body: string
  open?: Payload
}

export interface StandaloneOptions {
  /** `%APPDATA%\LeafWorks\inbox`. Tests use a folder under their own userData. */
  inbox: string
  /** `%APPDATA%`: the other apps keep their folders in it, and an inbox of theirs sits inside. */
  appData: string
  /** The member's name: the profile name. */
  member: () => Promise<string | null>
  /** Shows a notification on the desktop. Left out, `notify` only records the call (test runs never show any). */
  show?: (n: Notice) => void
  /** Called with the reason when a file in the inbox is refused. */
  onRefused?: (file: string, reason: string) => void
  /** How often the inbox is read when the folder watcher misses a change. Default 1500. */
  pollMs?: number
  /** A file younger than this may still be being written, so it is left for the next round. Default 250. */
  settleMs?: number
}

/** Each app's folder under %APPDATA% (its Electron userData), and so where its inbox would be. */
export const APP_FOLDERS: Readonly<Record<'planner' | 'studio' | 'scribe' | 'press', string>> = {
  planner: 'RoadWorks',
  studio: 'ClipWorks',
  scribe: 'VoxWorks',
  press: 'LeafWorks'
}

/** A payload file larger than this is refused (a transcript of many hours is a few MB). */
export const MAX_PAYLOAD_BYTES = 20 * 1024 * 1024

const HUB_MESSAGE = "BaseWorks isn't running"

async function exists(p: string): Promise<boolean> {
  try {
    await fsp.stat(p)
    return true
  } catch {
    return false
  }
}

/** `name` or, when taken in `dir`, `name (2)`, `name (3)`... (before the extension). */
async function freeName(dir: string, name: string): Promise<string> {
  const ext = path.extname(name)
  const stem = name.slice(0, name.length - ext.length)
  for (let n = 1; n < 10_000; n++) {
    const candidate = n === 1 ? name : `${stem} (${n})${ext}`
    if (!(await exists(path.join(dir, candidate)))) return candidate
  }
  return `${stem}-${newId()}${ext}`
}

export class StandaloneLink implements SuiteLink {
  readonly name = 'standalone' as const
  /** Every notification asked for, newest last. */
  readonly notices: Notice[] = []

  private readonly subs = new Set<(p: Payload) => void>()
  private watcher: FSWatcher | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  /** The last round asked for: a round starts after it, so rounds never overlap. */
  private tail: Promise<void> = Promise.resolve()
  /** A round that is asked for but has not started: every call made before it starts shares it. */
  private waiting: Promise<void> | null = null
  private readonly seen = new Map<string, number>()

  constructor(private readonly opts: StandaloneOptions) {}

  get inbox(): string {
    return this.opts.inbox
  }

  async member(): Promise<{ name: string } | null> {
    const name = (await this.opts.member().catch(() => null))?.trim()
    return name ? { name } : null
  }

  onPayload(cb: (p: Payload) => void): () => void {
    this.subs.add(cb)
    if (this.subs.size === 1) void this.start()
    return () => {
      this.subs.delete(cb)
      if (!this.subs.size) this.stop()
    }
  }

  async send(to: 'planner' | 'studio' | 'scribe' | 'press', p: Payload): Promise<{ ok: boolean; message?: string }> {
    const checked = validatePayload(p)
    if (!checked.ok) return { ok: false, message: checked.error }
    const dir = to === 'press' ? this.opts.inbox : path.join(this.opts.appData, APP_FOLDERS[to], 'inbox')
    // The other app has an inbox only when it made one; without it, BaseWorks is the way there.
    if (to !== 'press' && !(await exists(dir))) return { ok: false, message: HUB_MESSAGE }
    try {
      await writeAtomic(path.join(dir, `${Date.now()}-${newId()}.json`), JSON.stringify(checked.payload, null, 2) + '\n')
      return { ok: true }
    } catch (e) {
      return { ok: false, message: `Couldn't write to the ${to} inbox: ${e instanceof Error ? e.message : String(e)}` }
    }
  }

  /** BaseWorks renders a fresh picture of a Planner frame or a Studio still. On its own, Press can't. */
  async requestRender(_source: FigureSource): Promise<string | null> {
    return null
  }

  notify(n: Notice): void {
    this.notices.push(n)
    if (this.opts.show) this.opts.show(n)
  }

  /** Stops watching the inbox and forgets every listener. */
  close(): void {
    this.subs.clear()
    this.stop()
  }

  // ---------------------------------------------------------------- the inbox

  private async start(): Promise<void> {
    try {
      await fsp.mkdir(path.join(this.opts.inbox, 'done'), { recursive: true })
    } catch {
      return // no inbox, no payloads; the folder can't be made (read-only profile)
    }
    if (!this.subs.size) return
    try {
      this.watcher = watch(this.opts.inbox, () => void this.scan())
      this.watcher.on('error', () => {})
    } catch {
      this.watcher = null
    }
    this.timer = setInterval(() => void this.scan(), this.opts.pollMs ?? 1500)
    this.timer.unref?.()
    void this.scan()
  }

  private stop(): void {
    this.watcher?.close()
    this.watcher = null
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /**
   * Reads the inbox once, and returns when a round that began after this call is over. Rounds never overlap: a call made
   * while one runs gets the next, and calls made before that one starts share it. A caller never waits for rounds that
   * other calls (the watcher, the polling) ask for after its own, however slow the PC is.
   */
  scan(): Promise<void> {
    if (this.waiting) return this.waiting
    const round = this.tail.then(() => {
      this.waiting = null
      return this.round().catch(() => {})
    })
    this.waiting = round
    this.tail = round
    return round
  }

  private async round(): Promise<void> {
    let names: string[]
    try {
      names = (await fsp.readdir(this.opts.inbox)).filter((n) => /\.json$/i.test(n) && !/\.rejected\.json$/i.test(n))
    } catch {
      return
    }
    const files: { name: string; mtimeMs: number }[] = []
    for (const name of names) {
      try {
        const st = await fsp.stat(path.join(this.opts.inbox, name))
        if (st.isFile()) files.push({ name, mtimeMs: st.mtimeMs })
      } catch {
        // gone already
      }
    }
    files.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name))
    for (const f of files) {
      if (!this.subs.size) return
      await this.process(f.name, f.mtimeMs)
    }
  }

  private async process(name: string, mtimeMs: number): Promise<void> {
    const file = path.join(this.opts.inbox, name)
    const age = Date.now() - mtimeMs
    const settle = this.opts.settleMs ?? 250
    if (age < settle) return // maybe still being written: the next round
    let raw: unknown
    try {
      const st = await fsp.stat(file)
      if (st.size > MAX_PAYLOAD_BYTES) return void (await this.refuse(name, 'The file is larger than 20 MB, which is too big for a payload.'))
      raw = JSON.parse((await fsp.readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    } catch (e) {
      if (e instanceof SyntaxError) {
        // Half-written files fix themselves; give one a few seconds before calling it broken.
        if (age < 5000) return
        return void (await this.refuse(name, 'The file is not valid JSON.'))
      }
      return // unreadable for now (locked, or already moved): the next round
    }
    const checked = validatePayload(raw)
    if (!checked.ok) return void (await this.refuse(name, checked.error))
    let payload = checked.payload
    const done = path.join(this.opts.inbox, 'done')
    let pictureInInbox: string | null = null

    if (payload.kind === 'figure') {
      const png = path.isAbsolute(payload.png) ? payload.png : path.join(this.opts.inbox, payload.png)
      if (!(await isFile(png))) {
        if (age < 5000) return // the picture may still be arriving
        return void (await this.refuse(name, `The picture ${payload.png} isn't there. Send the figure again.`))
      }
      payload = { ...payload, png }
      // A picture left in the inbox goes to done with its payload; one that lives elsewhere stays where it is.
      if (path.dirname(path.resolve(png)).toLowerCase() === path.resolve(this.opts.inbox).toLowerCase()) pictureInInbox = png
    }
    // Processed once: the move is what makes it so. A file that can't be moved is not delivered, so it can't repeat.
    // The folder is made here too: a round can run before start() has made it, and a person may have removed it.
    try {
      await fsp.mkdir(done, { recursive: true })
      await fsp.rename(file, path.join(done, await freeName(done, name)))
    } catch {
      return
    }
    if (payload.kind === 'figure' && pictureInInbox) {
      try {
        const target = await freeName(done, path.basename(pictureInInbox))
        await fsp.rename(pictureInInbox, path.join(done, target))
        payload = { ...payload, png: path.join(done, target) }
      } catch {
        // it stays in the inbox, and the payload still points at it
      }
    }
    for (const cb of [...this.subs]) {
      try {
        cb(payload)
      } catch {
        // one listener's mistake doesn't stop the others
      }
    }
  }

  private async refuse(name: string, reason: string): Promise<void> {
    const from = path.join(this.opts.inbox, name)
    const done = path.join(this.opts.inbox, 'done')
    try {
      await fsp.mkdir(done, { recursive: true })
      await fsp.rename(from, path.join(done, await freeName(done, name.replace(/\.json$/i, '.rejected.json'))))
    } catch {
      return
    }
    this.opts.onRefused?.(name, reason)
  }
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await fsp.stat(p)).isFile()
  } catch {
    return false
  }
}
