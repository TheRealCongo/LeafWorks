// What main does with document files, without Electron so that tests can load it: read, save, the recent list and
// copying a figure in. The dialogs and IPC are in fileIpc.ts. Error texts say what happened and what to do next.
import { constants, existsSync, promises as fsp } from 'fs'
import path from 'path'
import type { FileText, Settings } from '@shared/api'
import type { FigureStatus } from '@shared/preflight/rules'
import { MAX_RECENT } from '@shared/settings'
import { IMAGE_MIME } from './docProtocol'
import { writeAtomic } from './fsAtomic'

export type Recent = Settings['recent']

export interface DialogFilter {
  name: string
  extensions: string[]
}

const MARKDOWN: DialogFilter = { name: 'Markdown', extensions: ['md'] }
const WORD: DialogFilter = { name: 'Word document', extensions: ['docx'] }
const PDF: DialogFilter = { name: 'PDF', extensions: ['pdf'] }

/** The file types the open dialog offers. The first filter is the one shown. */
export function openFilters(kind: 'doc' | 'pdf' | 'image' | 'any'): DialogFilter[] {
  if (kind === 'doc') return [MARKDOWN, WORD]
  if (kind === 'pdf') return [PDF]
  if (kind === 'image') return [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp'] }]
  const all: DialogFilter = { name: 'Documents and PDFs', extensions: ['md', 'docx', 'pdf'] }
  return [all, MARKDOWN, WORD, PDF, { name: 'All files', extensions: ['*'] }]
}

export const SAVE_FILTERS: DialogFilter[] = [MARKDOWN]

/** The file type Save as offers: a Word document's own, else Markdown. */
export function saveFilters(suggestedPath: string): DialogFilter[] {
  if (/\.docx$/i.test(suggestedPath)) return [WORD]
  if (/\.pdf$/i.test(suggestedPath)) return [PDF]
  return SAVE_FILTERS
}

/** A file's bytes. Errors are the plain-words ones. */
export async function readBytes(file: string): Promise<Uint8Array> {
  requirePath(file)
  try {
    const st = await fsp.stat(file)
    if (st.isDirectory()) throw Object.assign(new Error('EISDIR'), { code: 'EISDIR' })
    return new Uint8Array(await fsp.readFile(file))
  } catch (e) {
    throw fsError(e, 'open', file)
  }
}

/** Writes bytes atomically and returns when the file was modified. */
export async function saveBytes(file: string, bytes: Uint8Array): Promise<{ mtimeMs: number }> {
  requirePath(file)
  if (!(bytes instanceof Uint8Array)) throw new Error("Couldn't save: there was nothing to write. Try saving again.")
  try {
    await writeAtomic(file, bytes)
    return { mtimeMs: (await fsp.stat(file)).mtimeMs }
  } catch (e) {
    throw fsError(e, 'save', file)
  }
}

// ---------------------------------------------------------------- errors

function codeOf(e: unknown): string {
  return (e as NodeJS.ErrnoException | undefined)?.code ?? ''
}

/** The file's name without its folder, whichever separator the path uses. */
export function baseName(file: string): string {
  return file.split(/[\\/]/).pop() || file
}

type Action = 'open' | 'save' | 'figure'

/** A plain-words error: what happened to which file, and what to do. No error codes, no stack. */
export function fsError(e: unknown, action: Action, file: string): Error {
  const name = baseName(file)
  const code = codeOf(e)
  const gone = code === 'ENOENT' || code === 'ENOTDIR'
  const denied = code === 'EACCES' || code === 'EPERM'
  let what: string
  let why: string
  if (action === 'open') {
    what = `open ${name}`
    if (gone) why = "the file doesn't exist. Check the path or open another file."
    else if (denied) why = "LeafWorks isn't allowed to read it. Check the file's permissions or open another file."
    else if (code === 'EBUSY') why = 'another program has it locked. Close that program and try again.'
    else if (code === 'EISDIR') why = "it's a folder, not a document. Pick a .md or .pdf file."
    else why = 'something went wrong while reading it. Try again, or open another file.'
  } else if (action === 'save') {
    what = `save ${name}`
    if (gone) why = "its folder doesn't exist. Choose another place with Save as."
    else if (denied) why = "LeafWorks isn't allowed to write there. Check the folder's permissions or use Save as."
    else if (code === 'EBUSY') why = 'another program has the file open. Close that program and save again.'
    else if (code === 'ENOSPC') why = 'the disk is full. Free some space and save again.'
    else if (code === 'EROFS') why = 'that location is read-only. Choose another place with Save as.'
    else if (code === 'EISDIR') why = 'that name belongs to a folder. Choose another name with Save as.'
    else why = 'something went wrong while writing it. Try again, or use Save as.'
  } else {
    what = `add ${name} as a figure`
    if (gone) why = "the image doesn't exist. Pick another image."
    else if (denied) why = "LeafWorks isn't allowed to read it or to write the figures folder. Check the permissions."
    else why = 'something went wrong while copying it. Try again, or pick another image.'
  }
  return new Error(`Couldn't ${what}: ${why}`)
}

/** `file` as a string, which must be a full path. Anything else is a mistake worth a plain message. */
export function requirePath(file: unknown): string {
  if (typeof file === 'string' && path.isAbsolute(file)) return file
  throw new Error(
    "Couldn't use that path because it isn't a full path (for example C:\\Docs\\Guide.md). Pick the file again."
  )
}

// ---------------------------------------------------------------- read, save

/** The text of `file` exactly as stored (a BOM stays U+FEFF, CRLF stays) and its modified time. Raw errors. */
export async function readWithStat(file: string): Promise<{ text: string; mtimeMs: number; size: number }> {
  const fh = await fsp.open(file, 'r')
  try {
    const st = await fh.stat()
    if (st.isDirectory()) throw Object.assign(new Error('EISDIR'), { code: 'EISDIR' })
    const text = await fh.readFile('utf8')
    return { text, mtimeMs: st.mtimeMs, size: st.size }
  } finally {
    await fh.close()
  }
}

export async function readDocument(file: string): Promise<FileText> {
  requirePath(file)
  try {
    const { text, mtimeMs } = await readWithStat(file)
    return { path: file, text, mtimeMs }
  } catch (e) {
    throw fsError(e, 'open', file)
  }
}

/** Writes `text` atomically and returns when the file was modified. */
export async function saveDocument(file: string, text: string): Promise<{ mtimeMs: number }> {
  requirePath(file)
  if (typeof text !== 'string') throw new Error("Couldn't save: there was no text to write. Try saving again.")
  try {
    await writeAtomic(file, text)
    return { mtimeMs: (await fsp.stat(file)).mtimeMs }
  } catch (e) {
    throw fsError(e, 'save', file)
  }
}

export async function fileExists(file: string): Promise<boolean> {
  try {
    await fsp.stat(requirePath(file))
    return true
  } catch {
    return false
  }
}

// ---------------------------------------------------------------- recent

/** Paths that Windows treats as one file compare equal: same letters in any case, `/` or `\`. */
export function recentKey(file: string, win32 = process.platform === 'win32'): string {
  return win32 ? path.win32.normalize(file).toLowerCase() : path.posix.normalize(file)
}

/** The recent list with `file` first: the same file once (case-insensitive on Windows), at most 30 entries. */
export function addToRecent(
  recent: Recent,
  file: string,
  kind: 'doc' | 'pdf',
  openedAt: string,
  win32 = process.platform === 'win32'
): Recent {
  const key = recentKey(file, win32)
  const was = recent.find((r) => recentKey(r.path, win32) === key)
  const rest = recent.filter((r) => recentKey(r.path, win32) !== key)
  // A pinned file stays pinned when it is opened again, and a PDF keeps the page it was closed on.
  const first: Recent[number] = { path: file, kind: kind === 'pdf' ? 'pdf' : 'doc', openedAt, ...(was?.pinned ? { pinned: true } : {}), ...(was?.page ? { page: was.page } : {}) }
  return trimRecent([first, ...rest])
}

/** At most 30 entries: the oldest unpinned ones go first, so a pinned file stays until the pins alone are too many. */
export function trimRecent(list: Recent): Recent {
  const out = [...list]
  while (out.length > MAX_RECENT) {
    // Never the newest entry (index 0), which is the file just opened.
    let drop = -1
    for (let i = out.length - 1; i > 0; i--) {
      if (!out[i].pinned) {
        drop = i
        break
      }
    }
    out.splice(drop < 0 ? out.length - 1 : drop, 1)
  }
  return out
}

// ---------------------------------------------------------------- figures

/** True when `child` is `dir` or below it. */
export function isInside(dir: string, child: string): boolean {
  const rel = path.relative(dir, child)
  return rel !== '' && rel.split(/[\\/]/)[0] !== '..' && !path.isAbsolute(rel)
}

/** `Photo.png` is `Photo (2).png` for n = 2, `Photo (3).png` for n = 3. */
export function numberedName(name: string, n: number): string {
  if (n <= 1) return name
  const ext = path.extname(name)
  return `${name.slice(0, name.length - ext.length)} (${n})${ext}`
}

const MAX_COPIES = 1000

/**
 * Makes an image usable by a document: returns its path relative to the document, with forward slashes. An image
 * already in the document's folder (or below it) stays where it is. Any other is copied into `figures/` beside the
 * document: an identical file already there is reused, and a different file with the same name is never replaced
 * (the copy becomes `name (2).png`, `name (3).png`, ...).
 */
export async function importFigure(docPath: string, imagePath: string): Promise<string> {
  const doc = requirePath(docPath)
  const image = requirePath(imagePath)
  const name = baseName(image)
  if (!IMAGE_MIME[path.extname(name).toLowerCase()]) {
    throw new Error(
      `Couldn't add ${name} as a figure: LeafWorks shows PNG, JPG, GIF, WebP, SVG and BMP images. Pick one of those.`
    )
  }
  const dir = path.dirname(doc)
  try {
    if (isInside(dir, image)) {
      await fsp.stat(image)
      return path.relative(dir, image).split(path.sep).join('/')
    }
    const figures = path.join(dir, 'figures')
    await fsp.mkdir(figures, { recursive: true })
    let data: Buffer | null = null
    for (let n = 1; n <= MAX_COPIES; n++) {
      const copy = numberedName(name, n)
      try {
        await fsp.copyFile(image, path.join(figures, copy), constants.COPYFILE_EXCL)
        return `figures/${copy}`
      } catch (e) {
        if (codeOf(e) !== 'EEXIST') throw e
      }
      data ??= await fsp.readFile(image)
      if (data.equals(await fsp.readFile(path.join(figures, copy)))) return `figures/${copy}`
    }
  } catch (e) {
    throw fsError(e, 'figure', image)
  }
  throw new Error(
    `Couldn't add ${name} as a figure: the figures folder already holds ${MAX_COPIES} images with that name. ` +
      'Rename the image.'
  )
}

// ---------------------------------------------------------------- figure checks

/** What a figure path (as written in the document) is on disk: an image, missing, or a file Press does not show. */
export function figureStatus(docPath: string, rel: string): FigureStatus {
  if (!IMAGE_MIME[path.extname(rel).toLowerCase()]) return 'not-image'
  const full = path.isAbsolute(rel) ? rel : path.join(path.dirname(docPath), ...rel.split('/'))
  return existsSync(full) ? 'ok' : 'missing'
}
