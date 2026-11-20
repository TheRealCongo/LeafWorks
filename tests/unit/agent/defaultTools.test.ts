import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { toolFile } from '@shared/agent/tools'

// The script bundles tools.ts with esbuild and writes the file the build ships (npm run tools).
const root = join(__dirname, '../../..')
const tmp = mkdtempSync(join(tmpdir(), 'press-tools-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

const version = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }).version

function run(out: string): string {
  return execFileSync(process.execPath, [join(root, 'scripts', 'default-tools.mjs'), out], { cwd: root, encoding: 'utf8', windowsHide: true })
}

describe('scripts/default-tools.mjs', () => {
  it('writes the tool list tools.ts gives for the version in package.json', () => {
    const out = join(tmp, 'mcp', 'agent-tools.default.json')
    const said = run(out)
    expect(said).toContain('35 tools')
    expect(said).toContain(`version ${version}`)
    const text = readFileSync(out, 'utf8')
    expect(JSON.parse(text)).toEqual(toolFile(version))
    // Two-space indent, one final newline, and the keys in the order the running server writes them.
    expect(text).toBe(JSON.stringify(toolFile(version), null, 2) + '\n')
    expect(Object.keys(JSON.parse(text))).toEqual(['version', 'name', 'instructions', 'tools'])
  })

  it('makes the folder it writes into', () => {
    const out = join(tmp, 'a', 'b', 'c', 'agent-tools.default.json')
    run(out)
    expect(JSON.parse(readFileSync(out, 'utf8')).name).toBe('leafworks')
  })

  it('writes the same bytes each time', () => {
    const a = join(tmp, 'one.json')
    const b = join(tmp, 'two.json')
    run(a)
    run(b)
    expect(readFileSync(a, 'utf8')).toBe(readFileSync(b, 'utf8'))
  })
})
