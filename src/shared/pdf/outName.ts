// File names for PDF tools that write a new file: "<name> (edited).pdf", with a number when that name is taken.
// The tools never change their input, so the name they pick must never be one that exists.

/** Called with a full path or file name; says whether something is already there. */
export type ExistsFn = (path: string) => boolean | Promise<boolean>

const SUFFIX = / \((?:edited|redacted)(?: \d+)?\)$/i

/** Splits a path at its last slash or backslash. Works for Windows and POSIX paths alike. */
function splitPath(path: string): { dir: string; name: string } {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return { dir: path.slice(0, cut + 1), name: path.slice(cut + 1) }
}

/** "Report.pdf" -> "Report"; a name without .pdf keeps all of it. */
function stem(name: string): string {
  return name.replace(/\.pdf$/i, '')
}

/**
 * The path for a new file made from `inputPath`: "<dir>/<name> (<label>).pdf", or "(<label> 2)", "(<label> 3)"...
 * when that is taken. A name that already ends in "(edited)" or "(edited 2)" is not stacked: "A (edited).pdf" gives
 * "A (edited 2).pdf". `taken` lists names already chosen in the same batch (it is updated), because `exists` can't
 * see files that aren't written yet. Names are compared without regard to case, as Windows does.
 */
export async function outputPath(
  inputPath: string,
  exists: ExistsFn,
  label = 'edited',
  taken: Set<string> = new Set()
): Promise<string> {
  const { dir, name } = splitPath(inputPath)
  const base = stem(name).replace(SUFFIX, '').trim() || 'Untitled'
  for (let n = 1; ; n++) {
    const candidate = `${dir}${base} (${n === 1 ? label : `${label} ${n}`}).pdf`
    const key = candidate.toLowerCase()
    if (taken.has(key) || key === inputPath.toLowerCase()) continue
    if (await exists(candidate)) continue
    taken.add(key)
    return candidate
  }
}

/**
 * One path per label, for tools that write several files at once (split). "Report.pdf" with labels "pages 1-3"
 * and "pages 4-9" gives "Report (pages 1-3).pdf" and "Report (pages 4-9).pdf". Two equal labels never share a name.
 */
export async function outputPaths(inputPath: string, labels: string[], exists: ExistsFn): Promise<string[]> {
  const taken = new Set<string>()
  const out: string[] = []
  for (const label of labels) out.push(await outputPath(inputPath, exists, label, taken))
  return out
}
