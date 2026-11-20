import { existsSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { readBinary, saveBinary, writeNewFiles } from '../../../src/main/pdfFiles'
import { tmpRoot } from './tmp'

const bytes = (...n: number[]): Uint8Array => new Uint8Array(n)

describe('readBinary and saveBinary', () => {
  it('round-trips bytes, with a name that has spaces and non-ASCII letters', async () => {
    const dir = tmpRoot()
    const file = path.join(dir, 'Отчёт 1.pdf')
    const { mtimeMs } = await saveBinary(file, bytes(37, 80, 68, 70, 0, 255))
    expect(mtimeMs).toBeGreaterThan(0)
    const read = await readBinary(file)
    expect([...read.bytes]).toEqual([37, 80, 68, 70, 0, 255])
    expect(read.path).toBe(file)
    expect(readdirSync(dir)).toEqual(['Отчёт 1.pdf']) // no temp file left
  })

  it('replaces an existing file in one step', async () => {
    const file = path.join(tmpRoot(), 'a.pdf')
    await saveBinary(file, bytes(1))
    await saveBinary(file, bytes(2, 3))
    expect([...readFileSync(file)]).toEqual([2, 3])
  })

  it('says in plain words what went wrong', async () => {
    const dir = tmpRoot()
    await expect(readBinary(path.join(dir, 'nope.pdf'))).rejects.toThrow("Couldn't open nope.pdf: the file doesn't exist.")
    await expect(readBinary(dir)).rejects.toThrow("it's a folder")
    await expect(readBinary('relative.pdf')).rejects.toThrow('full path')
  })
})

describe('writeNewFiles', () => {
  it('writes every file and returns the paths in order', async () => {
    const dir = tmpRoot()
    const out = await writeNewFiles(dir, [
      { name: 'Part (pages 1-3).pdf', bytes: bytes(1) },
      { name: 'Part (pages 4-9).pdf', bytes: bytes(2) },
      { name: 'page-1.png', bytes: bytes(3) }
    ])
    expect(out.map((p) => path.basename(p))).toEqual(['Part (pages 1-3).pdf', 'Part (pages 4-9).pdf', 'page-1.png'])
    expect(readdirSync(dir).sort()).toEqual(['Part (pages 1-3).pdf', 'Part (pages 4-9).pdf', 'page-1.png'])
  })

  it('never replaces a file, and writes nothing when one is in the way', async () => {
    const dir = tmpRoot()
    writeFileSync(path.join(dir, 'B.pdf'), 'mine')
    await expect(writeNewFiles(dir, [{ name: 'A.pdf', bytes: bytes(1) }, { name: 'B.pdf', bytes: bytes(2) }])).rejects.toThrow('B.pdf is already in that folder')
    expect(existsSync(path.join(dir, 'A.pdf'))).toBe(false)
    expect(readFileSync(path.join(dir, 'B.pdf'), 'utf8')).toBe('mine')
  })

  it('refuses two files with one name, and makes names safe for Windows', async () => {
    const dir = tmpRoot()
    await expect(writeNewFiles(dir, [{ name: 'a.pdf', bytes: bytes(1) }, { name: 'A.PDF', bytes: bytes(2) }])).rejects.toThrow('Two of the files')
    const [p] = await writeNewFiles(dir, [{ name: 'a:b?.pdf', bytes: bytes(1) }])
    expect(path.basename(p)).toBe('ab.pdf')
  })
})
