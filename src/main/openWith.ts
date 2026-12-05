// LeafWorks in Windows' "Open with" list for .docx, .pdf and .md, written by the program itself the first time its
// window opens, so an install that never ran LeafWorks-Setup (BaseWorks unpacks the zip) gets it too. The keys are the
// same per-user ones build/installer.nsh writes, so a Setup install and a BaseWorks install never list LeafWorks twice,
// and they point at the running LeafWorks.exe. The path they point at is recorded in the settings folder
// (open-with.txt); a later start with the same path does nothing, and a moved program writes them again. They stay
// when LeafWorks closes. Only Open with: never an extension's default value or its UserChoice, so the program the user
// picked for these files stays theirs.
//
// One hidden reg.exe imports a generated .reg file, after the window is up. A failure goes to open-with.log in the
// settings folder and is never shown. Development and test runs, command-line starts and a build's own output folder
// never write (shouldWriteOpenWith). Removing LeafWorks through BaseWorks leaves the entries behind (accepted).
import { spawn } from 'child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, win32 } from 'path'

/** Where the entries go: the current user's file classes. Tests pass a scratch key instead. */
export const CLASSES = 'HKEY_CURRENT_USER\\Software\\Classes'

/** The file types, as build/installer.nsh lists them. */
export const OPEN_WITH_TYPES = [
  { ext: 'docx', name: 'Word document' },
  { ext: 'pdf', name: 'PDF document' },
  { ext: 'md', name: 'Markdown document' }
] as const

/** A .reg string value: quoted, with backslashes and quotes escaped. */
const regString = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

/** The .reg file that writes the entries for `exe` under `root`. */
export function openWithReg(exe: string, root = CLASSES): string {
  const open = regString(`"${exe}" "%1"`)
  const icon = regString(`${exe},0`)
  const app = `${root}\\Applications\\LeafWorks.exe`
  const lines = [
    'Windows Registry Editor Version 5.00',
    '',
    `[${app}]`,
    `"FriendlyAppName"=${regString('LeafWorks')}`,
    '',
    `[${app}\\DefaultIcon]`,
    `@=${icon}`,
    '',
    `[${app}\\shell\\open\\command]`,
    `@=${open}`,
    '',
    `[${app}\\SupportedTypes]`,
    ...OPEN_WITH_TYPES.map((t) => `".${t.ext}"=""`),
    ''
  ]
  for (const t of OPEN_WITH_TYPES) {
    const prog = `${root}\\LeafWorks.${t.ext}`
    lines.push(`[${prog}]`, `@=${regString(t.name)}`, '', `[${prog}\\DefaultIcon]`, `@=${icon}`, '', `[${prog}\\shell\\open\\command]`, `@=${open}`, '')
    // An empty REG_NONE value, as the installer's WriteRegNone writes it.
    lines.push(`[${root}\\.${t.ext}\\OpenWithProgids]`, `"LeafWorks.${t.ext}"=hex(0):`, '')
  }
  return lines.join('\r\n')
}

export interface OpenWithStart {
  platform: string
  packaged: boolean
  env: NodeJS.ProcessEnv
  /** The running program (process.execPath). */
  exe: string
}

/**
 * Whether this start may write the entries: the packaged program on Windows, outside test runs (PRESS_TEST=1), and
 * not from electron-builder's own output folder (win-unpacked), which is a build being checked, never an install.
 * Command-line starts never get here: only the window's start calls writeOpenWith.
 */
export function shouldWriteOpenWith(s: OpenWithStart): boolean {
  return s.platform === 'win32' && s.packaged && s.env['PRESS_TEST'] !== '1' && win32.basename(win32.dirname(s.exe)).toLowerCase() !== 'win-unpacked'
}

/**
 * Windows' own reg.exe, by its full path. Started by its bare name, Windows looks in the working folder first (the
 * folder of a document opened from Explorer, or an AI app's project folder), where any file named reg.exe would run.
 */
export const regExe = (env: NodeJS.ProcessEnv = process.env): string => win32.join(env['SystemRoot'] || 'C:\\Windows', 'System32', 'reg.exe')

/**
 * Imports a .reg file's text with one hidden reg.exe. Resolves with null, or what went wrong; it never throws, so a
 * reg.exe that can't start (blocked, damaged) or a temp folder it can't write is an error for the log, not a crash.
 * Its temp folder is removed either way. `program` is for tests.
 */
export function importReg(text: string, program = regExe()): Promise<string | null> {
  let dir: string | null = null
  const clean = (): void => {
    try {
      if (dir) rmSync(dir, { recursive: true, force: true })
    } catch {
      // Left for the next cleanup of the temp folder.
    }
  }
  return new Promise((resolve) => {
    let err = ''
    let settled = false
    const done = (e: string | null): void => {
      if (settled) return
      settled = true
      clean()
      resolve(e)
    }
    try {
      dir = mkdtempSync(join(tmpdir(), 'leafworks-openwith-'))
      const file = join(dir, 'open-with.reg')
      // reg.exe reads a "Version 5.00" file as UTF-16 with its byte order mark, so any path's letters survive.
      writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]))
      const p = spawn(program, ['import', file], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
      p.stderr?.on('data', (d: Buffer) => (err += d.toString()))
      p.on('error', (e) => done(e.message))
      p.on('close', (code) => done(code === 0 ? null : `reg import exited with ${code}: ${err.trim()}`))
    } catch (e) {
      done(e instanceof Error ? e.message : String(e))
    }
  })
}

/** The program the entries were last written for, kept in LeafWorks' own settings folder. */
export const RECORD = 'open-with.txt'
/** Why the last write failed, beside it (removed after a good write). */
export const LOG = 'open-with.log'

/**
 * From the window's start only: writes the entries the first time LeafWorks opens, and again only when the program
 * has moved (the recorded path differs from the running one). Same path: nothing runs and the registry isn't
 * touched. The entries stay when LeafWorks closes. `dir` is the settings folder; `run` imports the .reg (tests pass
 * their own). It never rejects: whatever goes wrong goes to the log, and the next start tries again.
 */
export async function writeOpenWith(s: OpenWithStart, dir: string, run = importReg): Promise<'off' | 'same' | 'written' | 'failed'> {
  if (!shouldWriteOpenWith(s)) return 'off'
  const record = join(dir, RECORD)
  let e: string | null
  try {
    const was = existsSync(record) ? readFileSync(record, 'utf8').trim() : ''
    if (was.toLowerCase() === s.exe.toLowerCase()) return 'same'
    e = await run(openWithReg(s.exe))
  } catch (x) {
    e = x instanceof Error ? x.message : String(x)
  }
  try {
    if (e) writeFileSync(join(dir, LOG), `${new Date().toISOString()} Open with entries not written: ${e}\r\n`)
    else {
      writeFileSync(record, s.exe)
      rmSync(join(dir, LOG), { force: true })
    }
  } catch {
    // Nowhere left to say it; the next start tries again.
  }
  return e ? 'failed' : 'written'
}
