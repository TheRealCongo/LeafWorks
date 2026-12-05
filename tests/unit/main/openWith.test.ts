// LeafWorks' own Open with entries (src/main/openWith.ts): the same keys build/installer.nsh writes, pointing at the
// running program; written only by the installed program's window start; and a real import into a scratch key of the
// current user (never Software\Classes), read back and deleted.
import { spawnSync } from 'child_process'
import { readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import { CLASSES, importReg, openWithReg, OPEN_WITH_TYPES, shouldWriteOpenWith } from '../../../src/main/openWith'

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
