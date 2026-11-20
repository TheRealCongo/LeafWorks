// What a .leafworks package (or an old .press one) is, apart from the zip and the disk (docs/spec/files.md, Packages): the manifest, which names
// inside a package are safe to unpack, and which files a document refers to and how to point it at the packaged copy.
// main/packages.ts does the zipping and the files. Nothing here touches the disk.
import { getMeta, type Block, type PressDoc } from './tg/model'
import { splitLines } from './tg/parse'
import { pyStrip } from './tg/pytext'

/** What making a package found: the facts Export › Package and the command line report. */
export interface PackageSummary {
  /** The document's name inside the package. */
  document: string
  /** Entries in the package, the manifest included. */
  files: number
  /** Figure files packed, and how many of them came from outside the document's folder. */
  figures: number
  outside: number
  /** References whose file does not exist. They stay as written in the packaged document. */
  missing: string[]
  /** What "Leave out review threads" took out. */
  leftOut: { threads: number; suggestions: number }
  warnings: string[]
}

/** What a package holds and where it would be unpacked, read without unpacking it. */
export interface PackageInfo {
  manifest: PackageManifest
  /** The document's title (its front matter), or its file name. */
  title: string
  /** Files that would be unpacked, and their size together. */
  files: number
  bytes: number
  /** The review notes the package carries. */
  threads: number
  suggestions: number
  /** The folder the package would be unpacked into, now. */
  folder: string
}

export interface Imported {
  /** The new folder. */
  folder: string
  /** The unpacked document. */
  document: string
  files: number
}

export const PACKAGE_MANIFEST = 'press-package.json'

/** An entry bigger than this is refused when a package is made and when it is opened. */
export const MAX_ENTRY_BYTES = 200 * 1024 * 1024

export interface PackageManifest {
  format: 'press-package'
  version: 1
  /** The document's file name inside the package, such as `Guide.md`. */
  document: string
  createdAt: string
  createdBy: string
  /** The version of Press that made it. */
  app: string
}

/** The manifest as written into the package: compact JSON, keys in the spec's order. */
export function manifestText(m: PackageManifest): string {
  return JSON.stringify({ format: m.format, version: m.version, document: m.document, createdAt: m.createdAt, createdBy: m.createdBy, app: m.app })
}

const NOT_A_PACKAGE = 'This file is not a LeafWorks package.'

/** Reads the manifest. The error is a sentence for the person who opened the package. */
export function parseManifest(text: string): { ok: true; manifest: PackageManifest } | { ok: false; error: string } {
  let raw: unknown
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return { ok: false, error: NOT_A_PACKAGE }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, error: NOT_A_PACKAGE }
  const o = raw as Record<string, unknown>
  if (o['format'] !== 'press-package') return { ok: false, error: NOT_A_PACKAGE }
  if (typeof o['version'] !== 'number' || o['version'] > 1) {
    return { ok: false, error: 'This package was made by a newer version of LeafWorks. Update LeafWorks, then open it again.' }
  }
  const docName = o['document']
  if (typeof docName !== 'string' || !/\.md$/i.test(docName) || docName.includes('/') || badEntryName(docName) !== null) {
    return { ok: false, error: "This package doesn't say which document it holds, so LeafWorks can't open it." }
  }
  const str = (v: unknown): string => (typeof v === 'string' ? v : '')
  return {
    ok: true,
    manifest: { format: 'press-package', version: 1, document: docName, createdAt: str(o['createdAt']), createdBy: str(o['createdBy']), app: str(o['app']) }
  }
}

// ---------------------------------------------------------------- names inside a package

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i
const FORBIDDEN = /[<>:"|?*\u0000-\u001f]/

/**
 * Why a name inside a package can't be unpacked, or null when it can. Refused: absolute paths, `..`, backslashes,
 * drive letters, and names Windows would read as something else (a colon starts an alternate data stream; CON, NUL
 * and the like are devices; a trailing dot or space is dropped, so two names could become one).
 */
export function badEntryName(name: string): string | null {
  if (!name) return 'it has no name'
  if (name.includes('\\')) return 'its name has a backslash'
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return 'its name is an absolute path'
  for (const part of name.replace(/\/$/, '').split('/')) {
    if (part === '') return 'its name has an empty part'
    if (part === '..') return 'its name leads out of the folder'
    if (part === '.') return 'its name is not a plain relative path'
    if (FORBIDDEN.test(part)) return 'its name has a character Windows does not allow'
    if (/[. ]$/.test(part)) return 'its name ends with a dot or a space'
    if (RESERVED.test(part)) return 'its name is a reserved Windows device name'
  }
  return null
}

/** A package entry name that no file of the package may take: the manifest, in any letter case. */
export const isManifestName = (name: string): boolean => name.toLowerCase() === PACKAGE_MANIFEST

// ---------------------------------------------------------------- the files a document refers to

/** True for a reference that names a file (not a web address, a data URI or another scheme). A drive letter is not a scheme. */
export function isFileReference(ref: string): boolean {
  return ref.trim() !== '' && !/^[A-Za-z][A-Za-z0-9+.-]+:/.test(ref)
}

type Figure = Extract<Block, { type: 'figure' }>

/**
 * Every file the document refers to, as written, once each, in the order they first appear: its figures, then the
 * `cover_logo` of the front matter.
 */
export function fileReferences(doc: PressDoc): string[] {
  const out: string[] = []
  const add = (ref: string): void => {
    if (isFileReference(ref) && !out.includes(ref)) out.push(ref)
  }
  for (const b of doc.blocks) if (b.type === 'figure') add(b.path)
  const logo = getMeta(doc, 'cover_logo')
  if (logo) add(logo)
  return out
}

/** The document's text put back together from its parts, exactly as it was read. */
function assemble(doc: PressDoc, blockText: (b: Block) => string, meta: string | null): string {
  let out = doc.bom ? '\uFEFF' : ''
  out += meta ?? ''
  out += doc.lead ?? ''
  for (const b of doc.blocks) out += blockText(b) + (b.gapSrc ?? '')
  return out + (doc.tail ?? '')
}

/** The text of a document read by parseTg, as it was read. Fails with null when the parts do not add up (they always do). */
export function sourceText(doc: PressDoc): string | null {
  if (doc.blocks.some((b) => b.src === undefined)) return null
  return assemble(doc, (b) => b.src as string, doc.metaSrc)
}

/** `figure.src` with its path replaced. The path is the last `(path)` of the line: only `{width=N}` follows it. */
function figureSrc(b: Figure, to: string): string {
  const src = b.src as string
  const at = src.lastIndexOf(`(${b.path})`)
  return at < 0 ? src : src.slice(0, at + 1) + to + src.slice(at + 1 + b.path.length)
}

/** The front matter with the value of `cover_logo` replaced, every other character kept. */
function metaSrcWith(src: string, map: ReadonlyMap<string, string>): string {
  const lines = splitLines(src)
  let out = ''
  lines.forEach((line, n) => {
    const brk = src.slice(line.end, line.next)
    let text = line.text
    const entry = n > 0 && n < lines.length - 1 && line.s !== '' && !line.s.startsWith('#')
    const colon = text.indexOf(':')
    if (entry && colon >= 0 && pyStrip(text.slice(0, colon)) === 'cover_logo') {
      const rest = text.slice(colon + 1)
      const value = pyStrip(rest)
      const to = map.get(value)
      if (to !== undefined) {
        const at = rest.indexOf(value)
        text = text.slice(0, colon + 1) + rest.slice(0, at) + to + rest.slice(at + value.length)
      }
    }
    out += text + brk
  })
  return out
}

/**
 * The document's text with the references in `map` (as written -> new path) replaced, and nothing else changed.
 * Null when the document can't be put back together exactly, in which case no reference is touched.
 */
export function rewriteReferences(doc: PressDoc, map: ReadonlyMap<string, string>): string | null {
  if (sourceText(doc) === null) return null
  const block = (b: Block): string => {
    const to = b.type === 'figure' ? map.get(b.path) : undefined
    return to === undefined ? (b.src as string) : figureSrc(b as Figure, to)
  }
  return assemble(doc, block, doc.metaSrc === null ? null : metaSrcWith(doc.metaSrc, map))
}

// ---------------------------------------------------------------- folder names

/** `Guide` is `Guide (2)` for n = 2, `Guide (3)` for n = 3. Folder names have no extension to keep apart. */
export const numberedFolder = (name: string, n: number): string => (n <= 1 ? name : `${name} (${n})`)

/** A figure that lives outside the document's folder is stored as `assets/<sha256>.<ext>`. */
export function assetName(sha256: string, fileName: string): string {
  const ext = /\.([A-Za-z0-9]{1,8})$/.exec(fileName)?.[1]
  return `assets/${sha256}${ext ? '.' + ext.toLowerCase() : ''}`
}
