import path from 'path'

const OPENABLE = /\.(md|pdf|docx|leafworks|press)$/i

/**
 * The files named on a command line: arguments ending in .md, .pdf, .docx, .leafworks or .press that aren't switches, made absolute
 * against `cwd`. argv[0] is the program. `p` is the path flavour; tests pass path.win32 to check Windows paths on
 * any OS.
 */
export function fileArgs(argv: string[], cwd: string, p: Pick<typeof path, 'resolve'> = path): string[] {
  return argv
    .slice(1)
    .filter((a) => !a.startsWith('-') && OPENABLE.test(a))
    .map((a) => p.resolve(cwd, a))
}
