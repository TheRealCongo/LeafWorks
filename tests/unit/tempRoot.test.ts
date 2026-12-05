// The test runs' temp folder: everything a test makes under the temp folder goes in one run folder, which is deleted
// at the end, so test runs leave nothing behind in the system temp folder.
import { existsSync, mkdtempSync, writeFileSync } from 'fs'
import { basename, dirname, join } from 'path'
import { tmpdir } from 'os'
import { describe, expect, it } from 'vitest'
import { tempRoot } from '../tempRoot'

describe('tempRoot', () => {
  it('this unit run makes its temp folders inside a press-unit-run folder', () => {
    expect(basename(tmpdir())).toMatch(/^press-unit-run-/)
  })

  it('points the temp folder at a new folder, then deletes it with what is in it and puts the old one back', async () => {
    const before = tmpdir()
    const done = tempRoot('press-root-check-')
    const root = tmpdir()
    expect(dirname(root)).toBe(before)
    const made = mkdtempSync(join(tmpdir(), 'press-cli-'))
    writeFileSync(join(made, 'a.txt'), 'x')
    await done()
    expect(tmpdir()).toBe(before)
    expect(existsSync(root)).toBe(false)
  })
})
