import { describe, expect, it } from 'vitest'
import {
  ACCENT_SWATCHES,
  ACCENT_TINTS,
  accentRgb,
  accentVars,
  contrastRatio,
  hsvToRgb,
  onAccent,
  resolveAccent,
  type AccentChoice,
  type Rgb
} from '../../src/renderer/features/theme/accent'
import { BUILTIN_THEMES } from '../../src/renderer/features/theme/themes'

/**
 * ClipWorks' own accent code, copied from src/core.js (Theme, as of this port) and run here against a stand-in
 * document root, so Press's numbers are checked against the function they come from.
 */
function studioTheme(): { apply(hue: number | 'white' | 'black'): void; vars: Record<string, string> } {
  const vars: Record<string, string> = {}
  const document = { documentElement: { style: { setProperty: (k: string, v: string) => void (vars[k] = v) } } }
  const localStorage = { setItem: (_key: string, _value: string) => {} }
  const App = { emit: (_event: string) => {} }
  /* ---- copied from ClipWorks src/core.js ---- */
  const Theme = {
    presets: [32, 0, 120, 190, 225, 280],
    hsvToRgb(h: number, s: number, v: number) { const f = (n: number) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); }; return [f(5), f(3), f(1)].map(x => Math.round(x * 255)); },
    hue: 32 as number | 'white' | 'black',
    apply(hue: number | 'white' | 'black') {
      const [r, g, b] = hue === 'white' ? [220, 226, 232] : hue === 'black' ? [120, 128, 138] : this.hsvToRgb(hue, 0.8, 0.85);
      const s = document.documentElement.style;
      s.setProperty('--accent', `rgb(${r},${g},${b})`); s.setProperty('--accent-rgb', `${r}, ${g}, ${b}`);
      const lift = [r, g, b].map(c => Math.round(c + (255 - c) * 0.45)); s.setProperty('--lift', `rgb(${lift})`);
      this.hue = hue; try { localStorage.setItem('bf.accentHue', JSON.stringify(hue)); } catch (e) {}
      App.emit('theme');
    }
  }
  /* ---- end of copy ---- */
  return { apply: (h) => Theme.apply(h), vars }
}

/** VoxWorks' light-theme accent and lift, copied from docs/mockup/index.html (accentRgb and applyTheme). */
function scribeLight(hue: number): { rgb: number[]; lift: number[] } {
  const hsvToRgb = (h: number, s: number, v: number) => { const f = (n: number) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); }; return [f(5), f(3), f(1)].map(x => Math.round(x * 255)); };
  const [s, v] = [0.85, 0.72]
  const rgb = hsvToRgb(hue, s, v)
  return { rgb, lift: rgb.map((c) => Math.round(c * 0.62)) }
}

const HUES = Array.from({ length: 360 }, (_, h) => h)

describe('accent', () => {
  it("matches Studio's Theme.apply on dark themes for every hue and both neutral swatches", () => {
    const studio = studioTheme()
    for (const choice of [...HUES, 'white', 'black'] as (number | 'white' | 'black')[]) {
      studio.apply(choice)
      const ours = accentVars(choice, true)
      expect(ours['--accent'], `hue ${choice}`).toBe(studio.vars['--accent'])
      expect(ours['--accent-rgb'], `hue ${choice}`).toBe(studio.vars['--accent-rgb'])
      expect(ours['--lift'], `hue ${choice}`).toBe(studio.vars['--lift'])
    }
  })

  it("derives the tints with Studio's alphas from --accent-rgb", () => {
    expect(ACCENT_TINTS).toEqual({ '--hover': 0.165, '--wash': 0.18, '--selected': 0.22, '--glow': 0.235, '--band': 0.3 })
    const v = accentVars(32, true)
    expect(v['--accent-rgb']).toBe('217, 136, 43')
    expect(v['--hover']).toBe('rgba(217, 136, 43, 0.165)')
    expect(v['--wash']).toBe('rgba(217, 136, 43, 0.18)')
    expect(v['--selected']).toBe('rgba(217, 136, 43, 0.22)')
    expect(v['--glow']).toBe('rgba(217, 136, 43, 0.235)')
    expect(v['--band']).toBe('rgba(217, 136, 43, 0.3)')
  })

  it("gives Studio's amber for hue 32 (its function's rgb(217,136,43); styles.css rounds it to #d9892b), with dark text", () => {
    expect(accentRgb(32, true)).toEqual([217, 136, 43])
    const v = accentVars(32, true)
    expect(v['--lift']).toBe('rgb(234,190,138)')
    expect(v['--on-accent']).toBe('#14171B')
  })

  it("uses HSV(hue, 0.85, 0.72) and lifts toward black on light themes, as Scribe's mockup does", () => {
    for (const h of HUES) {
      const { rgb, lift } = scribeLight(h)
      expect(accentRgb(h, false), `hue ${h}`).toEqual(rgb)
      expect(accentVars(h, false)['--lift'], `hue ${h}`).toBe(`rgb(${lift.join(',')})`)
    }
  })

  it('keeps the HSV conversion exact at the primaries', () => {
    expect(hsvToRgb(0, 1, 1)).toEqual([255, 0, 0])
    expect(hsvToRgb(120, 1, 1)).toEqual([0, 255, 0])
    expect(hsvToRgb(240, 1, 1)).toEqual([0, 0, 255])
    expect(hsvToRgb(0, 0, 1)).toEqual([255, 255, 255])
  })

  it('offers Studio\'s swatches', () => {
    expect(ACCENT_SWATCHES).toEqual([32, 0, 120, 190, 225, 280, 'white', 'black'])
  })

  it('picks the text color on the accent that reads better', () => {
    for (const choice of [...HUES, 'white', 'black'] as AccentChoice[]) {
      for (const dark of [true, false]) {
        const rgb = accentRgb(choice, dark)
        const text: Rgb = onAccent(rgb) === '#FFFFFF' ? [255, 255, 255] : [20, 23, 27]
        const other: Rgb = text[0] === 255 ? [20, 23, 27] : [255, 255, 255]
        expect(contrastRatio(rgb, text)).toBeGreaterThanOrEqual(contrastRatio(rgb, other))
      }
    }
  })

  it("gives LeafWorks' green as the app colour, with --app and --on-app beside --accent", () => {
    expect(accentRgb('app', true)).toEqual([35, 165, 90])
    expect(accentRgb('app', false)).toEqual([35, 165, 90])
    for (const dark of [true, false]) {
      const v = accentVars('app', dark)
      expect(v['--app']).toBe('rgb(35,165,90)')
      expect(v['--accent']).toBe(v['--app'])
      expect(v['--on-app']).toBe(v['--on-accent'])
      expect(['#14171B', '#FFFFFF']).toContain(v['--on-app'])
    }
  })

  it('computes WCAG contrast', () => {
    expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5)
    expect(contrastRatio([255, 255, 255], [255, 255, 255])).toBe(1)
  })

  it('resolves the swatch, then the hue, then the app colour', () => {
    const t = BUILTIN_THEMES.find((x) => x.id === 'dark')!
    expect(resolveAccent(t, { id: t.id, custom: [], accentHue: null })).toBe('app')
    expect(resolveAccent(t, { id: t.id, custom: [], accentHue: 100 })).toBe(100)
    expect(resolveAccent(t, { id: t.id, custom: [], accentHue: 100, accentSwatch: 'white' })).toBe('white')
  })
})
