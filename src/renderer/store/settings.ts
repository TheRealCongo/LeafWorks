import { create } from 'zustand'
import type { Settings, ThemeDef } from '@shared/api'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { validateTheme } from '../features/theme/themes'
import { notify } from './notices'

interface SettingsState {
  settings: Settings
  loaded: boolean
}

/** The settings as the renderer sees them. Change them with updateSettings, never with setState. */
export const useSettings = create<SettingsState>(() => ({ settings: DEFAULT_SETTINGS, loaded: false }))

/** Reads the settings from main. Custom themes go through validateTheme; one that can't be read is left out. */
export async function loadSettings(): Promise<Settings> {
  const s = await window.press.settings.get()
  const custom: ThemeDef[] = []
  for (const t of s.theme.custom) {
    try {
      custom.push(validateTheme(t))
    } catch {
      // A custom theme without a name can't be shown; drop it.
    }
  }
  const settings: Settings = { ...s, theme: { ...s.theme, custom } }
  useSettings.setState({ settings, loaded: true })
  return settings
}

/** Saves wait this long for more changes, so dragging a slider or a color picker writes the file once. */
const SAVE_DELAY = 200
let pending: Partial<Settings> | null = null
let timer: ReturnType<typeof setTimeout> | null = null
let saving: Promise<void> = Promise.resolve()

function flush(): Promise<void> {
  if (timer) clearTimeout(timer)
  timer = null
  const patch = pending
  pending = null
  if (!patch) return saving
  saving = saving
    .then(() => window.press.settings.set(patch))
    .then(
      () => {},
      (e: unknown) => {
        notify(
          'error',
          `Your settings couldn't be saved (${e instanceof Error ? e.message : String(e)}). Check that the LeafWorks folder in AppData isn't read-only, then try again.`
        )
      }
    )
  return saving
}

/**
 * Changes top-level settings now and saves them shortly after, in order. A failed save shows an error notice.
 * Never pass `window`: main records it.
 */
export function updateSettings(patch: Partial<Settings>): void {
  useSettings.setState((st) => ({ settings: { ...st.settings, ...patch } }))
  pending = { ...pending, ...patch }
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => void flush(), SAVE_DELAY)
}

/** Writes any change still waiting and resolves when every change so far is on disk. */
export function settingsSaved(): Promise<void> {
  return flush()
}

/** Shorthand for changing part of `settings.theme`. */
export function updateTheme(patch: Partial<Settings['theme']>): void {
  updateSettings({ theme: { ...useSettings.getState().settings.theme, ...patch } })
}
