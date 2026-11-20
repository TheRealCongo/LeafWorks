// Ported from RoadWorks tests/unit/main/fsAtomic.test.ts (2.1.0).
import { describe, it, expect, vi } from 'vitest'
import { promises as fsp, existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { writeAtomic, FsLike } from '../../../src/main/fsAtomic'
import { tmpRoot } from './tmp'

function errno(code: string): NodeJS.ErrnoException {
  const e = new Error(code) as NodeJS.ErrnoException
  e.code = code
  return e
}

describe('writeAtomic', () => {
  it('writes the file and leaves no .tmp behind', async () => {
    const f = join(tmpRoot(), 'a.json')
    await writeAtomic(f, '{"a":1}')
    expect(readFileSync(f, 'utf8')).toBe('{"a":1}')
    expect(existsSync(f + '.tmp')).toBe(false)
  })

  it('retries rename on EPERM and then succeeds', async () => {
    const f = join(tmpRoot(), 'b.json')
    let fails = 2
    const fs: FsLike = {
      ...fsp,
      rename: async (a: string, b: string) => {
        if (fails-- > 0) throw errno('EPERM')
        return fsp.rename(a, b)
      }
    } as FsLike
    const sleep = vi.fn(async (_ms: number) => {})
    await writeAtomic(f, 'x', fs, sleep)
    expect(readFileSync(f, 'utf8')).toBe('x')
    expect(sleep).toHaveBeenCalledTimes(2)
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([50, 100])
  })

  it('gives up after 5 retries, rethrows and cleans the .tmp', async () => {
    const f = join(tmpRoot(), 'c.json')
    const fs: FsLike = { ...fsp, rename: async () => { throw errno('EBUSY') } } as FsLike
    const sleep = vi.fn(async (_ms: number) => {})
    await expect(writeAtomic(f, 'x', fs, sleep)).rejects.toThrow('EBUSY')
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([50, 100, 200, 400, 800])
    expect(existsSync(f + '.tmp')).toBe(false)
  })

  it('does not retry on other errors', async () => {
    const f = join(tmpRoot(), 'd.json')
    const fs: FsLike = { ...fsp, rename: async () => { throw errno('ENOSPC') } } as FsLike
    const sleep = vi.fn(async (_ms: number) => {})
    await expect(writeAtomic(f, 'x', fs, sleep)).rejects.toThrow('ENOSPC')
    expect(sleep).not.toHaveBeenCalled()
  })

  it('creates missing parent directories', async () => {
    const f = join(tmpRoot(), 'deep', 'er', 'e.json')
    await writeAtomic(f, 'y')
    expect(readFileSync(f, 'utf8')).toBe('y')
  })
})
