import { readFileSync } from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { SignatureStore, type Crypto } from '../../../src/main/signatures'
import { tmpRoot } from './tmp'

/** A reversible stand-in for safeStorage: the bytes are flipped, so the file is not the plain JSON. */
const fake = (available = true): Crypto => ({
  available: () => available,
  encrypt: (t) => new Uint8Array(Buffer.from(t, 'utf8').reverse()),
  decrypt: (d) => Buffer.from(d).reverse().toString('utf8')
})

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const file = (): string => path.join(tmpRoot(), 'signatures.bin')

describe('SignatureStore', () => {
  it('saves a signature, lists it, and keeps it between runs', async () => {
    const f = file()
    const a = new SignatureStore(f, fake())
    const saved = await a.save('  Casey  ', 'signature', PNG)
    expect(saved).toMatchObject({ name: 'Casey', kind: 'signature' })
    const again = await new SignatureStore(f, fake()).list()
    expect(again).toHaveLength(1)
    expect([...again[0].png]).toEqual([...PNG])
    expect(again[0].id).toBe(saved.id)
  })

  it('writes the file encrypted: the name and the picture are not readable in it', async () => {
    const f = file()
    await new SignatureStore(f, fake()).save('Secret name', 'initials', PNG)
    const raw = readFileSync(f).toString('latin1')
    expect(raw).not.toContain('Secret name')
    expect(raw).not.toContain(Buffer.from(PNG).toString('base64'))
  })

  it('names a signature and initials when no name is given, and removes by id', async () => {
    const s = new SignatureStore(file(), fake())
    const a = await s.save('', 'signature', PNG)
    const b = await s.save('', 'initials', PNG)
    expect([a.name, b.name]).toEqual(['Signature', 'Initials'])
    await s.remove(a.id)
    expect((await s.list()).map((x) => x.id)).toEqual([b.id])
    await s.remove('nothing') // nothing to remove is fine
  })

  it('keeps two quick saves', async () => {
    const s = new SignatureStore(file(), fake())
    await Promise.all([s.save('one', 'signature', PNG), s.save('two', 'signature', PNG)])
    expect((await s.list()).map((x) => x.name).sort()).toEqual(['one', 'two'])
  })

  it('refuses when Windows cannot encrypt, and when the picture is not a PNG', async () => {
    await expect(new SignatureStore(file(), fake(false)).save('x', 'signature', PNG)).rejects.toThrow("can't encrypt")
    await expect(new SignatureStore(file(), fake()).save('x', 'signature', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]))).rejects.toThrow('PNG')
  })

  it('starts empty, and keeps a copy, when the file cannot be decrypted', async () => {
    const f = file()
    await new SignatureStore(f, fake()).save('x', 'signature', PNG)
    const broken: Crypto = { ...fake(), decrypt: () => { throw new Error('wrong key') } }
    expect(await new SignatureStore(f, broken).list()).toEqual([])
    expect(readFileSync(`${f}.unreadable`).length).toBeGreaterThan(0)
  })
})
