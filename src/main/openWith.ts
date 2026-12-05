// LeafWorks in Windows' "Open with" list for .docx, .pdf and .md, written by the program itself each time its window
// starts, so an install that never ran LeafWorks-Setup (BaseWorks unpacks the zip) gets it too. The keys are the same
// per-user ones build/installer.nsh writes, so a Setup install and a BaseWorks install never list LeafWorks twice, and
// they point at the running LeafWorks.exe, so a moved or updated install corrects itself. Only Open with: never an
// extension's default value or its UserChoice, so the program the user picked for these files stays theirs.
//
// One hidden reg.exe imports a generated .reg file, after the window is up. A failure goes to open-with.log in the
// settings folder and is never shown. Development and test runs, command-line starts and a build's own output folder
// never write (shouldWriteOpenWith). Removing LeafWorks through BaseWorks leaves the entries behind (accepted).
import { spawn } from 'child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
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

/** Imports a .reg file's text with one hidden reg.exe. Resolves with null, or what went wrong. */
export function importReg(text: string): Promise<string | null> {
  const dir = mkdtempSync(join(tmpdir(), 'leafworks-openwith-'))
  const file = join(dir, 'open-with.reg')
  // reg.exe reads a "Version 5.00" file as UTF-16 with its byte order mark, so any path's letters survive.
  writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]))
  return new Promise((resolve) => {
    let err = ''
    let settled = false
    const done = (e: string | null): void => {
      if (settled) return
      settled = true
      rmSync(dir, { recursive: true, force: true })
      resolve(e)
    }
    const p = spawn('reg.exe', ['import', file], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    p.stderr?.on('data', (d: Buffer) => (err += d.toString()))
    p.on('error', (e) => done(e.message))
    p.on('close', (code) => done(code === 0 ? null : `reg import exited with ${code}: ${err.trim()}`))
  })
}

/** From the window's start only: writes the entries for the running program; a failure goes to `log`. */
export function writeOpenWith(s: OpenWithStart, log: string): void {
  if (!shouldWriteOpenWith(s)) return
  void importReg(openWithReg(s.exe)).then((e) => {
    try {
      if (e) writeFileSync(log, `${new Date().toISOString()} Open with entries not written: ${e}\r\n`)
      else rmSync(log, { force: true })
    } catch {
      // Nowhere left to say it; the next start tries again.
    }
  })
}
