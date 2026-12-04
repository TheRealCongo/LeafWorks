// Recovery copies. While a document has unsaved changes, a copy of its text is written to
// `%APPDATA%\LeafWorks\recovery\<id>.md` 30 s after the last edit; each new copy overwrites the last. A Word document's
// copy is the whole file, `<id>.docx`. `session.json` beside them lists the copies. A document that is saved or closed
// has its copy removed, and the list goes when it is empty, so a clean exit leaves nothing. After a crash the next
// start finds the list and offers the copies. Nothing here ever writes to a document's own file.
import { promises as fsp } from 'fs'
import { join } from 'path'
import type { RecoveryItem } from '@shared/api'
import { writeAtomic } from './fsAtomic'

/** A copy is written this long after the last edit. */
export const RECOVERY_DELAY_MS = 30_000
/** While edits never pause, a copy is still written this long after the first one that wasn't copied yet. */
export const RECOVERY_MAX_WAIT_MS = 120_000

/** The delay in a test run (PRESS_TEST=1) may be set with PRESS_RECOVERY_MS; anywhere else it is 30 s. */
export function recoveryDelay(env: Record<string, string | undefined>): number {
  if (env.PRESS_TEST !== '1') return RECOVERY_DELAY_MS
  const n = Number(env.PRESS_RECOVERY_MS)
  return Number.isFinite(n) && n >= 0 && env.PRESS_RECOVERY_MS !== '' ? Math.round(n) : RECOVERY_DELAY_MS
}

/** How long to wait from `now` for a copy that is due `delay` ms after `since`. Never negative. */
export function dueIn(since: number, now: number, delay: number): number {
  return Math.max(0, since + delay - now)
}

/** Ids are the renderer's document ids (letters, digits, `_` and `-`). Anything else can't name a file. */
export function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id)
}

interface SessionFile {
  format: 'press-recovery'
  version: 1
  documents: RecoveryItem[]
}

/** The text of session.json for these copies, with a final newline. */
export function sessionText(items: RecoveryItem[]): string {
  const file: SessionFile = { format: 'press-recovery', version: 1, documents: items }
  return JSON.stringify(file, null, 2) + '\n'
}

/** The copies a session.json names. Bad entries are skipped; nothing is thrown. */
export function parseSession(text: string): RecoveryItem[] {
  let raw: unknown
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return []
  }
  const docs = (raw as { documents?: unknown } | null)?.documents
  if (!Array.isArray(docs)) return []
  const out: RecoveryItem[] = []
  const seen = new Set<string>()
  for (const d of docs) {
    const x = (d ?? {}) as Record<string, unknown>
    if (!validId(x.id) || seen.has(x.id)) continue
    if (typeof x.at !== 'string' || Number.isNaN(Date.parse(x.at))) continue
    if (typeof x.name !== 'string' || !x.name) continue
    if (x.path !== null && typeof x.path !== 'string') continue
    seen.add(x.id)
    out.push({ id: x.id, path: x.path as string | null, name: x.name, at: x.at, bytes: typeof x.bytes === 'number' ? x.bytes : 0, ...(x.kind === 'word' ? { kind: 'word' as const } : {}) })
  }
  return out
}

/** What a copy holds: a TG document's text, or a Word document's file. */
export type CopyBody = string | Uint8Array

const extOf = (kind: RecoveryItem['kind']): string => (kind === 'word' ? 'docx' : 'md')
const sizeOf = (body: CopyBody): number => (typeof body === 'string' ? Buffer.byteLength(body, 'utf8') : body.byteLength)

interface Pending {
  path: string | null
  name: string
  body: CopyBody
  editedAt: number
  /** When the first edit that has no copy yet was reported. */
  firstAt: number
  timer: ReturnType<typeof setTimeout> | null
}

export interface RecoveryOptions {
  delayMs?: number
  maxWaitMs?: number
  now?: () => number
}

export class Recovery {
  readonly dir: string
  private readonly delay: number
  private readonly maxWait: number
  private readonly now: () => number
  private readonly pending = new Map<string, Pending>()
  /** Every copy on disk, left over from the last run or written in this one. */
  private items = new Map<string, RecoveryItem>()
  /** The copies the last run left behind and the user hasn't dealt with yet. */
  private left: RecoveryItem[] = []
  /** File changes run one at a time. */
  private chain: Promise<unknown> = Promise.resolve()

  /** `root` is the folder that holds `recovery/` (the user-data folder, `%APPDATA%\LeafWorks`). */
  constructor(root: string, opts: RecoveryOptions = {}) {
    this.dir = join(root, 'recovery')
    this.delay = opts.delayMs ?? RECOVERY_DELAY_MS
    this.maxWait = opts.maxWaitMs ?? RECOVERY_MAX_WAIT_MS
    this.now = opts.now ?? Date.now
  }

  private file(id: string, kind?: RecoveryItem['kind']): string {
    return join(this.dir, `${id}.${extOf(kind)}`)
  }

  /** Removes a document's copy, whichever kind it is. */
  private async remove(id: string): Promise<void> {
    await fsp.rm(this.file(id), { force: true })
    await fsp.rm(this.file(id, 'word'), { force: true })
  }

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.catch(() => {}).then(fn)
    this.chain = next
    return next
  }

  /** Reads session.json left by the last run: the copies that are still there become the left-over list. */
  async load(): Promise<void> {
    let text: string | null = null
    try {
      text = await fsp.readFile(join(this.dir, 'session.json'), 'utf8')
    } catch {
      text = null
    }
    if (text === null) return
    const listed = parseSession(text)
    if (!listed.length && text.trim() !== '') {
      // Keep an unreadable list for the user instead of silently dropping it.
      await fsp.copyFile(join(this.dir, 'session.json'), join(this.dir, 'session.unreadable.json')).catch(() => {})
    }
    const present: RecoveryItem[] = []
    for (const it of listed) {
      try {
        const st = await fsp.stat(this.file(it.id, it.kind))
        present.push({ ...it, bytes: st.size })
      } catch {
        // The copy is gone; nothing to offer.
      }
    }
    this.left = present.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    this.items = new Map(present.map((i) => [i.id, i]))
    if (present.length !== listed.length) await this.writeSession()
  }

  private async writeSession(): Promise<void> {
    const list = [...this.items.values()]
    if (!list.length) {
      await fsp.rm(join(this.dir, 'session.json'), { force: true })
      return
    }
    await writeAtomic(join(this.dir, 'session.json'), sessionText(list))
  }

  /**
   * A document has unsaved changes. A copy is written `delay` ms after `editedAt`, or `maxWait` ms after the first
   * report that has no copy yet, whichever comes first. Reporting again moves the first of the two. A Word document
   * sends its file as `bytes` (its `text` is ignored).
   */
  dirty(id: string, info: { path: string | null; name: string; text: string; bytes?: Uint8Array; editedAt: number }): void {
    if (!validId(id)) return
    const now = this.now()
    const p = this.pending.get(id)
    const word = info.bytes instanceof Uint8Array
    const cur: Pending = {
      path: info.path,
      name: info.name || (word ? 'Untitled.docx' : 'Untitled.md'),
      body: word ? info.bytes! : info.text,
      editedAt: info.editedAt,
      firstAt: p?.firstAt ?? now,
      timer: null
    }
    if (p?.timer) clearTimeout(p.timer)
    const wait = Math.min(dueIn(info.editedAt, now, this.delay), dueIn(cur.firstAt, now, this.maxWait))
    cur.timer = setTimeout(() => void this.write(id), wait)
    this.pending.set(id, cur)
  }

  private write(id: string): Promise<void> {
    const p = this.pending.get(id)
    if (!p) return Promise.resolve()
    p.timer = null
    const body = p.body
    const kind = typeof body === 'string' ? undefined : ('word' as const)
    p.firstAt = this.now()
    return this.run(async () => {
      // The document may have been saved or closed while this waited its turn.
      if (!this.pending.has(id)) return
      await writeAtomic(this.file(id, kind), body)
      this.items.set(id, { id, path: p.path, name: p.name, at: new Date(this.now()).toISOString(), bytes: sizeOf(body), ...(kind ? { kind } : {}) })
      await this.writeSession()
    }).catch(() => {
      // A copy that can't be written is retried on the next edit; the document itself is untouched.
    })
  }

  /** The document is saved or closed: its copy and its place in the list go. */
  clean(id: string): Promise<void> {
    if (!validId(id)) return Promise.resolve()
    const p = this.pending.get(id)
    if (p?.timer) clearTimeout(p.timer)
    this.pending.delete(id)
    return this.run(async () => {
      await this.remove(id)
      if (this.items.delete(id)) await this.writeSession()
    }).catch(() => {})
  }

  /** The copies the last run left behind, newest first. */
  list(): RecoveryItem[] {
    return [...this.left]
  }

  /** A left-over copy: a TG document's text, or a Word document's file. */
  async read(id: string): Promise<CopyBody> {
    const item = this.left.find((i) => i.id === id)
    if (!item) throw new Error("That recovery copy isn't there any more. Close the Recovery list and look again.")
    try {
      return item.kind === 'word' ? new Uint8Array(await fsp.readFile(this.file(id, 'word'))) : await fsp.readFile(this.file(id), 'utf8')
    } catch {
      throw new Error("Couldn't read that recovery copy: the file is gone or locked. Discard it from the list.")
    }
  }

  /**
   * Hands a left-over copy to the document `newId` that now holds it: the copy becomes that document's own, so it
   * stays protected from the first moment, and the left-over entry is gone. A Word copy comes back as `bytes`.
   */
  async take(id: string, newId: string): Promise<{ text: string; bytes?: Uint8Array; path: string | null; name: string; kind?: 'word' }> {
    if (!validId(newId)) throw new Error("Couldn't open the recovery copy: the document has no usable id. Try again.")
    const body = await this.read(id)
    const item = this.left.find((i) => i.id === id)!
    this.left = this.left.filter((i) => i.id !== id)
    await this.run(async () => {
      await writeAtomic(this.file(newId, item.kind), body)
      this.items.delete(id)
      this.items.set(newId, { id: newId, path: item.path, name: item.name, at: new Date(this.now()).toISOString(), bytes: item.bytes, ...(item.kind ? { kind: item.kind } : {}) })
      await this.writeSession()
      await fsp.rm(this.file(id, item.kind), { force: true })
    })
    if (typeof body === 'string') return { text: body, path: item.path, name: item.name }
    return { text: '', bytes: body, path: item.path, name: item.name, kind: 'word' }
  }

  /** Throws a left-over copy away. */
  discard(id: string): Promise<void> {
    this.left = this.left.filter((i) => i.id !== id)
    if (!validId(id)) return Promise.resolve()
    return this.run(async () => {
      await this.remove(id)
      if (this.items.delete(id)) await this.writeSession()
    }).catch(() => {})
  }

  /** Resolves once every file change so far is done (before the process ends). */
  flush(): Promise<void> {
    return this.chain.then(
      () => {},
      () => {}
    )
  }
}
