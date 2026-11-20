// The sidecar (<name>.press.json beside a document) on disk: read it, change it one writer at a time, write it
// atomically, delete it when it would be empty (docs/spec/files.md). Every writer goes through here: the window's
// threads, agents' comments and suggestions, the Suggestions list, the figure recorder (suite/figureSource.ts, which
// changes only `figures`) and the .press import (packages.ts).
import { promises as fsp } from 'fs'
import { emptySidecar, mergeChanges, parseSidecar, sidecarAfter, sidecarPathFor, validateSidecar, type Sidecar } from '@shared/review/sidecar'
import { writeAtomic } from './fsAtomic'

type Obj = Record<string, unknown>

/** The file's text, or null when there is no file. */
async function readText(file: string): Promise<string | null> {
  try {
    return await fsp.readFile(file, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

/** The file as plain JSON. A file that is not a JSON object is left alone and the error says what to do. */
function parseObject(text: string, file: string): Obj {
  const name = file.split(/[\\/]/).pop()
  let parsed: unknown
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error(`The review file ${name} beside the document isn't valid JSON, so LeafWorks left it alone and the change was not saved. Fix or delete it, then try again.`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`The review file ${name} isn't a JSON object, so LeafWorks left it alone and the change was not saved. Fix or delete it, then try again.`)
  }
  return parsed as Obj
}

export class SidecarStore {
  private chains = new Map<string, Promise<unknown>>()
  private locks = new Map<string, Promise<unknown>>()

  /** `onChange(docPath)` runs after every write, so the window can list the suggestions again. */
  constructor(private readonly onChange: (docPath: string) => void = () => {}) {}

  /** Resolves when the changes queued so far for this document are written (never rejects). */
  private settled(docPath: string): Promise<unknown> {
    return (this.chains.get(docPath.toLowerCase()) ?? Promise.resolve()).catch(() => {})
  }

  /** The sidecar as it is on disk now, after the changes queued before this call. A missing or broken file reads as empty (writing a broken file is refused). */
  async read(docPath: string): Promise<Sidecar> {
    await this.settled(docPath)
    try {
      return parseSidecar(await fsp.readFile(sidecarPathFor(docPath), 'utf8')).sidecar
    } catch {
      return emptySidecar()
    }
  }

  /**
   * The threads and suggestions, once the changes queued before this call are written, with a warning for each entry
   * that could not be read. A missing file gives none; a broken one says so.
   */
  async review(docPath: string): Promise<{ threads: Sidecar['threads']; suggestions: Sidecar['suggestions']; warnings: string[] }> {
    await this.settled(docPath)
    const text = await readText(sidecarPathFor(docPath))
    if (text === null) return { threads: [], suggestions: [], warnings: [] }
    const { sidecar, warnings } = parseSidecar(text)
    return { threads: sidecar.threads, suggestions: sidecar.suggestions, warnings }
  }

  /**
   * Applies `change` to the latest sidecar and writes the result. Changes to one sidecar run one at a time, each on
   * what the one before wrote. The write keeps what `change` did not touch: a file that is not valid JSON is left
   * alone (the call fails with a plain message), and figures, alt text, export settings and later fields stay as
   * they are. A sidecar left holding nothing is deleted. `seed` is the file's content as plain JSON when there is no
   * file yet (a package brings one), so what Press does not read in it stays.
   */
  update(docPath: string, change: (s: Sidecar) => Sidecar, seed?: Record<string, unknown>): Promise<Sidecar> {
    const key = docPath.toLowerCase()
    const run = (this.chains.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const file = sidecarPathFor(docPath)
      const before = await readText(file)
      const raw = before === null ? (seed ?? null) : parseObject(before, file)
      const next = change(validateSidecar(raw).sidecar)
      const text = sidecarAfter(raw, next)
      if (text === null) {
        if (before === null) return next
        await fsp.rm(file, { force: true })
      } else if (text === before) {
        return next
      } else {
        await writeAtomic(file, text)
      }
      this.onChange(docPath)
      return next
    })
    this.chains.set(key, run)
    return run
  }

  /**
   * Adds suggestions made in the window (Compare's Turn into suggestions) to the file's: only these are added, so a
   * thread, a decision or an agent's suggestion written meanwhile stays. Refuses a list that is not whole suggestions.
   * Returns the suggestions the file holds now.
   */
  async addSuggestions(docPath: string, list: unknown): Promise<Sidecar['suggestions']> {
    const clean = Array.isArray(list) ? validateSidecar({ suggestions: list }).sidecar.suggestions : []
    if (!Array.isArray(list) || clean.length !== list.length) throw new Error('The suggestions were incomplete, so nothing was saved.')
    const none = emptySidecar()
    return (await this.update(docPath, (cur) => mergeChanges(none, { ...none, suggestions: clean }, cur))).suggestions
  }

  /**
   * Runs `fn` alone for this document: reading its sidecar, running a tool and writing both is one step, so two agent
   * calls at once never lose each other's comments or suggestions. (update() has its own, shorter queue.)
   */
  lock<T>(docPath: string, fn: () => Promise<T>): Promise<T> {
    const key = docPath.toLowerCase()
    const run = (this.locks.get(key) ?? Promise.resolve()).catch(() => {}).then(fn)
    this.locks.set(key, run)
    return run
  }
}
