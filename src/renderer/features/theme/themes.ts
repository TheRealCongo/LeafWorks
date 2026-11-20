// Ported from RoadWorks src/renderer/features/theme/themes.ts (2.1.0), with the Spine presets (Light, Dark,
// High contrast). Pure: no DOM here (see apply.ts).
import type { ThemeDef } from '@shared/api'
import { newId } from '@shared/ids'

export const THEME_TOKENS = ['bg', 'surface', 'card', 'field', 'rule', 'fg', 'muted', 'dim', 'faint', 'on', 'off'] as const
export type ThemeToken = (typeof THEME_TOKENS)[number]

export const TOKEN_LABELS: Record<ThemeToken, string> = {
  bg: 'Background',
  surface: 'Panels',
  card: 'Raised panels',
  field: 'Fields',
  rule: 'Borders',
  fg: 'Text',
  muted: 'Secondary text',
  dim: 'Labels',
  faint: 'Faint text',
  on: 'On and success',
  off: 'Off and danger'
}

type Tokens = Record<ThemeToken, string>

/** The app colour (--app): LeafWorks' green, what the accent is until a swatch or hue is picked. */
export const APP_COLOUR = '#23A55A'

const light: Tokens = {
  bg: '#F4F6F8', surface: '#FFFFFF', card: '#F4F6F8', field: '#FFFFFF', rule: '#DADFE4',
  fg: '#14171B', muted: '#555D66', dim: '#666E77', faint: '#A3AAB1', on: '#24764A', off: '#C9362B'
}

const dark: Tokens = {
  bg: '#16181B', surface: '#1C1E21', card: '#24272B', field: '#1C1E21', rule: '#383C41',
  fg: '#E5E7E9', muted: '#A8AFB5', dim: '#8A929A', faint: '#5A6168', on: '#4CC27A', off: '#F0645A'
}

const highContrast: Tokens = {
  bg: '#000000', surface: '#000000', card: '#0D0D0D', field: '#000000', rule: '#FFFFFF',
  fg: '#FFFFFF', muted: '#E6E6E6', dim: '#CCCCCC', faint: '#9A9A9A', on: '#55FF88', off: '#FF5555'
}

/** The hue the Hue slider starts from: LeafWorks' green. */
const APP_HUE = 145

export const BUILTIN_THEMES: ThemeDef[] = [
  { id: 'light', name: 'Light', dark: false, hue: APP_HUE, tokens: light },
  { id: 'dark', name: 'Dark', dark: true, hue: APP_HUE, tokens: dark },
  { id: 'high-contrast', name: 'High contrast', dark: true, hue: APP_HUE, tokens: highContrast, hairlines: [0.35, 0.6, 0.8] }
]

/** Theme ids saved by earlier versions, and the theme each one is now. */
const LEGACY_THEME_IDS: Record<string, string> = { console: 'dark', midnight: 'dark', 'od-green': 'dark', paper: 'light' }

/** A saved theme id as it is today: an old built-in id becomes its replacement; anything else stays. */
export function currentThemeId(id: string): string {
  return LEGACY_THEME_IDS[id] ?? id
}

export const DEFAULT_THEME_ID = 'light'

/** Opacity of the soft rules, frames and outlines over the text color, as in Studio's styles.css. */
export const DEFAULT_HAIRLINES: [number, number, number] = [0.06, 0.07, 0.14]

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i

/**
 * Accepts a parsed theme file or a stored custom theme. Missing or invalid colors are filled from Light, unknown
 * tokens and fields are dropped. Throws only when there is no theme to speak of (not an object, or no name).
 */
export function validateTheme(raw: unknown): ThemeDef {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error("This file isn't a LeafWorks theme. Choose a .presstheme.json file.")
  }
  const r = raw as Record<string, unknown>
  if (typeof r.name !== 'string' || !r.name.trim()) throw new Error('This theme has no name. Add a "name" and try again.')
  const base = BUILTIN_THEMES[0]
  const src = typeof r.tokens === 'object' && r.tokens !== null ? (r.tokens as Record<string, unknown>) : {}
  const tokens = {} as Tokens
  for (const t of THEME_TOKENS) {
    const v = src[t]
    tokens[t] = typeof v === 'string' && HEX.test(v) ? v : base.tokens[t]
  }
  const hue = typeof r.hue === 'number' && Number.isInteger(r.hue) && r.hue >= 0 && r.hue <= 359 ? r.hue : base.hue
  const out: ThemeDef = {
    id: typeof r.id === 'string' && r.id ? r.id : newId('custom-'),
    name: r.name.trim(),
    dark: typeof r.dark === 'boolean' ? r.dark : true,
    hue,
    tokens
  }
  const h = r.hairlines
  if (Array.isArray(h) && h.length === 3 && h.every((n) => typeof n === 'number' && n >= 0 && n <= 1)) {
    out.hairlines = [h[0], h[1], h[2]]
  }
  return out
}

/** The tokens a theme file leaves out or gets wrong (validateTheme fills them from Light). */
export function missingTokens(raw: unknown): ThemeToken[] {
  const tokens = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>).tokens : null
  const src = typeof tokens === 'object' && tokens !== null ? (tokens as Record<string, unknown>) : {}
  return THEME_TOKENS.filter((t) => typeof src[t] !== 'string' || !HEX.test(src[t] as string))
}

export function findTheme(id: string, custom: ThemeDef[]): ThemeDef {
  const now = currentThemeId(id)
  return custom.find((t) => t.id === id) ?? BUILTIN_THEMES.find((t) => t.id === now) ?? BUILTIN_THEMES[0]
}

/** `base` if no theme has that name yet, else `base 2`, `base 3`... */
export function uniqueName(base: string, themes: ThemeDef[]): string {
  const taken = new Set(themes.map((t) => t.name.toLowerCase()))
  if (!taken.has(base.toLowerCase())) return base
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`
}

/** An editable copy of `t`, named "<name> copy". */
export function duplicateTheme(t: ThemeDef, custom: ThemeDef[]): ThemeDef {
  const copy: ThemeDef = {
    id: newId('custom-'),
    name: uniqueName(`${t.name} copy`, [...BUILTIN_THEMES, ...custom]),
    dark: t.dark,
    hue: t.hue,
    tokens: { ...t.tokens }
  }
  if (t.hairlines) copy.hairlines = [...t.hairlines]
  return copy
}

/** A theme read from a file, given a fresh id and a name no other theme has. */
export function importTheme(raw: unknown, custom: ThemeDef[]): ThemeDef {
  const t = validateTheme(raw)
  return { ...t, id: newId('custom-'), name: uniqueName(t.name, [...BUILTIN_THEMES, ...custom]) }
}

/** The text of a .presstheme.json file: two-space JSON with a final newline. The id isn't kept. */
export function themeFileText(t: ThemeDef): string {
  const file: Record<string, unknown> = { format: 'press-theme', version: 1, name: t.name, dark: t.dark, hue: t.hue, tokens: t.tokens }
  if (t.hairlines) file.hairlines = t.hairlines
  return JSON.stringify(file, null, 2) + '\n'
}

function hexRgb(hex: string): [number, number, number] {
  let h = hex.slice(1)
  if (h.length === 3) h = [...h].map((c) => c + c).join('')
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number]
}

/** The CSS variables a theme sets, apart from the accent ones (accent.ts). */
export function themeVars(t: ThemeDef): Record<string, string> {
  const vars: Record<string, string> = {}
  for (const k of THEME_TOKENS) vars[`--${k}`] = t.tokens[k] ?? BUILTIN_THEMES[0].tokens[k]
  const fg = hexRgb(vars['--fg']).join(', ')
  const [soft, frame, outline] = t.hairlines ?? DEFAULT_HAIRLINES
  vars['--rule-soft'] = `rgba(${fg}, ${soft})`
  vars['--frame'] = `rgba(${fg}, ${frame})`
  vars['--outline'] = `rgba(${fg}, ${outline})`
  vars['--disabled'] = vars['--faint']
  vars['--warn'] = t.dark ? '#E9A23B' : '#9A5B00'
  return vars
}
