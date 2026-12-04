// Watches open documents for changes made by other programs (an agent, git, a teammate): fs.watch on the folder,
// filtered by file name so it survives atomic rename-saves, plus a poll of modified time and size as the backstop.
// A change is reported only when the text really differs from the last text we read, saved or reported for that
// file, so our own saves (and touches that change nothing) never come back as changes. A Word document (.docx) is
// compared by a fingerprint of its bytes instead of its text.
import { createHash } from 'crypto'
import { watch as fsWatch, promises as fsp } from 'fs'
import type { FSWatcher } from 'fs'
import path from 'path'
import type { FileChange } from '@shared/api'
import { readWithStat } from './files'

/** Files compared by their bytes, not their text. */
export const isBinaryDoc = (file: string): boolean => /\.docx$/i.test(file)

/** What the watcher compares for a binary file: a SHA-256 of its bytes. */
export function fingerprint(bytes: Uint8Array): string {
  return 'sha256:' + createHash('sha256').update(bytes).digest('hex')
}

/** The file's text (or a binary file's fingerprint), modified time and size. */
async function readKnown(file: string): Promise<{ text: string; mtimeMs: number; size: number }> {
  if (!isBinaryDoc(file)) return readWithStat(file)
  const fh = await fsp.open(file, 'r')
  try {
    const st = await fh.stat()
    if (st.isDirectory()) throw Object.assign(new Error('EISDIR'), { code: 'EISDIR' })
    return { text: fingerprint(await fh.readFile()), mtimeMs: st.mtimeMs, size: st.size }
  } finally {
    await fh.close()
  }
}

export interface WatcherOptions {
  /** How often to look at every file's modified time and size. Default 5000 ms. */
  pollMs?: number
  /** How long to wait after the last file event before reading. Default 250 ms. */
  debounceMs?: number
  /** Turn off fs.watch and rely on the poll (tests use this to exercise the poll). Default on. */
  events?: boolean
}

interface Entry {
  path: string
  dir: string
  /** The file's name, folded for comparing with the names fs.watch reports. */
  name: string
  /** The last text read, saved or reported; null when the file was gone. */
  known: string | null
  /** `mtime:size` as last seen, or 'missing'. */
  stat: string
  fsw: FSWatcher | null
  timer: ReturnType<typeof setTimeout> | null
  checking: boolean
  /** A check was asked for while one was running or one of our writes was in progress. */
  again: boolean
  /** Our own writes in progress. */
  busy: number
  /** Bumped by every read or write we note, so a check that overlapped one throws its result away. */
  epoch: number
  failures: number
  closed: boolean
}

const WIN32 = process.platform === 'win32'
const MAX_SEEN = 20
/** A file that can't be read (locked by the other program) is retried this many times before it counts as gone. */
const READ_TRIES = 3

/** Paths and names compare without regard to case on Windows. */
const fold = (s: string): string => (WIN32 ? s.toLowerCase() : s)
const keyOf = (file: string): string => fold(path.resolve(file))

export class Watcher {
  private readonly entries = new Map<string, Entry>()
  /** Text read or saved before the file was watched (the renderer reads, then asks to watch). */
  private readonly seen = new Map<string, string>()
  private readonly onChange: (change: FileChange) => void
  private readonly pollMs: number
  private readonly debounceMs: number
  private readonly events: boolean
  private pollTimer: ReturnType<typeof setInterval> | null = null

  constructor(onChange: (change: FileChange) => void, opts: WatcherOptions = {}) {
    this.onChange = onChange
    this.pollMs = opts.pollMs ?? 5000
    this.debounceMs = opts.debounceMs ?? 250
    this.events = opts.events ?? true
  }

  /** True while the document is watched. This is also the set of documents whose folder press-doc:// may serve. */
  isWatched(file: string): boolean {
    return this.entries.has(keyOf(file))
  }

  /** Starts watching a document. Watching it again changes nothing. */
  async watch(file: string): Promise<void> {
    const key = keyOf(file)
    if (this.entries.has(key)) return
    // The baseline is the text the renderer read (or saved) before asking to watch, else the file as it is now.
    let known: string | null | undefined = this.seen.get(key)
    let stat = ''
    if (known === undefined) {
      try {
        const r = await readKnown(file)
        known = r.text
        stat = `${r.mtimeMs}:${r.size}`
      } catch {
        known = null
      }
      // A read or save we were told about while waiting is newer than ours.
      const told = this.seen.get(key)
      if (told !== undefined) {
        known = told
        stat = ''
      }
      if (this.entries.has(key)) return
    }
    // With no stat yet, the first poll checks the file against the baseline.
    this.seen.delete(key)
    const full = path.resolve(file)
    const e: Entry = {
      path: file,
      dir: path.dirname(full),
      name: fold(path.basename(full)),
      known,
      stat,
      fsw: null,
      timer: null,
      checking: false,
      again: false,
      busy: 0,
      epoch: 0,
      failures: 0,
      closed: false
    }
    this.entries.set(key, e)
    this.listen(e)
    this.startPoll()
  }

  unwatch(file: string): void {
    const key = keyOf(file)
    const e = this.entries.get(key)
    if (!e) return
    this.entries.delete(key)
    e.closed = true
    if (e.timer) clearTimeout(e.timer)
    e.fsw?.close()
    if (this.entries.size === 0) this.stopPoll()
  }

  /** The text just read from or about to be on disk by our own doing: changes to exactly this text are not reported. */
  noteText(file: string, text: string): void {
    const key = keyOf(file)
    const e = this.entries.get(key)
    if (e) {
      e.known = text
      e.epoch++
      return
    }
    this.seen.delete(key)
    this.seen.set(key, text)
    if (this.seen.size > MAX_SEEN) this.seen.delete(this.seen.keys().next().value as string)
  }

  /**
   * Runs `write`, which puts `text` in the file. The watcher holds back its own checks meanwhile, so neither the old
   * file nor the finished write is taken for another program's change.
   */
  async writing<T>(file: string, text: string, write: () => Promise<T>): Promise<T> {
    const e = this.entries.get(keyOf(file))
    if (!e) {
      const r = await write()
      this.noteText(file, text)
      return r
    }
    e.busy++
    e.epoch++
    try {
      const r = await write()
      e.known = text
      return r
    } finally {
      e.busy--
      e.epoch++
      if (e.again) {
        e.again = false
        this.schedule(e)
      }
    }
  }

  close(): void {
    for (const file of [...this.entries.values()].map((e) => e.path)) this.unwatch(file)
    this.seen.clear()
    this.stopPoll()
  }

  // ---------------------------------------------------------------- inside

  private listen(e: Entry): void {
    if (!this.events || e.fsw) return
    try {
      const w = fsWatch(e.dir, { persistent: false }, (_event, name) => {
        if (name == null || fold(String(name)) === e.name) this.schedule(e)
      })
      // If the folder goes away the watcher dies; the poll sets it up again when the folder is back.
      w.on('error', () => {
        w.close()
        if (e.fsw === w) e.fsw = null
      })
      e.fsw = w
    } catch {
      e.fsw = null
    }
  }

  private schedule(e: Entry): void {
    if (e.closed) return
    if (e.timer) clearTimeout(e.timer)
    e.timer = setTimeout(() => {
      e.timer = null
      void this.check(e)
    }, this.debounceMs)
    e.timer.unref()
  }

  private startPoll(): void {
    if (this.pollTimer) return
    this.pollTimer = setInterval(() => void this.poll(), this.pollMs)
    this.pollTimer.unref()
  }

  private stopPoll(): void {
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = null
  }

  private async poll(): Promise<void> {
    for (const e of [...this.entries.values()]) {
      this.listen(e)
      const now = await statKey(e.path)
      if (!e.closed && now !== e.stat) this.schedule(e)
    }
  }

  private async check(e: Entry): Promise<void> {
    if (e.closed) return
    if (e.busy > 0 || e.checking) {
      e.again = true
      return
    }
    e.checking = true
    const epoch = e.epoch
    let text: string | null = null
    let stat = 'missing'
    let mtimeMs = 0
    let unreadable = false
    try {
      const r = await readKnown(e.path)
      text = r.text
      stat = `${r.mtimeMs}:${r.size}`
      mtimeMs = r.mtimeMs
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      unreadable = code !== 'ENOENT' && code !== 'ENOTDIR'
    }
    e.checking = false
    // One of our reads or writes overlapped this one: its answer may be stale, so look again.
    const again = e.again || e.busy > 0 || e.epoch !== epoch
    e.again = false
    if (e.closed) return
    if (again) return this.schedule(e)

    if (unreadable && ++e.failures < READ_TRIES) return this.schedule(e)
    e.failures = 0
    e.stat = stat
    if (text === e.known) return
    e.known = text
    this.onChange({ path: e.path, text, mtimeMs })
  }
}

async function statKey(file: string): Promise<string> {
  try {
    const st = await fsp.stat(file)
    return `${st.mtimeMs}:${st.size}`
  } catch {
    return 'missing'
  }
}
