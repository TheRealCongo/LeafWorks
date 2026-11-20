// Insert symbol's search and recent list, and Alt+X's reading of hex codes.
import { describe, expect, it } from 'vitest'
import { SYMBOLS, codeOf, hexBefore, recentSymbols, rememberSymbol, searchSymbols } from '@renderer/editor/symbols'

function memory(): Pick<Storage, 'getItem' | 'setItem'> {
  const m = new Map<string, string>()
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) }
}

describe('searchSymbols', () => {
  it('lists everything without a query, in order', () => {
    expect(searchSymbols('')).toEqual([...SYMBOLS])
  })

  it('puts the recent ones first, most recent first', () => {
    const r = searchSymbols('', ['→', '°']).map((s) => s.char)
    expect(r.slice(0, 2)).toEqual(['→', '°'])
    expect(r).toHaveLength(SYMBOLS.length)
  })

  it('finds by name, by any word of it, by the character and by its code', () => {
    expect(searchSymbols('degree')[0].char).toBe('°')
    expect(searchSymbols('arrow').map((s) => s.char)).toEqual(['←', '→', '↑', '↓', '↔'])
    expect(searchSymbols('right arrow').map((s) => s.char)).toEqual(['→', '↔'])
    expect(searchSymbols('€').map((s) => s.char)).toEqual(['€'])
    expect(searchSymbols('00b0').map((s) => s.char)).toEqual(['°'])
    expect(searchSymbols('U+00B0').map((s) => s.char)).toEqual(['°'])
    expect(searchSymbols('no such thing')).toEqual([])
  })

  it('ranks recent matches above the rest of the matches', () => {
    expect(searchSymbols('arrow', ['↓']).map((s) => s.char)[0]).toBe('↓')
  })

  it('shows a symbol with its code', () => {
    expect(codeOf('°')).toBe('U+00B0')
    expect(codeOf('€')).toBe('U+20AC')
  })

  it('has no duplicates', () => {
    expect(new Set(SYMBOLS.map((s) => s.char)).size).toBe(SYMBOLS.length)
  })
})

describe('recent symbols', () => {
  it('keeps the last eight, newest first, once each', () => {
    const store = memory()
    expect(recentSymbols(store)).toEqual([])
    for (const c of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'a']) rememberSymbol(c, store)
    expect(recentSymbols(store)).toEqual(['a', 'i', 'h', 'g', 'f', 'e', 'd', 'c'])
  })

  it('survives bad storage', () => {
    expect(recentSymbols({ getItem: () => '{not json' })).toEqual([])
    expect(recentSymbols({ getItem: () => '[1,"x"]' })).toEqual(['x'])
  })
})

describe('hexBefore (Alt+X)', () => {
  it('reads the code before the caret', () => {
    expect(hexBefore('a 00B0')).toEqual({ length: 4, char: '°' })
    expect(hexBefore('00b0')).toEqual({ length: 4, char: '°' })
    expect(hexBefore('20AC')).toEqual({ length: 4, char: '€' })
    expect(hexBefore('x e9')).toEqual({ length: 2, char: 'é' })
  })

  it('takes "U+" with it', () => {
    expect(hexBefore('cost U+20AC')).toEqual({ length: 6, char: '€' })
  })

  it('reaches characters beyond the first plane', () => {
    expect(hexBefore('1F600')).toEqual({ length: 5, char: '😀' })
  })

  it('gives up digits from the left until the number is a character', () => {
    // 0xFFFFFF is above U+10FFFF; FFFFF is not.
    expect(hexBefore('FFFFFF')).toEqual({ length: 5, char: String.fromCodePoint(0xfffff) })
    // D800 is half of a surrogate pair, so only 800 (U+0800) is left.
    expect(hexBefore('D800')).toEqual({ length: 3, char: String.fromCodePoint(0x800) })
  })

  it('does nothing when there is no code', () => {
    expect(hexBefore('')).toBeNull()
    expect(hexBefore('hello')).toBeNull()
    expect(hexBefore('a')).toBeNull()
    expect(hexBefore('0')).toBeNull()
    // Control codes are not characters to insert.
    expect(hexBefore('0a')).toBeNull()
    expect(hexBefore('1F')).toBeNull()
  })
})
