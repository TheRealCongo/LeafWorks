// Ported from ClipWorks src/core.js (Theme: hsvToRgb, the swatches, the white and black accents, --lift), with
// the light-theme rules of VoxWorks. Pure: no DOM here (see apply.ts).
import type { Settings, ThemeDef } from '@shared/api'
import { APP_COLOUR } from './themes'

export type Rgb = [number, number, number]
/** A hue from 0 to 359, Studio's white or black swatch, or 'app': LeafWorks' own colour. */
export type AccentChoice = number | 'white' | 'black' | 'app'

/** Studio's swatches: Theme.presets, then white and black. */
export const ACCENT_SWATCHES: AccentChoice[] = [32, 0, 120, 190, 225, 280, 'white', 'black']

const WHITE: Rgb = [220, 226, 232]
const BLACK: Rgb = [120, 128, 138]

/** Studio's Theme.hsvToRgb: h in degrees, s and v from 0 to 1, channels rounded to 0-255. */
export function hsvToRgb(h: number, s: number, v: number): Rgb {
  const f = (n: number): number => {
    const k = (n + h / 60) % 6
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1))
  }
  return [f(5), f(3), f(1)].map((x) => Math.round(x * 255)) as Rgb
}

/** HSV(hue, 0.8, 0.85) on dark themes, HSV(hue, 0.85, 0.72) on light ones; white, black and the app colour are fixed. */
export function accentRgb(choice: AccentChoice, dark: boolean): Rgb {
  if (choice === 'app') return [1, 3, 5].map((i) => parseInt(APP_COLOUR.slice(i, i + 2), 16)) as Rgb
  if (choice === 'white') return [...WHITE]
  if (choice === 'black') return [...BLACK]
  return dark ? hsvToRgb(choice, 0.8, 0.85) : hsvToRgb(choice, 0.85, 0.72)
}

/** The accent the settings pick: the swatch, else the hue, else the app colour (the same in every theme). */
export function resolveAccent(_theme: ThemeDef, s: Settings['theme']): AccentChoice {
  return s.accentSwatch ?? s.accentHue ?? 'app'
}

/** WCAG relative luminance of an sRGB color. */
export function luminance([r, g, b]: Rgb): number {
  const lin = (c: number): number => {
    const x = c / 255
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** WCAG contrast ratio, from 1 to 21. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const DARK_TEXT: Rgb = [20, 23, 27] // #14171B
const WHITE_TEXT: Rgb = [255, 255, 255]

/** Text on accent-colored buttons: dark or white, whichever reads better. */
export function onAccent(accent: Rgb): string {
  return contrastRatio(accent, DARK_TEXT) >= contrastRatio(accent, WHITE_TEXT) ? '#14171B' : '#FFFFFF'
}

/** --lift: 45% toward white on dark themes (Studio), 38% toward black on light ones (Scribe). */
export function liftRgb(rgb: Rgb, dark: boolean): Rgb {
  return rgb.map((c) => Math.round(dark ? c + (255 - c) * 0.45 : c * 0.62)) as Rgb
}

/** The tints Studio's styles.css derives from --accent-rgb. */
export const ACCENT_TINTS = { '--hover': 0.165, '--wash': 0.18, '--selected': 0.22, '--glow': 0.235, '--band': 0.3 } as const

/** Every accent CSS variable, in Studio's formats. */
export function accentVars(choice: AccentChoice, dark: boolean): Record<string, string> {
  const rgb = accentRgb(choice, dark)
  const [r, g, b] = rgb
  const vars: Record<string, string> = {
    '--accent': `rgb(${r},${g},${b})`,
    '--accent-rgb': `${r}, ${g}, ${b}`,
    '--on-accent': onAccent(rgb),
    '--app': `rgb(${r},${g},${b})`,
    '--on-app': onAccent(rgb),
    '--lift': `rgb(${liftRgb(rgb, dark).join(',')})`
  }
  for (const [name, alpha] of Object.entries(ACCENT_TINTS)) vars[name] = `rgba(${r}, ${g}, ${b}, ${alpha})`
  return vars
}
