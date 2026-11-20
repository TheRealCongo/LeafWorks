import { describe, expect, it } from 'vitest'
import type { ThemeDef } from '../../src/shared/api'
import { contrastRatio, type Rgb } from '../../src/renderer/features/theme/accent'
import {
  BUILTIN_THEMES,
  DEFAULT_THEME_ID,
  currentThemeId,
  THEME_TOKENS,
  duplicateTheme,
  findTheme,
  importTheme,
  missingTokens,
  themeFileText,
  themeVars,
  uniqueName,
  validateTheme
} from '../../src/renderer/features/theme/themes'

const lightTheme = BUILTIN_THEMES[0]
const darkTheme = BUILTIN_THEMES[1]
const hex = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb

// The first four are ported from RoadWorks tests/unit/theme/themes.test.ts (2.1.0), with Press's tokens.
describe('themes', () => {
  it('every builtin theme defines every token as hex', () => {
    for (const t of BUILTIN_THEMES) for (const k of THEME_TOKENS) expect(t.tokens[k], `${t.id}.${k}`).toMatch(/^#[0-9a-f]{6}$/i)
  })
  it('validateTheme fills missing and invalid tokens', () => {
    const t = validateTheme({ name: 'Mine', tokens: { bg: '#ff0000', fg: 'red' } })
    expect(t.tokens.bg).toBe('#ff0000')
    expect(t.tokens.fg).toBe(lightTheme.tokens.fg)
    expect(t.id).toMatch(/^custom-/)
  })
  it('validateTheme rejects junk', () => {
    expect(() => validateTheme(null)).toThrow(/isn't a LeafWorks theme/)
    expect(() => validateTheme([])).toThrow(/isn't a LeafWorks theme/)
    expect(() => validateTheme('theme')).toThrow(/isn't a LeafWorks theme/)
    expect(() => validateTheme({ tokens: {} })).toThrow(/name/)
    expect(() => validateTheme({ name: '   ' })).toThrow(/name/)
  })
  it('findTheme falls back to the default', () => {
    expect(findTheme('nope', []).id).toBe(DEFAULT_THEME_ID)
  })

  it('has the three Spine presets, Light first and default', () => {
    expect(BUILTIN_THEMES.map((t) => t.name)).toEqual(['Light', 'Dark', 'High contrast'])
    expect(DEFAULT_THEME_ID).toBe('light')
    expect(BUILTIN_THEMES.map((t) => [t.id, t.dark])).toEqual([
      ['light', false],
      ['dark', true],
      ['high-contrast', true]
    ])
  })

  it("keeps the spec's colours in each preset", () => {
    expect(lightTheme.tokens).toMatchObject({ bg: '#F4F6F8', surface: '#FFFFFF', card: '#F4F6F8', rule: '#DADFE4', fg: '#14171B', muted: '#555D66', dim: '#666E77', on: '#24764A', off: '#C9362B' })
    expect(darkTheme.tokens).toMatchObject({ bg: '#16181B', surface: '#1C1E21', card: '#24272B', rule: '#383C41', fg: '#E5E7E9', muted: '#A8AFB5', on: '#4CC27A', off: '#F0645A' })
    expect(BUILTIN_THEMES[2].tokens).toMatchObject({ bg: '#000000', surface: '#000000', card: '#0D0D0D', rule: '#FFFFFF', fg: '#FFFFFF', on: '#55FF88', off: '#FF5555' })
  })

  it('maps the theme ids earlier versions saved', () => {
    for (const old of ['console', 'midnight', 'od-green']) {
      expect(currentThemeId(old)).toBe('dark')
      expect(findTheme(old, []).id).toBe('dark')
    }
    expect(currentThemeId('paper')).toBe('light')
    expect(findTheme('paper', []).id).toBe('light')
    expect(currentThemeId('high-contrast')).toBe('high-contrast')
    expect(currentThemeId('custom-1')).toBe('custom-1')
    const mine = validateTheme({ id: 'console', name: 'Mine' })
    expect(findTheme('console', [mine]).name).toBe('Mine')
  })

  it('gives text and secondary text at least 4.5:1 on every surface of every preset', () => {
    for (const t of BUILTIN_THEMES) {
      for (const text of ['fg', 'muted'] as const) {
        for (const bg of ['bg', 'surface', 'card', 'field'] as const) {
          expect(contrastRatio(hex(t.tokens[text]), hex(t.tokens[bg])), `${t.id}: ${text} on ${bg}`).toBeGreaterThanOrEqual(4.5)
        }
      }
    }
  })

  it('fills every missing color from Light and drops unknown tokens and fields', () => {
    const t = validateTheme({ name: 'Bare', tokens: { bg: '#123456', sticky1: '#ffffff', fg: 42 }, extra: true })
    expect(Object.keys(t.tokens).sort()).toEqual([...THEME_TOKENS].sort())
    expect(t.tokens.bg).toBe('#123456')
    for (const k of THEME_TOKENS) if (k !== 'bg') expect(t.tokens[k]).toBe(lightTheme.tokens[k])
    expect(t).not.toHaveProperty('extra')
    expect(t.tokens).not.toHaveProperty('sticky1')
  })

  it('accepts 3- and 8-digit hex and rejects other color syntaxes', () => {
    const t = validateTheme({ name: 'Hex', tokens: { bg: '#abc', surface: '#11223344', card: 'rgb(1,2,3)', field: '#12345' } })
    expect(t.tokens.bg).toBe('#abc')
    expect(t.tokens.surface).toBe('#11223344')
    expect(t.tokens.card).toBe(lightTheme.tokens.card)
    expect(t.tokens.field).toBe(lightTheme.tokens.field)
  })

  it('fills a missing or invalid hue from Light, defaults to dark, and keeps the id and name', () => {
    expect(validateTheme({ name: 'A' }).hue).toBe(145)
    expect(validateTheme({ name: 'A', hue: 400 }).hue).toBe(145)
    expect(validateTheme({ name: 'A', hue: 12.5 }).hue).toBe(145)
    expect(validateTheme({ name: 'A', hue: 0 }).hue).toBe(0)
    expect(validateTheme({ name: 'A' }).dark).toBe(true)
    expect(validateTheme({ name: 'A', dark: false }).dark).toBe(false)
    const t = validateTheme({ id: 'custom-1', name: '  Mine  ' })
    expect(t.id).toBe('custom-1')
    expect(t.name).toBe('Mine')
  })

  it('keeps valid hairlines only', () => {
    expect(validateTheme({ name: 'A', hairlines: [0.1, 0.2, 0.3] }).hairlines).toEqual([0.1, 0.2, 0.3])
    expect(validateTheme({ name: 'A', hairlines: [0.1, 2, 0.3] })).not.toHaveProperty('hairlines')
    expect(validateTheme({ name: 'A', hairlines: [0.1] })).not.toHaveProperty('hairlines')
  })

  it('lists the tokens a file is missing', () => {
    expect(missingTokens({ name: 'A', tokens: { ...lightTheme.tokens } })).toEqual([])
    expect(missingTokens({ name: 'A', tokens: { ...lightTheme.tokens, fg: 'nope' } })).toEqual(['fg'])
    expect(missingTokens({ name: 'A' })).toEqual([...THEME_TOKENS])
    expect(missingTokens(null)).toEqual([...THEME_TOKENS])
  })

  it('round-trips a theme through its .presstheme.json text', () => {
    const t: ThemeDef = { id: 'custom-x', name: 'Night shift', dark: true, hue: 200, tokens: { ...lightTheme.tokens, bg: '#010203' }, hairlines: [0.1, 0.2, 0.3] }
    const text = themeFileText(t)
    expect(text.endsWith('}\n')).toBe(true)
    expect(text).toContain('\n  "name": "Night shift",')
    const parsed = JSON.parse(text)
    expect(parsed.format).toBe('press-theme')
    expect(parsed).not.toHaveProperty('id')
    const back = validateTheme(parsed)
    expect({ ...back, id: t.id }).toEqual(t)
  })

  it('duplicates into an editable copy with a unique name', () => {
    const a = duplicateTheme(lightTheme, [])
    expect(a.name).toBe('Light copy')
    expect(a.id).toMatch(/^custom-/)
    expect(BUILTIN_THEMES.some((t) => t.id === a.id)).toBe(false)
    expect(a.tokens).toEqual(lightTheme.tokens)
    expect(a.tokens).not.toBe(lightTheme.tokens)
    const b = duplicateTheme(lightTheme, [a])
    expect(b.name).toBe('Light copy 2')
    expect(b.id).not.toBe(a.id)
    const hc = duplicateTheme(BUILTIN_THEMES[2], [])
    expect(hc.hairlines).toEqual(BUILTIN_THEMES[2].hairlines)
  })

  it('imports with a fresh id and a name no theme has', () => {
    const mine = validateTheme({ id: 'custom-1', name: 'Mine' })
    const t = importTheme({ id: 'light', name: 'Light' }, [mine])
    expect(t.id).not.toBe('light')
    expect(t.name).toBe('Light 2')
    expect(importTheme({ id: 'custom-1', name: 'Mine' }, [mine]).name).toBe('Mine 2')
    expect(uniqueName('Fresh', BUILTIN_THEMES)).toBe('Fresh')
  })

  it('sets every token and the hairlines as CSS variables', () => {
    const v = themeVars(lightTheme)
    for (const k of THEME_TOKENS) expect(v[`--${k}`]).toBe(lightTheme.tokens[k])
    expect(v['--rule-soft']).toBe('rgba(20, 23, 27, 0.06)')
    expect(v['--frame']).toBe('rgba(20, 23, 27, 0.07)')
    expect(v['--outline']).toBe('rgba(20, 23, 27, 0.14)')
    expect(themeVars(BUILTIN_THEMES[2])['--frame']).toBe('rgba(255, 255, 255, 0.6)')
    expect(themeVars(validateTheme({ name: 'Short', tokens: { fg: '#fff' } }))['--outline']).toBe('rgba(255, 255, 255, 0.14)')
  })
})
