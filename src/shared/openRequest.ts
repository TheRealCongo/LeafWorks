// What Press is asked to open: a file given on the command line, "Open with", or a leafworks:// link. Pure, so main, the
// renderer and the tests all read a request the same way.

/** One thing to open: a file, and when it came from a link, the label to scroll to (a paragraph such as 1-5). */
export interface OpenRequest {
  path: string
  at?: string
}

/**
 * Where a file goes by its extension: `write` (.md), `word` (.docx, a Word document on the Write page), `pdf` (.pdf) or
 * `package` (.leafworks, or .press from before the rename). Null: LeafWorks doesn't open it.
 */
export type OpenRoute = 'write' | 'word' | 'pdf' | 'package'

export function routeFor(path: string): OpenRoute | null {
  const m = /\.([a-z0-9]+)$/i.exec(path.trim())
  const ext = m ? m[1].toLowerCase() : ''
  if (ext === 'md') return 'write'
  if (ext === 'docx') return 'word'
  if (ext === 'pdf') return 'pdf'
  if (ext === 'leafworks' || ext === 'press') return 'package'
  return null
}

export const PRESS_SCHEME = 'leafworks'

const LABEL_MAX = 64

/** A Windows path on a drive (C:\... or C:/...). Network paths (\\server\share) are not accepted from a link. */
const isDrivePath = (p: string): boolean => /^[a-z]:[\\/]/i.test(p)

/**
 * Reads `leafworks://open?path=<url-encoded path>&at=<label>`. Returns null for anything else: another scheme or action,
 * a missing path, a path that is not on a drive, or a file type Press doesn't open. A link only ever opens a file;
 * it never writes one.
 */
export function parsePressLink(link: string): OpenRequest | null {
  let url: URL
  try {
    url = new URL(link.trim())
  } catch {
    return null
  }
  if (url.protocol.toLowerCase() !== `${PRESS_SCHEME}:`) return null
  if (url.hostname.toLowerCase() !== 'open') return null
  const path = (url.searchParams.get('path') ?? '').trim()
  if (!path || !isDrivePath(path) || routeFor(path) === null) return null
  const at = (url.searchParams.get('at') ?? '').trim().slice(0, LABEL_MAX)
  return at ? { path, at } : { path }
}

/** Builds a leafworks:// link for a file (and a label); the other apps and the tests use it to write one. */
export function pressLink(path: string, at?: string): string {
  const q = `path=${encodeURIComponent(path)}`
  return `${PRESS_SCHEME}://open?${at ? `${q}&at=${encodeURIComponent(at)}` : q}`
}
