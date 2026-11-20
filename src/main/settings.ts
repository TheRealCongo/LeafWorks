// Ported from RoadWorks src/main/settings.ts (2.1.0): loadSettings, firstProfile and the serialised saves.
import { promises as fsp } from 'fs'
import { userInfo } from 'os'
import type { Settings } from '@shared/api'
import { newId } from '@shared/ids'
import { PROFILE_COLORS, normalizeSettings } from '@shared/settings'
import { writeAtomic } from './fsAtomic'

export interface SettingsStore {
  load(): Promise<Settings>
  save(patch: Partial<Settings>): Promise<Settings>
  /** Resolves once every save so far is on disk. */
  flush(): Promise<void>
}

/** Gives this install a stable client id and a starting name and color. */
export function firstProfile(cur: Partial<Settings['profile']> | undefined, username: () => string): Settings['profile'] {
  let name = cur?.name ?? ''
  if (!name) {
    try {
      name = username()
    } catch {
      name = ''
    }
  }
  const clientId = newId()
  const color = cur?.color || PROFILE_COLORS[clientId.charCodeAt(0) % PROFILE_COLORS.length]
  return { clientId, name: name || 'Me', color }
}

/**
 * Settings kept in `file` (`%APPDATA%\LeafWorks\settings.json`). Reads once, then serves the cache. Every save
 * merges top-level fields, normalises the result and writes it atomically; saves never overlap.
 */
export function createSettingsStore(file: string, username: () => string = () => userInfo().username): SettingsStore {
  let cache: Settings | null = null
  let loading: Promise<Settings> | null = null
  let chain: Promise<void> = Promise.resolve()

  function write(s: Settings): Promise<void> {
    const text = JSON.stringify(s, null, 2) + '\n'
    chain = chain.catch(() => {}).then(() => writeAtomic(file, text))
    return chain
  }

  function load(): Promise<Settings> {
    if (cache) return Promise.resolve(cache)
    // Callers that arrive while the file is being read share that one read.
    loading ??= read()
    return loading
  }

  async function read(): Promise<Settings> {
    let text: string | null = null
    try {
      text = await fsp.readFile(file, 'utf8')
    } catch {
      text = null
    }
    let raw: unknown = {}
    if (text !== null) {
      try {
        raw = JSON.parse(text.replace(/^\uFEFF/, ''))
      } catch {
        // Keep the unreadable file for the user instead of silently writing over it.
        await fsp.copyFile(file, file.replace(/\.json$/i, '') + '.unreadable.json').catch(() => {})
        raw = {}
      }
    }
    cache = normalizeSettings(raw)
    if (!cache.profile.clientId) {
      cache = { ...cache, profile: firstProfile(cache.profile, username) }
      await write(cache).catch(() => {})
    }
    return cache
  }

  async function save(patch: Partial<Settings>): Promise<Settings> {
    await load()
    // Merge into the latest settings, not the ones load() resolved with: another save may have run since.
    const next = normalizeSettings({ ...cache, ...patch })
    cache = next
    await write(next)
    return next
  }

  return { load, save, flush: () => chain.catch(() => {}) }
}
