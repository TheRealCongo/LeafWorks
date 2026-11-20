import type { Settings } from '@shared/api'
import { accentVars, resolveAccent } from './accent'
import { findTheme, themeVars } from './themes'

/** Sets the theme's and the accent's CSS variables on `el` (the document root), so everything restyles live. */
export function applyAppearance(s: Settings['theme'], el: HTMLElement = document.documentElement): void {
  const theme = findTheme(s.id, s.custom)
  const vars = { ...themeVars(theme), ...accentVars(resolveAccent(theme, s), theme.dark) }
  for (const [k, v] of Object.entries(vars)) el.style.setProperty(k, v)
  el.style.colorScheme = theme.dark ? 'dark' : 'light'
  el.dataset.theme = theme.id
  el.dataset.tone = theme.dark ? 'dark' : 'light'
}
