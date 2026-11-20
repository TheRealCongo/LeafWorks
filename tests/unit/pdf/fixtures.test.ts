import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { pdfInfo } from '@shared/pdf/info'
import { buildAll } from '../../../scripts/make-pdf-fixtures.mjs'
import { pdfFixture } from './helpers'

const tmp = mkdtempSync(join(tmpdir(), 'press-pdf-fixtures-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

describe('tests/fixtures/pdf', () => {
  it('matches what scripts/make-pdf-fixtures.mjs makes', async () => {
    for (const [name, bytes] of Object.entries(await buildAll())) {
      expect(Buffer.from(pdfFixture(name)).equals(Buffer.from(bytes)), `${name} differs; run: node scripts/make-pdf-fixtures.mjs`).toBe(true)
    }
  })

  it('has the files the brief names, and no big.pdf', async () => {
    const info = async (name: string) => pdfInfo(pdfFixture(name), { password: 'press' })
    expect((await info('text.pdf')).pageCount).toBe(3)
    expect((await info('form.pdf')).fields.map((f) => f.type)).toEqual(['text', 'text', 'checkbox', 'radio', 'dropdown', 'optionlist', 'button', 'signature'])
    expect((await info('scanned.pdf')).hasTextLayer).toEqual([false, false])
    expect((await info('encrypted.pdf')).encrypted).toBe(true)
    expect(() => statSync(join(__dirname, '../../fixtures/pdf/big.pdf'))).toThrow()
  })

  it('has an encrypted file that needs the password "press"', async () => {
    expect(await pdfInfo(pdfFixture('encrypted.pdf'))).toMatchObject({ encrypted: true, locked: true })
    await expect(pdfInfo(pdfFixture('encrypted.pdf'), { password: 'press' })).resolves.toMatchObject({ locked: false, pageCount: 3 })
  })

  it('has a broken file that is a cut-off text.pdf', () => {
    const whole = pdfFixture('text.pdf')
    const broken = pdfFixture('broken.pdf')
    expect(broken.length).toBeLessThan(whole.length)
    expect(Buffer.from(whole.subarray(0, broken.length)).equals(Buffer.from(broken))).toBe(true)
  })
})

describe('the --big flag', () => {
  it('writes a 300 page file where it is told to', async () => {
    const out = join(tmp, 'big.pdf')
    const run = spawnSync(process.execPath, [join(__dirname, '../../../scripts/make-pdf-fixtures.mjs'), '--big', out], { encoding: 'utf8' })
    expect(run.status).toBe(0)
    expect(run.stdout.trim()).toBe(out)
    expect((await pdfInfo(new Uint8Array(readFileSync(out)), { skipText: true })).pageCount).toBe(300)
  }, 60000)
})
