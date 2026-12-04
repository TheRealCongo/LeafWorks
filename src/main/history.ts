// Ported from RoadWorks src/main/workspace/snapshots.ts (2.2.5): the gzip files, the stamp and the one-at-a-time
// writes. The folder, index and retention rule are Press's, as docs/spec/files.md (History) says.
import { createHash } from 'crypto'
import { promises as fsp } from 'fs'
import { join, resolve } from 'path'
import { promisify } from 'util'
import { gzip as gzipCb, gunzip as gunzipCb } from 'zlib'
import type { HistoryEntry } from '@shared/api'
import { writeAtomic } from './fsAtomic'

const gzip = promisify(gzipCb)
const gunzip = promisify(gunzipCb)

export const KEEP_SNAPSHOTS = 200
export const KEEP_DAYS = 30
const DAY = 24 * 3600_000

const REASONS: ReadonlySet<string> = new Set<HistoryEntry['reason']>([
  'save',
  'timer',
  'before-reload',
  'before-agent',
  'before-save',
  'recovery'
])

/**
 * `<stamp>.md.gz` as this module writes it: 2026-10-15T18-02-11Z, with -2, -3 when the second is taken. A PDF's
 * before-save copy is `<stamp>.pdf`, the original as it was; a Word document's copies are `<stamp>.docx`.
 */
const SNAPSHOT_FILE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z(?:-\d+)?\.(?:md\.gz|pdf|docx)$/
const KEPT_FILE = /\.(?:pdf|docx)$/

/** The history folder's name for a document: the first 16 hex characters of the SHA-256 of its lower-cased path. */
export function historyKey(docPath: string): string {
  return createHash('sha256').update(resolve(docPath).toLowerCase()).digest('hex').slice(0, 16)
}

/** 2026-10-15T18:02:11.123Z becomes 2026-10-15T18-02-11Z. */
export function snapshotStamp(d: Date): string {
  return d.toISOString().slice(0, 19).replace(/:/g, '-') + 'Z'
}

/** Which entries to delete: those outside the newest `KEEP_SNAPSHOTS` and also older than `KEEP_DAYS`. Newest first. */
export function expired(entries: HistoryEntry[], now: Date): HistoryEntry[] {
  return entries.filter((e, i) => i >= KEEP_SNAPSHOTS && now.getTime() - Date.parse(e.at) > KEEP_DAYS * DAY)
}

function validEntry(e: unknown): e is HistoryEntry {
  if (!e || typeof e !== 'object') return false
  const x = e as Record<string, unknown>
  return (
    typeof x.file === 'string' &&
    SNAPSHOT_FILE.test(x.file) &&
    typeof x.at === 'string' &&
    !Number.isNaN(Date.parse(x.at)) &&
    typeof x.reason === 'string' &&
    REASONS.has(x.reason) &&
    typeof x.bytes === 'number'
  )
}

export class History {
  private readonly root: string
  private readonly now: () => Date
  /** Snapshots and pruning run one at a time, so two quick snapshots never share a file name or lose an index entry. */
  private chain: Promise<unknown> = Promise.resolve()

  /** `root` is the folder that holds `history/` (the user-data folder, `%APPDATA%\LeafWorks`). */
  constructor(root: string, now: () => Date = () => new Date()) {
    this.root = root
    this.now = now
  }

  private dir(docPath: string): string {
    return join(this.root, 'history', historyKey(docPath))
  }

  /** The index in the order it was written (oldest first). A missing or unreadable index is an empty one. */
  private async readIndex(dir: string): Promise<HistoryEntry[]> {
    let text: string
    try {
      text = await fsp.readFile(join(dir, 'index.json'), 'utf8')
    } catch {
      return []
    }
    try {
      const raw: unknown = JSON.parse(text.replace(/^\uFEFF/, ''))
      return Array.isArray(raw) ? raw.filter(validEntry) : []
    } catch {
      // Keep the unreadable file for the user instead of silently writing over it.
      await fsp.copyFile(join(dir, 'index.json'), join(dir, 'index.unreadable.json')).catch(() => {})
      return []
    }
  }

  private writeIndex(dir: string, entries: HistoryEntry[]): Promise<void> {
    return writeAtomic(join(dir, 'index.json'), JSON.stringify(entries, null, 2) + '\n')
  }

  /** Snapshots of a document, newest first. */
  async list(docPath: string): Promise<HistoryEntry[]> {
    return (await this.readIndex(this.dir(docPath))).reverse()
  }

  /** A snapshot's text. */
  async read(docPath: string, file: string): Promise<string> {
    if (!SNAPSHOT_FILE.test(file)) {
      throw new Error("That isn't a snapshot of this document. Pick one from the history list.")
    }
    let data: Buffer
    try {
      data = await fsp.readFile(join(this.dir(docPath), file))
    } catch {
      throw new Error("Couldn't open that snapshot: it's no longer there. Pick another one from the history list.")
    }
    try {
      return (await gunzip(data)).toString('utf8')
    } catch {
      throw new Error("Couldn't open that snapshot: the file is damaged. Pick another one from the history list.")
    }
  }

  /**
   * Keeps a PDF as it was before Press saved over it: `<stamp>.pdf` beside the index, reason `before-save`. Not
   * compressed: a PDF is compressed already.
   */
  snapshotPdf(docPath: string, bytes: Uint8Array): Promise<HistoryEntry> {
    return this.keepFile(docPath, bytes, 'pdf', 'before-save')
  }

  /**
   * Keeps a whole file as it is (`<stamp>.pdf` or `<stamp>.docx`, not compressed: both are compressed already), with
   * the same pruning as text snapshots.
   */
  keepFile(docPath: string, bytes: Uint8Array, ext: 'pdf' | 'docx', reason: HistoryEntry['reason']): Promise<HistoryEntry> {
    const run = this.chain.catch(() => {}).then(() => this.takeFile(docPath, bytes, ext, reason))
    this.chain = run
    return run
  }

  /** A kept PDF's bytes. */
  readPdf(docPath: string, file: string): Promise<Uint8Array> {
    return this.readFile(docPath, file)
  }

  /** A kept file's bytes (a PDF's or a Word document's copy). */
  async readFile(docPath: string, file: string): Promise<Uint8Array> {
    if (!SNAPSHOT_FILE.test(file) || !KEPT_FILE.test(file)) {
      throw new Error("That isn't a saved copy of this file. Pick one from the history list.")
    }
    try {
      return new Uint8Array(await fsp.readFile(join(this.dir(docPath), file)))
    } catch {
      throw new Error("Couldn't open that copy: it's no longer there. Pick another one from the history list.")
    }
  }

  private async takeFile(docPath: string, bytes: Uint8Array, ext: 'pdf' | 'docx', reason: HistoryEntry['reason']): Promise<HistoryEntry> {
    if (!REASONS.has(reason) || (ext !== 'pdf' && ext !== 'docx')) {
      throw new Error("Couldn't keep a copy: LeafWorks doesn't know that kind of copy. Try saving again.")
    }
    const dir = this.dir(docPath)
    await fsp.mkdir(dir, { recursive: true })
    const entries = await this.readIndex(dir)
    const at = this.now()
    const stamp = snapshotStamp(at)
    const taken = new Set(entries.map((e) => e.file))
    let file = `${stamp}.${ext}`
    for (let n = 2; taken.has(file) || (await exists(join(dir, file))); n++) file = `${stamp}-${n}.${ext}`
    await writeAtomic(join(dir, file), bytes)
    const entry: HistoryEntry = { file, at: at.toISOString(), reason, bytes: bytes.byteLength }
    entries.push(entry)
    const drop = expired([...entries].reverse(), at)
    await this.writeIndex(dir, entries.filter((e) => !drop.includes(e)))
    for (const e of drop) await removeSnapshot(dir, e.file)
    return entry
  }

  /** Stores `text` as a new snapshot, then drops what the retention rule no longer keeps. */
  snapshot(docPath: string, text: string, reason: HistoryEntry['reason']): Promise<HistoryEntry> {
    const run = this.chain.catch(() => {}).then(() => this.take(docPath, text, reason))
    this.chain = run
    return run
  }

  private async take(docPath: string, text: string, reason: HistoryEntry['reason']): Promise<HistoryEntry> {
    if (!REASONS.has(reason)) {
      throw new Error("Couldn't take a snapshot: the reason isn't one LeafWorks knows. Try saving again.")
    }
    const dir = this.dir(docPath)
    await fsp.mkdir(dir, { recursive: true })
    const entries = await this.readIndex(dir)
    const at = this.now()
    const stamp = snapshotStamp(at)
    const taken = new Set(entries.map((e) => e.file))
    let file = `${stamp}.md.gz`
    for (let n = 2; taken.has(file) || (await exists(join(dir, file))); n++) file = `${stamp}-${n}.md.gz`

    // The snapshot first, then the index that names it: the index never points at a file that isn't there.
    await writeAtomic(join(dir, file), await gzip(Buffer.from(text, 'utf8')))
    const entry: HistoryEntry = { file, at: at.toISOString(), reason, bytes: Buffer.byteLength(text, 'utf8') }
    entries.push(entry)

    const drop = expired([...entries].reverse(), at)
    const kept = entries.filter((e) => !drop.includes(e))
    await this.writeIndex(dir, kept)
    for (const e of drop) await removeSnapshot(dir, e.file)
    return entry
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await fsp.access(file)
    return true
  } catch {
    return false
  }
}

/** The snapshot and, when there was one, its sidecar and PDF (docs/spec/files.md lists them with the same stamp). */
async function removeSnapshot(dir: string, file: string): Promise<void> {
  if (KEPT_FILE.test(file)) return void (await fsp.rm(join(dir, file), { force: true }).catch(() => {}))
  const stem = file.replace(/\.md\.gz$/, '')
  for (const name of [file, `${stem}.press.json.gz`, `${stem}.pdf`]) {
    await fsp.rm(join(dir, name), { force: true }).catch(() => {})
  }
}

let shared: History | null = null

/** The one History of this run: the window's file calls and the agent tools write to the same index. */
export function appHistory(root: string): History {
  return (shared ??= new History(root))
}
