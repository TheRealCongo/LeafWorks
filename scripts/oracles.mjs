// `npm run test:oracles`: runs the Python oracles (build_guide.py's parse() and inline() through tools/dump_*.py).
//
// The interpreter is picked so the PC's own Python is never changed:
//   1. PRESS_PYTHON, when set (a path or a command name)
//   2. uv, when it is on PATH: an isolated environment built from tools/requirements.txt
//   3. python3 (CI installs tools/requirements.txt first), then python
// Windows' Store aliases (python.exe and python3.exe in WindowsApps) are skipped: they print "Python was not
// found" and can open the Store.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** True when `cmd` is an executable on PATH, ignoring Windows' Store aliases. */
export function onPath(cmd, env = process.env, platform = process.platform) {
  const dirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean)
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const dir of dirs) {
    if (platform === 'win32' && /[\\/]WindowsApps[\\/]?$/i.test(dir)) continue
    for (const ext of exts) if (existsSync(path.join(dir, cmd + ext))) return true
  }
  return false
}

/** The command (argv prefix) that runs Python with the oracle packages. */
export function pythonCommand(env = process.env, has = (c) => onPath(c, env)) {
  if (env.PRESS_PYTHON) return [env.PRESS_PYTHON]
  if (has('uv')) {
    return ['uv', 'run', '--no-project', '--quiet', '--with-requirements', path.join(root, 'tools', 'requirements.txt'), 'python']
  }
  if (has('python3')) return ['python3']
  return ['python']
}

/** Every oracle run, as arguments after `python -I`. */
export const ORACLES = [
  ['tools/dump_blocks.py', 'tests/fixtures/studio-guide/ClipWorks User Guide.md', '--check', 'tests/fixtures/tg/parity.json'],
  ['tools/dump_blocks.py', '--check-dir', 'tests/fixtures/tg'],
  ['tools/dump_inline.py', 'tests/fixtures/tg/inline-cases.txt', '--check', 'tests/fixtures/tg/inline-cases.json']
]

/** check_guide.py, the original PDF oracle, on one PDF. */
export const CHECK_GUIDE = 'tests/fixtures/studio-guide/tools/check_guide.py'


function main() {
  const [cmd, ...pre] = pythonCommand()
  // `node scripts/oracles.mjs check <file.pdf>`: run check_guide.py on an exported PDF and exit with its status.
  const checker = process.argv[2] === 'check' ? CHECK_GUIDE : null
  if (checker) {
    const r = spawnSync(cmd, [...pre, '-I', checker, path.resolve(process.argv[3] ?? '')], { cwd: root, stdio: 'inherit', windowsHide: true })
    if (r.error) {
      console.error(`Couldn't run ${cmd}: ${r.error.message}. Install uv or Python 3, or set PRESS_PYTHON.`)
      process.exit(2)
    }
    process.exit(r.status ?? 1)
  }
  // `node scripts/oracles.mjs render <file.pdf> <pages> <prefix>`: PNGs of some pages (1-based, comma-separated),
  // drawn by pdfplumber's renderer, as <prefix>-p<n>.png. For people to compare by eye; nothing is asserted.
  if (process.argv[2] === 'render') {
    const [file, pages, prefix] = process.argv.slice(3).map((a) => a ?? '')
    const r = spawnSync(cmd, [...pre, '-I', 'tools/render_pages.py', path.resolve(file), pages, path.resolve(prefix)], { cwd: root, stdio: 'inherit', windowsHide: true })
    process.exit(r.error ? 2 : (r.status ?? 1))
  }
  for (const args of ORACLES) {
    const r = spawnSync(cmd, [...pre, '-I', ...args], { cwd: root, stdio: 'inherit', windowsHide: true })
    if (r.error) {
      console.error(`Couldn't run ${cmd}: ${r.error.message}. Install uv or Python 3, or set PRESS_PYTHON.`)
      process.exit(2)
    }
    if (r.status !== 0) process.exit(r.status ?? 1)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
