// Tools on documents that are not open in a window: parse, run the tool, and for a change snapshot (before-agent), serialize and
// write atomically. The same pure tools run in the window on an open document (src/shared/agent/docTools.ts).
import { mergeChanges, type Author } from '@shared/review/sidecar'
import type { PressDoc } from '@shared/tg/model'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { runDocTool, type ToolOutcome } from '@shared/agent/docTools'
import { figureStatus, readWithStat, saveDocument } from '../files'
import type { History } from '../history'
import type { SidecarStore } from '../review'

export interface HeadlessCall {
  gate: 'run' | 'suggest'
  author: Author
  runId: string
  now: string
  newId: () => string
}

interface Cached { mtimeMs: number; size: number; doc: PressDoc; text: string }

export class HeadlessDocs {
  /** Parsed documents by path, reused while the file is unchanged so block ids stay the same between calls. */
  private cache = new Map<string, Cached>()
  private snapped = new Set<string>()

  constructor(
    private readonly history: History,
    private readonly sidecars: SidecarStore
  ) {}

  /** The document and its text as the file holds them now. */
  async load(path: string): Promise<{ doc: PressDoc; text: string }> {
    const key = path.toLowerCase()
    let st: { text: string; mtimeMs: number; size: number }
    try {
      st = await readWithStat(path)
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') throw new Error(`There is no file at ${path}. Check the path, or open the document in LeafWorks.`)
      throw new Error(`LeafWorks could not read ${path} (${code ?? (e as Error).message}). Check the file's permissions.`)
    }
    const hit = this.cache.get(key)
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size && hit.text === st.text) return { doc: hit.doc, text: hit.text }
    const doc = parseTg(st.text, path)
    this.cache.set(key, { mtimeMs: st.mtimeMs, size: st.size, doc, text: st.text })
    return { doc, text: st.text }
  }

  /** Runs a document tool on the file. A change is written; a suggestion goes to the sidecar and the file stays as it is. */
  run(name: string, args: Record<string, unknown>, path: string, call: HeadlessCall): Promise<unknown> {
    return this.sidecars.lock(path, () => this.runLocked(name, args, path, call))
  }

  private async runLocked(name: string, args: Record<string, unknown>, path: string, call: HeadlessCall): Promise<unknown> {
    const { doc, text } = await this.load(path)
    const sidecar = await this.sidecars.read(path)
    const out: ToolOutcome = runDocTool(name, args, doc, sidecar, {
      gate: call.gate,
      author: call.author,
      runId: call.runId,
      now: call.now,
      newId: call.newId,
      figures: (p) => figureStatus(path, p)
    })
    if (out.op) {
      // One before-agent snapshot for each run and document, taken before the run's first change.
      const key = `${call.runId}|${path.toLowerCase()}`
      if (!this.snapped.has(key)) {
        if (this.snapped.size > 500) this.snapped.clear()
        this.snapped.add(key)
        await this.history.snapshot(path, text, 'before-agent').catch(() => {})
      }
      const next = serializeTg(out.op.doc)
      const { mtimeMs } = await saveDocument(path, next)
      this.cache.set(path.toLowerCase(), { mtimeMs, size: Buffer.byteLength(next, 'utf8'), doc: out.op.doc, text: next })
    }
    // Only what the tool added or changed: a thread or decision written meanwhile stays.
    if (out.sidecar) await this.sidecars.update(path, (cur) => mergeChanges(sidecar, out.sidecar!, cur))
    return typeof out.result === 'object' && out.result !== null ? { ...out.result, opened: 'headless' } : out.result
  }
}
