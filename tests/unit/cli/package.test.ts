// The package command of the command line, run the way main/cli.ts runs it: arguments in, a file out, an exit code.
// It needs no window, so it runs without Electron.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { runCli, type CliEnv } from '../../../src/main/cli'

const dir = (): string => mkdtempSync(join(tmpdir(), 'press-cli-pkg-'))
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

async function run(cwd: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = ''
  let err = ''
  const env: CliEnv = {
    cwd,
    out: (t) => void (out += t),
    err: (t) => void (err += t),
    exe: 'LeafWorks.exe',
    launch: ['LeafWorks.exe', '--background'],
    version: '9.9.9',
    resources: cwd,
    userData: cwd,
    hasDisplay: false,
    history: {} as CliEnv['history']
  }
  return { code: await runCli(args, env), out, err }
}

const zipOf = (file: string): Record<string, Uint8Array> => unzipSync(new Uint8Array(readFileSync(file)))

describe('package', () => {
  it('writes the document, its review file and its figures, and exits 0', async () => {
    const d = dir()
    mkdirSync(join(d, 'figures'))
    writeFileSync(join(d, 'figures', 'a.png'), PNG)
    writeFileSync(join(d, 'doc.md'), '---\ntitle: Doc\n---\n\n![Figure 1-1. A.](figures/a.png)\n')
    writeFileSync(join(d, 'doc.press.json'), '{"format":"press-sidecar","version":1,"threads":[],"suggestions":[],"figures":{}}')
    const r = await run(d, ['package', 'doc.md', '-o', 'out/doc.leafworks'])
    expect(r).toEqual({ code: 0, err: '', out: `Wrote ${join(d, 'out', 'doc.leafworks')} (4 files, 1 figure).\n` })
    const zip = zipOf(join(d, 'out', 'doc.leafworks'))
    expect(Object.keys(zip).sort()).toEqual(['doc.md', 'doc.press.json', 'figures/a.png', 'press-package.json'])
    expect(JSON.parse(strFromU8(zip['press-package.json']))).toMatchObject({ format: 'press-package', version: 1, document: 'doc.md', createdBy: 'Command line', app: '9.9.9' })
    // A package that is there is replaced, and no temporary file stays beside it.
    expect((await run(d, ['package', 'doc.md', '-o', 'out/doc.leafworks'])).code).toBe(0)
    expect(readdirSync(join(d, 'out'))).toEqual(['doc.leafworks'])
  })

  it('exits 1 after writing the package when a figure it names is not on disk, and lists it', async () => {
    const d = dir()
    writeFileSync(join(d, 'doc.md'), '![Figure 1-1. Gone.](figures/gone.png)\n\n![Figure 1-2. Gone too.](figures/gone2.png)\n')
    const r = await run(d, ['package', 'doc.md', '-o', 'doc.leafworks'])
    expect(r.code).toBe(1)
    expect(r.err).toContain('2 files the document refers to are not on disk, so the package is incomplete:')
    expect(r.err).toContain('  figures/gone.png')
    expect(r.err).toContain('  figures/gone2.png')
    expect(Object.keys(zipOf(join(d, 'doc.leafworks'))).sort()).toEqual(['doc.md', 'press-package.json'])
  })

  it('exits 2 when the document is not there, and writes nothing', async () => {
    const d = dir()
    const r = await run(d, ['package', 'nope.md', '-o', 'nope.leafworks'])
    expect(r).toMatchObject({ code: 2, out: '' })
    expect(r.err).toMatch(/There is no document at .*nope\.md\. Check the path\./)
    expect(readdirSync(d)).toEqual([])
  })

  it('exits 2 and explains a command line that is wrong', async () => {
    const d = dir()
    const missingOut = await run(d, ['package', 'doc.md'])
    expect(missingOut.code).toBe(2)
    expect(missingOut.err).toContain('package needs -o followed by a .leafworks package.')
    expect((await run(d, ['package', 'doc.md', '-o', 'doc.zip'])).code).toBe(2)
  })
})
