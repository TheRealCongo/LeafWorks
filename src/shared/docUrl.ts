/**
 * `press-doc://` URLs: how the renderer shows a figure that sits beside an open document. Main serves them
 * (src/main/docProtocol.ts) only for documents it is watching, so a page can't read arbitrary files.
 *
 *   press-doc://doc/<encoded document path>/<encoded relative path segments>
 */

export const DOC_SCHEME = 'press-doc'

/** The URL for `rel` (as written in the .md, `/` or `\` separators) beside the document at `docPath`. */
export function docUrl(docPath: string, rel: string): string {
  const parts = rel.replace(/\\/g, '/').split('/').filter((p) => p.length > 0)
  return `${DOC_SCHEME}://doc/${encodeURIComponent(docPath)}/${parts.map(encodeURIComponent).join('/')}`
}

/** The document path and relative path in a press-doc URL, or null when it isn't one. */
export function parseDocUrl(url: string): { docPath: string; rel: string } | null {
  const prefix = `${DOC_SCHEME}://doc/`
  if (!url.startsWith(prefix)) return null
  const rest = url.slice(prefix.length).split(/[?#]/)[0]
  const slash = rest.indexOf('/')
  if (slash <= 0) return null
  try {
    const docPath = decodeURIComponent(rest.slice(0, slash))
    const rel = rest
      .slice(slash + 1)
      .split('/')
      .filter((p) => p.length > 0)
      .map(decodeURIComponent)
      .join('/')
    return rel ? { docPath, rel } : null
  } catch {
    return null
  }
}
