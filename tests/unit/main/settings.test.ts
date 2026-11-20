import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { createSettingsStore, firstProfile } from '../../../src/main/settings'
import { tmpRoot } from './tmp'

const read = (f: string): unknown => JSON.parse(readFileSync(f, 'utf8'))

describe('settings store', () => {
  it('starts from the defaults and gives the install a profile, written to disk', async () => {
    const f = join(tmpRoot(), 'settings.json')
    const s = await createSettingsStore(f, () => 'sam').load()
    expect(s.theme.id).toBe('light')
    expect(s.profile.clientId).toMatch(/^.{12}$/)
    expect(s.profile.name).toBe('sam')
    expect(read(f)).toEqual(s)
    expect(readFileSync(f, 'utf8').endsWith('}\n')).toBe(true)
  })

  it('merges top-level fields, normalises them and writes atomically', async () => {
    const f = join(tmpRoot(), 'settings.json')
    const store = createSettingsStore(f, () => 'sam')
    await store.load()
    const s = await store.save({ theme: { id: 'midnight', custom: [], accentHue: 400 } })
    expect(s.theme).toEqual({ id: 'midnight', custom: [], accentHue: null })
    expect((read(f) as { theme: unknown }).theme).toEqual(s.theme)
    expect(existsSync(f + '.tmp')).toBe(false)
  })

  it('reads what an earlier run wrote', async () => {
    const f = join(tmpRoot(), 'settings.json')
    const a = createSettingsStore(f, () => 'sam')
    await a.save({ agents: { mode: 'off', runner: (await a.load()).agents.runner } })
    const b = await createSettingsStore(f, () => 'someone else').load()
    expect(b.agents.mode).toBe('off')
    expect(b.profile.name).toBe('sam')
  })

  it('keeps every one of many quick saves, in order', async () => {
    const f = join(tmpRoot(), 'settings.json')
    const store = createSettingsStore(f, () => 'sam')
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.save({ welcomeSeen: `0.0.${i}` })))
    await store.flush()
    expect((read(f) as { welcomeSeen: string }).welcomeSeen).toBe('0.0.19')
  })

  it('keeps an unreadable file aside instead of losing it, then starts from the defaults', async () => {
    const root = tmpRoot()
    const f = join(root, 'settings.json')
    writeFileSync(f, '{ not json')
    const s = await createSettingsStore(f, () => 'sam').load()
    expect(s.theme.id).toBe('light')
    expect(readFileSync(join(root, 'settings.unreadable.json'), 'utf8')).toBe('{ not json')
  })

  it('reads a file saved with a byte order mark', async () => {
    const f = join(tmpRoot(), 'settings.json')
    writeFileSync(f, '\uFEFF' + JSON.stringify({ profile: { clientId: 'abcdefghijkl', name: 'Ann', color: '#4ea3f2' }, pdf: { openPdfsIn: 'ask' } }))
    const s = await createSettingsStore(f, () => 'sam').load()
    expect(s.pdf.openPdfsIn).toBe('ask')
    expect(s.profile.name).toBe('Ann')
  })

  it('firstProfile falls back to "Me" when the user name is unknown', () => {
    const p = firstProfile(undefined, () => {
      throw new Error('no user')
    })
    expect(p.name).toBe('Me')
    expect(p.color).toMatch(/^#[0-9a-f]{6}$/i)
    expect(firstProfile({ name: 'Kept', color: '#000000' }, () => 'x')).toMatchObject({ name: 'Kept', color: '#000000' })
  })
})
