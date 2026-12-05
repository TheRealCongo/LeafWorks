// LeafWorks' own Open with entries (src/main/openWith.ts): the same keys build/installer.nsh writes, pointing at the
// running program; written only by the installed program's window start, on the first open and when the program has
// moved; and a real import into a scratch key of the current user (never Software\Classes), read back and deleted.
import { spawnSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import { CLASSES, importReg, LOG, openWithReg, OPEN_WITH_TYPES, RECORD, regExe, shouldWriteOpenWith, writeOpenWith } from '../../../src/main/openWith'

const EXE = 'C:\\Users\\Sam\\Works AppData\\LeafWorks\\LeafWorks.exe'
const NSIS = readFileSync(join(__dirname, '../../../build/installer.nsh'), 'utf8')

describe('openWithReg', () => {
  const reg = openWithReg(EXE)

  it('writes the installer\'s keys under the current user\'s classes, pointing at the program', () => {
    expect(reg.startsWith('Windows Registry Editor Version 5.00\r\n')).toBe(true)
    expect(reg).toContain(`[${CLASSES}\\Applications\\LeafWorks.exe]\r\n"FriendlyAppName"="LeafWorks"`)
    expect(reg).toContain(`[${CLASSES}\\Applications\\LeafWorks.exe\\shell\\open\\command]\r\n@="\\"C:\\\\Users\\\\Sam\\\\Works AppData\\\\LeafWorks\\\\LeafWorks.exe\\" \\"%1\\""`)
    for (const t of OPEN_WITH_TYPES) {
      expect(reg).toContain(`[${CLASSES}\\LeafWorks.${t.ext}]\r\n@="${t.name}"`)
      expect(reg).toContain(`[${CLASSES}\\LeafWorks.${t.ext}\\DefaultIcon]\r\n@="C:\\\\Users\\\\Sam\\\\Works AppData\\\\LeafWorks\\\\LeafWorks.exe,0"`)
      expect(reg).toContain(`[${CLASSES}\\.${t.ext}\\OpenWithProgids]\r\n"LeafWorks.${t.ext}"=hex(0):`)
      expect(reg).toContain(`".${t.ext}"=""`)
      // The same ProgID and type name as the installer, so a Setup install isn't listed twice.
      expect(NSIS).toContain(`!insertmacro LeafWorksOpenWith "${t.ext}" "${t.name}"`)
    }
    expect(NSIS).toContain('!define LEAFWORKS_APP "Software\\Classes\\Applications\\LeafWorks.exe"')
    expect(NSIS).toContain('"${LEAFWORKS_CLASSES}\\LeafWorks.${EXT}"')
    expect(NSIS).toContain('"${LEAFWORKS_CLASSES}\\.${EXT}\\OpenWithProgids" "LeafWorks.${EXT}"')
  })

  it('never makes LeafWorks the default program: no extension default value and no UserChoice', () => {
    for (const t of OPEN_WITH_TYPES) {
      expect(reg).not.toMatch(new RegExp(`\\[${CLASSES.replace(/\\/g, '\\\\')}\\\\\\.${t.ext}\\]`))
    }
    expect(reg).not.toMatch(/UserChoice|FileExts/)
    expect(reg.split('\r\n').filter((l) => l.startsWith('[')).every((l) => !/\\\.(docx|pdf|md)\]$/.test(l))).toBe(true)
  })
})

describe('shouldWriteOpenWith', () => {
  const ok = { platform: 'win32', packaged: true, env: {}, exe: EXE }

  it('writes for the installed program on Windows', () => {
    expect(shouldWriteOpenWith(ok)).toBe(true)
    expect(shouldWriteOpenWith({ ...ok, exe: 'C:\\Users\\Sam\\AppData\\Local\\Programs\\LeafWorks\\LeafWorks.exe' })).toBe(true)
  })

  it('never writes for a development run, a test run, another system or a build being checked', () => {
    expect(shouldWriteOpenWith({ ...ok, packaged: false })).toBe(false)
    expect(shouldWriteOpenWith({ ...ok, env: { PRESS_TEST: '1' } })).toBe(false)
    expect(shouldWriteOpenWith({ ...ok, platform: 'linux' })).toBe(false)
    expect(shouldWriteOpenWith({ ...ok, exe: 'C:\\Users\\Sam\\test-runs\\dist-rc\\win-unpacked\\LeafWorks.exe' })).toBe(false)
    expect(shouldWriteOpenWith({ ...ok, exe: 'D:\\build\\dist\\Win-Unpacked\\LeafWorks.exe' })).toBe(false)
  })
})

describe('writeOpenWith', () => {
  const start = { platform: 'win32', packaged: true, env: {}, exe: EXE }

  it('writes on the first open, does nothing for the same program, and writes again when it has moved', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'leafworks-openwith-test-'))
    const runs: string[] = []
    const run = async (text: string): Promise<string | null> => (runs.push(text), null)
    expect(await writeOpenWith(start, dir, run)).toBe('written')
    expect(runs).toHaveLength(1)
    expect(runs[0]).toContain('Works AppData\\\\LeafWorks\\\\LeafWorks.exe')
    expect(readFileSync(join(dir, RECORD), 'utf8')).toBe(EXE)
    // The same program (in any letter case): nothing runs.
    expect(await writeOpenWith(start, dir, run)).toBe('same')
    expect(await writeOpenWith({ ...start, exe: EXE.toUpperCase() }, dir, run)).toBe('same')
    expect(runs).toHaveLength(1)
    // The folder moved: written again, pointing at the new place.
    const moved = 'D:\\Apps\\LeafWorks\\LeafWorks.exe'
    expect(await writeOpenWith({ ...start, exe: moved }, dir, run)).toBe('written')
    expect(runs).toHaveLength(2)
    expect(runs[1]).toContain('D:\\\\Apps\\\\LeafWorks\\\\LeafWorks.exe')
    expect(readFileSync(join(dir, RECORD), 'utf8')).toBe(moved)
    rmSync(dir, { recursive: true, force: true })
  })

  it('keeps no record after a failed write, so the next open tries again, and says why in the log', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'leafworks-openwith-test-'))
    expect(await writeOpenWith(start, dir, async () => 'reg import exited with 1: refused')).toBe('failed')
    expect(existsSync(join(dir, RECORD))).toBe(false)
    expect(readFileSync(join(dir, LOG), 'utf8')).toContain('refused')
    expect(await writeOpenWith(start, dir, async () => null)).toBe('written')
    expect(existsSync(join(dir, LOG))).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })

  it('never runs anything for a test, development or build-folder start', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'leafworks-openwith-test-'))
    let ran = 0
    const run = async (): Promise<string | null> => (ran++, null)
    expect(await writeOpenWith({ ...start, env: { PRESS_TEST: '1' } }, dir, run)).toBe('off')
    expect(await writeOpenWith({ ...start, packaged: false }, dir, run)).toBe('off')
    expect(await writeOpenWith({ ...start, exe: 'C:\\b\\dist\\win-unpacked\\LeafWorks.exe' }, dir, run)).toBe('off')
    expect(ran).toBe(0)
    expect(existsSync(join(dir, RECORD))).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })
})

describe.runIf(process.platform === 'win32')('importReg', () => {
  const KEY = 'HKCU\\Software\\LeafWorks-test'
  const reg = (...args: string[]) => spawnSync('reg.exe', args, { windowsHide: true, encoding: 'utf8' })
  afterAll(() => {
    reg('delete', KEY, '/f')
  })

  it('imports the entries with one hidden reg.exe into a scratch key, and they read back as written', async () => {
    reg('delete', KEY, '/f')
    const exe = 'C:\\Users\\Sam\\Wörks AppData\\LeafWorks\\LeafWorks.exe'
    expect(await importReg(openWithReg(exe, 'HKEY_CURRENT_USER\\Software\\LeafWorks-test'))).toBeNull()
    const q = reg('query', KEY, '/s')
    expect(q.status).toBe(0)
    const out = q.stdout
    const full = 'HKEY_CURRENT_USER\\Software\\LeafWorks-test'
    expect(out).toContain(`${full}\\LeafWorks.docx\\shell\\open\\command`)
    expect(out).toMatch(/FriendlyAppName\s+REG_SZ\s+LeafWorks/)
    for (const t of OPEN_WITH_TYPES) {
      expect(out).toContain(`${full}\\.${t.ext}\\OpenWithProgids`)
      expect(out).toMatch(new RegExp(`LeafWorks\\.${t.ext}\\s+REG_NONE`))
      expect(out).toMatch(new RegExp(`\\.${t.ext}\\s+REG_SZ\\s*\\r?\\n`))
    }
    // The path's letters survive (reg export writes UTF-16; the console output above can't show them).
    const dump = join(tmpdir(), `leafworks-test-${process.pid}.reg`)
    expect(reg('export', KEY, dump, '/y').status).toBe(0)
    const back = readFileSync(dump).toString('utf16le')
    rmSync(dump, { force: true })
    expect(back).toContain('@="\\"C:\\\\Users\\\\Sam\\\\Wörks AppData\\\\LeafWorks\\\\LeafWorks.exe\\" \\"%1\\""')
    expect(reg('delete', KEY, '/f').status).toBe(0)
    expect(reg('query', KEY).status).not.toBe(0)
  })

  it('says what went wrong when reg.exe refuses the file', async () => {
    expect(await importReg('not a registry file')).toMatch(/reg import exited with 1/)
  })
})

describe('reg.exe by its full path, and a start that fails (B46)', () => {
  const temps = (): string[] => readdirSync(tmpdir()).filter((n) => n.startsWith('leafworks-openwith-') && !n.startsWith('leafworks-openwith-test-'))

  it('starts System32\'s reg.exe, never one found in the working folder', () => {
    expect(regExe({ SystemRoot: 'C:\\WINDOWS' })).toBe('C:\\WINDOWS\\System32\\reg.exe')
    expect(regExe({})).toBe('C:\\Windows\\System32\\reg.exe')
  })

  it.runIf(process.platform === 'win32')('a program that can\'t start is an error to log, with no throw and no temp folder left', async () => {
    const before = temps()
    const decoy = join(mkdtempSync(join(tmpdir(), 'leafworks-openwith-test-')), 'reg.exe')
    writeFileSync(decoy, 'not a program')
    await expect(importReg('Windows Registry Editor Version 5.00\r\n', decoy)).resolves.toEqual(expect.any(String))
    await expect(importReg('Windows Registry Editor Version 5.00\r\n', join(tmpdir(), 'no-such-folder', 'reg.exe'))).resolves.toEqual(expect.any(String))
    expect(temps()).toEqual(before)
    rmSync(join(decoy, '..'), { recursive: true, force: true })
  })

  it('writeOpenWith never rejects: a run that throws or a record it can\'t read is written to the log', async () => {
    const start = { platform: 'win32', packaged: true, env: {}, exe: EXE }
    const dir = mkdtempSync(join(tmpdir(), 'leafworks-openwith-test-'))
    await expect(writeOpenWith(start, dir, () => Promise.reject(new Error('spawn UNKNOWN')))).resolves.toBe('failed')
    expect(readFileSync(join(dir, LOG), 'utf8')).toContain('spawn UNKNOWN')
    // The record is a folder: reading it fails.
    mkdirSync(join(dir, RECORD))
    await expect(writeOpenWith(start, dir, async () => null)).resolves.toBe('failed')
    rmSync(dir, { recursive: true, force: true })
  })
})
