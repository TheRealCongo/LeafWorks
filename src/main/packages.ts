// Making .leafworks packages and importing them (and .press packages from before the rename) (docs/spec/files.md, Packages). A package is a zip, made with fflate: the
// document, its sidecar, and every file the document refers to. A figure inside the document's folder keeps its path;
// one from outside is stored as assets/<sha256>.<ext> and the packaged document points there.
//
// Ported from RoadWorks src/main/workspace/packages.ts (2.1.0): the zip layout, the manifest check, the refusal
// of unsafe entry names and the atomic write. Press's packages hold one document, and import never overwrites.
import { createHash } from 'crypto'
import { promises as fsp } from 'fs'
import path from 'path'
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import { safeFileName } from '@shared/fileNames'
import {
  MAX_ENTRY_BYTES,
  PACKAGE_MANIFEST,
  assetName,
  badEntryName,
  fileReferences,
  isManifestName,
  manifestText,
  numberedFolder,
  parseManifest,
  rewriteReferences,
  sourceText,
  type Imported,
  type PackageInfo,
  type PackageManifest,
  type PackageSummary
} from '@shared/packages'
import { sidecarPathFor } from '@shared/review/sidecar'
import { getMeta } from '@shared/tg/model'
import { parseTg } from '@shared/tg/parse'
import { writeAtomic } from './fsAtomic'
import { isInside } from './files'
import type { SidecarStore } from './review'

export class PackageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PackageError'
  }
}

const mb = (n: number): string => `${Math.round(n / (1024 * 1024))} MB`
const baseName = (file: string): string => file.split(/[\\/]/).pop() || file

// ---------------------------------------------------------------- making a package

export interface MakeOptions {
  docPath: string
  /** The document's text when it is not what the file holds (the window has changes that are not saved). */
  text?: string
  /** Writes the sidecar without its threads and suggestions (#47). */
  leaveOutReview?: boolean
  createdBy: string
  /** The version of Press, for the manifest. */
  app: string
  now?: Date
}

export interface MadePackage extends PackageSummary {
  bytes: Uint8Array
}

/** A file that is a plain file, or null. */
async function readFileIf(file: string): Promise<Buffer | null> {
  try {
    const st = await fsp.stat(file)
    return st.isFile() ? await fsp.readFile(file) : null
  } catch {
    return null
  }
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The object with its keys renamed by `map`, in the same order. */
function renameKeys(o: Obj, map: ReadonlyMap<string, string>): { out: Obj; changed: boolean } {
  let changed = false
  const out: Obj = {}
  for (const [k, v] of Object.entries(o)) {
    const to = map.get(k)
    if (to !== undefined && to !== k) changed = true
    out[to ?? k] = v
  }
  return { out, changed }
}

/** A package's sidecar as plain JSON, or null when it is not a JSON object. */
function sidecarObject(data: Uint8Array): Obj | null {
  try {
    const raw: unknown = JSON.parse(strFromU8(data).replace(/^\uFEFF/, ''))
    return isObj(raw) ? raw : null
  } catch {
    return null
  }
}

interface PackedSidecar {
  data: Uint8Array | null
  leftOut: { threads: number; suggestions: number }
  warning?: string
}

/**
 * The sidecar as the package holds it. It is read as plain JSON so that what Press does not know about stays. Kept as
 * it is unless a figure's path changed (its key in `figures` and `alt` follows) or the review is left out.
 */
function packSidecar(file: Buffer | null, rename: ReadonlyMap<string, string>, leaveOutReview: boolean): PackedSidecar {
  const none = { threads: 0, suggestions: 0 }
  if (!file) return { data: null, leftOut: none }
  let raw: unknown
  try {
    raw = JSON.parse(file.toString('utf8').replace(/^\uFEFF/, ''))
  } catch {
    raw = null
  }
  if (!isObj(raw)) return { data: null, leftOut: none, warning: "The document's review file is not valid JSON, so it is not in the package." }
  let changed = false
  const leftOut = { threads: 0, suggestions: 0 }
  if (leaveOutReview) {
    leftOut.threads = Array.isArray(raw['threads']) ? raw['threads'].length : 0
    leftOut.suggestions = Array.isArray(raw['suggestions']) ? raw['suggestions'].length : 0
    raw['threads'] = []
    raw['suggestions'] = []
    changed = true
  }
  for (const key of ['figures', 'alt']) {
    const value = raw[key]
    if (!isObj(value)) continue
    const r = renameKeys(value, rename)
    if (r.changed) {
      raw[key] = r.out
      changed = true
    }
  }
  if (!changed) return { data: new Uint8Array(file), leftOut }
  // With the review left out and nothing else to keep, the sidecar would be empty, so there is none.
  const held = (k: string): boolean => (Array.isArray(raw[k]) ? raw[k].length > 0 : isObj(raw[k]) && Object.keys(raw[k] as Obj).length > 0)
  if (!['threads', 'suggestions', 'figures', 'alt'].some(held) && raw['export'] === undefined) return { data: null, leftOut }
  return { data: strToU8(JSON.stringify(raw, null, 2) + '\n'), leftOut }
}

const COMPRESSED = /\.(png|jpe?g|gif|webp|zip|gz|mp4|pdf)$/i

/**
 * Packs a document. Reads the document, its sidecar and the files it refers to; changes none of them. Figures inside
 * the document's folder keep their relative path, others go to `assets/` and the packaged document is rewritten to
 * point there. A figure that is missing is listed in `missing` and left as written.
 */
export async function makePackage(o: MakeOptions): Promise<MadePackage> {
  const docPath = path.resolve(o.docPath)
  const dir = path.dirname(docPath)
  const document = path.basename(docPath)
  let original: Buffer
  if (o.text !== undefined) original = Buffer.from(o.text, 'utf8')
  else {
    const read = await readFileIf(docPath)
    if (!read) throw new PackageError(`There is no document at ${docPath}. Check the path.`)
    original = read
  }
  const text = original.toString('utf8')
  const doc = parseTg(text, docPath)

  const entries = new Map<string, Uint8Array>()
  const lower = new Map<string, string>()
  const rename = new Map<string, string>()
  const missing: string[] = []
  const warnings: string[] = []
  let outside = 0

  for (const ref of fileReferences(doc)) {
    const full = path.isAbsolute(ref) ? path.normalize(ref) : path.join(dir, ...ref.split('/'))
    const bytes = await readFileIf(full)
    if (!bytes) {
      missing.push(ref)
      continue
    }
    if (bytes.length > MAX_ENTRY_BYTES) throw new PackageError(`${baseName(full)} is ${mb(bytes.length)}, more than the 200 MB a package file can be. Make it smaller, then pack the document again.`)
    const inside = isInside(dir, full)
    const name = inside ? path.relative(dir, full).split(path.sep).join('/') : assetName(createHash('sha256').update(bytes).digest('hex'), full)
    const reserved = name.toLowerCase() === document.toLowerCase() || name.toLowerCase() === path.basename(sidecarPathFor(docPath)).toLowerCase() || isManifestName(name)
    if (reserved) {
      warnings.push(`${ref} has the name of a file the package keeps for itself, so it is not in the package.`)
      continue
    }
    const seen = lower.get(name.toLowerCase())
    if (seen !== undefined) {
      // The same file written two ways (figures/A.png and figures/a.png on Windows) is one entry.
      if (!Buffer.from(entries.get(seen) as Uint8Array).equals(bytes)) throw new PackageError(`Two different figures are named ${seen} apart from their letter case, which Windows can't tell apart. Rename one of them, then pack the document again.`)
      if (ref !== seen) rename.set(ref, seen)
      continue
    }
    lower.set(name.toLowerCase(), name)
    entries.set(name, bytes)
    if (!inside) outside++
    if (ref !== name) rename.set(ref, name)
  }

  let docBytes: Uint8Array = new Uint8Array(original)
  if (rename.size) {
    const rewritten = sourceText(doc) === text ? rewriteReferences(doc, rename) : null
    if (rewritten === null) throw new PackageError(`LeafWorks could not read where the figures of ${document} are written, so it did not pack it. Check the document, then try again.`)
    docBytes = strToU8(rewritten)
  }

  const sidecar = packSidecar(await readFileIf(sidecarPathFor(docPath)), rename, o.leaveOutReview === true)
  if (sidecar.warning) warnings.push(sidecar.warning)

  const manifest: PackageManifest = {
    format: 'press-package',
    version: 1,
    document,
    createdAt: (o.now ?? new Date()).toISOString(),
    createdBy: o.createdBy,
    app: o.app
  }
  const files: Zippable = { [PACKAGE_MANIFEST]: [strToU8(manifestText(manifest)), { level: 6 }], [document]: [docBytes, { level: 6 }] }
  if (sidecar.data) files[path.basename(sidecarPathFor(docPath))] = [sidecar.data, { level: 6 }]
  for (const [name, bytes] of entries) files[name] = [bytes, { level: COMPRESSED.test(name) ? 0 : 6 }]

  return {
    bytes: zipSync(files, { mtime: o.now ?? new Date() }),
    document,
    files: Object.keys(files).length,
    figures: entries.size,
    outside,
    missing,
    leftOut: sidecar.leftOut,
    warnings
  }
}

/** Packs a document and writes the package at `outPath`, atomically. The document is never the output. */
export async function writePackage(o: MakeOptions, outPath: string): Promise<PackageSummary & { path: string; bytes: number }> {
  const out = path.resolve(outPath)
  if (!/\.leafworks$/i.test(out)) throw new PackageError(`A package file must end in .leafworks, but ${baseName(out)} does not.`)
  const { bytes, ...summary } = await makePackage(o)
  await writeAtomic(out, bytes)
  return { ...summary, path: out, bytes: bytes.length }
}

// ---------------------------------------------------------------- opening a package

export interface Unpacked {
  manifest: PackageManifest
  /** Every file by its name inside the package, the manifest and the folders left out. */
  files: Map<string, Uint8Array>
}

/** Opens the zip and checks it. Refuses unsafe names and entries over 200 MB before anything is unpacked. */
export function unpackPackage(bytes: Uint8Array): Unpacked {
  const declared = new Map<string, number>()
  const seen = new Set<string>()
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(bytes, {
      filter: (f) => {
        if (f.name.endsWith('/')) {
          const why = badEntryName(f.name)
          if (why) throw new PackageError(`The package can't be unpacked: it holds a folder named "${f.name}" and ${why}. Ask the sender to make the package again.`)
          return false
        }
        const why = badEntryName(f.name)
        if (why) throw new PackageError(`The package can't be unpacked: it holds a file named "${f.name}" and ${why}. Ask the sender to make the package again.`)
        if (f.originalSize > MAX_ENTRY_BYTES) throw new PackageError(`The package can't be unpacked: ${f.name} is ${mb(f.originalSize)}, more than the 200 MB a package file can be.`)
        const key = f.name.toLowerCase()
        if (seen.has(key)) throw new PackageError(`The package can't be unpacked: it holds ${f.name} twice (Windows does not tell letter cases apart).`)
        seen.add(key)
        declared.set(f.name, f.originalSize)
        return true
      }
    })
  } catch (e) {
    if (e instanceof PackageError) throw e
    throw new PackageError('This file is not a LeafWorks package, or it is damaged.')
  }
  for (const [name, data] of Object.entries(entries)) {
    if (data.length !== declared.get(name)) throw new PackageError(`The package is damaged: ${name} is not the size the package says. Ask the sender to make it again.`)
  }
  const raw = entries[PACKAGE_MANIFEST]
  if (!raw) throw new PackageError('This file is not a LeafWorks package.')
  const parsed = parseManifest(strFromU8(raw))
  if (!parsed.ok) throw new PackageError(parsed.error)
  const files = new Map<string, Uint8Array>()
  for (const [name, data] of Object.entries(entries)) if (name !== PACKAGE_MANIFEST) files.set(name, data)
  if (!files.has(parsed.manifest.document)) throw new PackageError(`The package says it holds ${parsed.manifest.document}, but that file is not in it.`)
  return { manifest: parsed.manifest, files }
}

/** The folder name for a document: its title made safe for Windows. */
function folderNameFor(unpacked: Unpacked): { title: string; folder: string } {
  const doc = unpacked.files.get(unpacked.manifest.document) as Uint8Array
  const stem = unpacked.manifest.document.replace(/\.md$/i, '')
  const title = (getMeta(parseTg(strFromU8(doc)), 'title') ?? '').trim() || stem
  return { title, folder: safeFileName(title, safeFileName(stem, 'Package')) }
}

async function exists(p: string): Promise<boolean> {
  try {
    await fsp.access(p)
    return true
  } catch {
    return false
  }
}

/** The folder inside `parent` that a package called `name` would be unpacked into: `name`, or `name (2)`, `name (3)`... */
export async function planFolder(parent: string, name: string): Promise<string> {
  for (let n = 1; n <= MAX_FOLDERS; n++) {
    const dir = path.join(parent, numberedFolder(name, n))
    if (!(await exists(dir))) return dir
  }
  throw new PackageError(`The folder ${parent} already holds ${MAX_FOLDERS} folders named ${name}. Pick another folder.`)
}

const MAX_FOLDERS = 1000

/** Why a write failed, in words: the disk is full, the place is not allowed, or something else. */
function whyNotWritten(e: unknown): string {
  const code = (e as NodeJS.ErrnoException).code
  if (code === 'ENOSPC') return 'the disk is full'
  if (code === 'EACCES' || code === 'EPERM') return "LeafWorks isn't allowed to write there"
  if (code === 'EEXIST' || code === 'ENOTDIR') return 'a file is in the way'
  if (code === 'ENAMETOOLONG') return 'the path is too long'
  return 'something went wrong while writing'
}

/** Makes a folder for the package: the first of `name`, `name (2)`... that does not exist. Making it is what claims it. */
async function claimFolder(parent: string, name: string): Promise<string> {
  try {
    await fsp.mkdir(parent, { recursive: true })
  } catch (e) {
    throw new PackageError(`LeafWorks couldn't make the folder ${parent}: ${whyNotWritten(e)}. Pick another folder and try again.`)
  }
  for (let n = 1; n <= MAX_FOLDERS; n++) {
    const dir = path.join(parent, numberedFolder(name, n))
    try {
      await fsp.mkdir(dir)
      return dir
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw new PackageError(`LeafWorks couldn't make the folder ${dir}: ${whyNotWritten(e)}. Pick another folder and try again.`)
    }
  }
  throw new PackageError(`The folder ${parent} already holds ${MAX_FOLDERS} folders named ${name}. Pick another folder.`)
}

async function readPackageFile(file: string): Promise<Unpacked> {
  let bytes: Buffer
  try {
    bytes = await fsp.readFile(file)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT') throw new PackageError(`There is no package at ${file}. Check the path.`)
    throw new PackageError(`LeafWorks could not read ${baseName(file)} (${code ?? 'unknown error'}). Check the file's permissions.`)
  }
  return unpackPackage(new Uint8Array(bytes))
}

/** What a package holds and where it would go inside `parent`, without unpacking it. */
export async function inspectPackage(file: string, parent: string): Promise<PackageInfo> {
  const u = await readPackageFile(file)
  const { title, folder } = folderNameFor(u)
  const side = u.files.get(path.basename(sidecarPathFor(u.manifest.document)))
  let threads = 0
  let suggestions = 0
  if (side) {
    try {
      const raw: unknown = JSON.parse(strFromU8(side).replace(/^\uFEFF/, ''))
      if (isObj(raw)) {
        threads = Array.isArray(raw['threads']) ? raw['threads'].length : 0
        suggestions = Array.isArray(raw['suggestions']) ? raw['suggestions'].length : 0
      }
    } catch {
      // A damaged sidecar is unpacked as it is; Press reads it as empty.
    }
  }
  let bytes = 0
  for (const d of u.files.values()) bytes += d.length
  return { manifest: u.manifest, title, files: u.files.size, bytes, threads, suggestions, folder: await planFolder(parent, folder) }
}

/**
 * Unpacks a package into a new folder inside `parent`, named after the document's title. A folder that exists is never
 * used: the new one is `Guide (2)`, `Guide (3)` and so on. Files are written only into that new folder, never over
 * anything; a failure removes the folder it made. The sidecar goes in through `sidecars` like every other sidecar
 * write, with what Press does not read in it kept; a sidecar that is not a JSON object is unpacked as it is, since
 * Press reads it as empty and would refuse to change it.
 */
export async function importPackage(file: string, parent: string, sidecars: SidecarStore): Promise<Imported> {
  const u = await readPackageFile(file)
  const { folder: name } = folderNameFor(u)
  const folder = await claimFolder(path.resolve(parent), name)
  const sidecarName = path.basename(sidecarPathFor(u.manifest.document))
  try {
    let sidecar: Obj | null = null
    for (const [entry, data] of u.files) {
      const target = path.join(folder, ...entry.split('/'))
      if (!isInside(folder, target)) throw new PackageError(`The package can't be unpacked: ${entry} would be written outside its folder.`)
      if (entry === sidecarName) {
        sidecar = sidecarObject(data)
        if (sidecar) continue
      }
      await fsp.mkdir(path.dirname(target), { recursive: true })
      await fsp.writeFile(target, data, { flag: 'wx' })
    }
    if (sidecar) await sidecars.update(path.join(folder, u.manifest.document), (s) => s, sidecar)
  } catch (e) {
    await fsp.rm(folder, { recursive: true, force: true }).catch(() => {})
    if (e instanceof PackageError) throw e
    throw new PackageError(`The package couldn't be unpacked into ${folder}: ${whyNotWritten(e)}. Nothing was left behind. Pick another folder, or free some space, and try again.`)
  }
  return { folder, document: path.join(folder, u.manifest.document), files: u.files.size }
}
