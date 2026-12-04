// What main does with PDF files, without Electron so that tests can load it: read bytes, save atomically, write
// several new files at once. The dialogs and IPC are in pdfIpc.ts. Error texts say what happened and what to do.
import { promises as fsp } from 'fs'
import path from 'path'
import { safeFileName } from '@shared/fileNames'
import { baseName, fsError, requirePath } from './files'
import { writeAtomic } from './fsAtomic'

/** A PDF or a picture, as its bytes and when it last changed. */
export interface BinaryFile {
  path: string
  bytes: Uint8Array
  mtimeMs: number
}

/** The file's bytes. Raw errors become plain ones. */
export async function readBinary(file: string): Promise<BinaryFile> {
  requirePath(file)
  try {
    const fh = await fsp.open(file, 'r')
    try {
      const st = await fh.stat()
      if (st.isDirectory()) throw Object.assign(new Error('EISDIR'), { code: 'EISDIR' })
      const buf = await fh.readFile()
      return { path: file, bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), mtimeMs: st.mtimeMs }
    } finally {
      await fh.close()
    }
  } catch (e) {
    throw fsError(e, 'open', file)
  }
}

/** Writes bytes atomically (a temp file beside the target, then a rename) and returns when the file changed. */
export async function saveBinary(file: string, bytes: Uint8Array): Promise<{ mtimeMs: number }> {
  requirePath(file)
  if (!(bytes instanceof Uint8Array)) throw new Error("Couldn't save: there was nothing to write. Try saving again.")
  try {
    await writeAtomic(file, bytes)
    return { mtimeMs: (await fsp.stat(file)).mtimeMs }
  } catch (e) {
    throw fsError(e, 'save', file)
  }
}

/**
 * Writes new files into a folder, such as the parts of a split. A file that is already there is never replaced:
 * the call fails before writing anything. If a write fails part way, the files this call wrote are removed, so a
 * failed or cancelled job leaves no partial set. Returns the paths in the order given.
 */
export async function writeNewFiles(dir: string, files: { name: string; bytes: Uint8Array }[]): Promise<string[]> {
  requirePath(dir)
  const targets = files.map((f) => {
    const ext = /\.(pdf|png|txt)$/i.exec(f.name)
    return path.join(dir, safeFileName(ext ? f.name.slice(0, ext.index) : f.name, 'Untitled') + (ext ? ext[0].toLowerCase() : '.pdf'))
  })
  const seen = new Set<string>()
  for (const t of targets) {
    const key = t.toLowerCase()
    if (seen.has(key)) throw new Error(`Two of the files would be named ${baseName(t)}. Give them different names.`)
    seen.add(key)
    const there = await fsp.stat(t).then(() => true, () => false)
    if (there) throw new Error(`A file named ${baseName(t)} is already in that folder. Pick another folder or rename it.`)
  }
  const written: string[] = []
  try {
    for (let i = 0; i < files.length; i++) {
      await writeAtomic(targets[i], files[i].bytes)
      written.push(targets[i])
    }
  } catch (e) {
    for (const w of written) await fsp.rm(w, { force: true }).catch(() => {})
    throw fsError(e, 'save', targets[written.length] ?? dir)
  }
  return targets
}

/**
 * The PDFs in a folder, and in its subfolders when `sub` is set, sorted by path. Folders that can't be read are
 * passed over; at most `max` files are listed.
 */
export async function listPdfFiles(dir: string, sub: boolean, max = 5000): Promise<string[]> {
  requirePath(dir)
  const out: string[] = []
  const walk = async (d: string, depth: number): Promise<void> => {
    let entries: import('fs').Dirent[]
    try {
      entries = await fsp.readdir(d, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const e of entries) {
      if (out.length >= max) return
      const full = path.join(d, e.name)
      if (e.isFile() && /\.pdf$/i.test(e.name)) out.push(full)
      else if (sub && e.isDirectory() && depth < 12 && !e.name.startsWith('.')) await walk(full, depth + 1)
    }
  }
  await walk(dir, 0)
  return out
}
