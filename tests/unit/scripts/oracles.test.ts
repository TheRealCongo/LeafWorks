// The oracle runner picks a Python without touching the PC's own one (scripts/oracles.mjs).
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { onPath, pythonCommand, ORACLES } from '../../../scripts/oracles.mjs'

const tmp = mkdtempSync(join(tmpdir(), 'press-oracles-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

describe('pythonCommand', () => {
  it('uses PRESS_PYTHON when it is set', () => {
    expect(pythonCommand({ PRESS_PYTHON: 'C:\\Py\\python.exe' }, () => true)).toEqual(['C:\\Py\\python.exe'])
  })

  it('prefers uv with the pinned requirements, never the bare python3 name', () => {
    const cmd = pythonCommand({}, (c) => c === 'uv' || c === 'python3')
    expect(cmd[0]).toBe('uv')
    expect(cmd).toContain('--with-requirements')
    expect(cmd[cmd.indexOf('--with-requirements') + 1]).toMatch(/tools[\\/]requirements\.txt$/)
    expect(cmd.at(-1)).toBe('python')
  })

  it('falls back to python3, then python', () => {
    expect(pythonCommand({}, (c) => c === 'python3')).toEqual(['python3'])
    expect(pythonCommand({}, () => false)).toEqual(['python'])
  })
})

describe('onPath', () => {
  it("skips Windows' Store aliases in WindowsApps", () => {
    const apps = join(tmp, 'Microsoft', 'WindowsApps')
    mkdirSync(apps, { recursive: true })
    writeFileSync(join(apps, 'python3.exe'), '')
    expect(onPath('python3', { PATH: apps }, 'win32')).toBe(false)
  })

  it('finds a real executable, with or without .exe', () => {
    const bin = join(tmp, 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'uv.exe'), '')
    expect(onPath('uv', { PATH: bin }, 'win32')).toBe(true)
    expect(onPath('missing', { PATH: bin }, 'win32')).toBe(false)
  })
})

describe('ORACLES', () => {
  it('runs the parity check on the Studio guide and the small fixtures, and the inline check', () => {
    const scripts = ORACLES.map((a) => a[0])
    expect(scripts).toEqual(['tools/dump_blocks.py', 'tools/dump_blocks.py', 'tools/dump_inline.py'])
  })
})

