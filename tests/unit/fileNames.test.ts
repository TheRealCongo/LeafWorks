import { describe, expect, it } from 'vitest'
import { safeFileName } from '../../src/shared/fileNames'

describe('safeFileName', () => {
  it('drops the characters Windows forbids', () => {
    expect(safeFileName('a<b>c:d"e/f\\g|h?i*j')).toBe('abcdefghij')
    expect(safeFileName('tab\there')).toBe('tab here')
  })
  it('trims trailing dots and spaces', () => {
    expect(safeFileName('Night shift. . ')).toBe('Night shift')
    expect(safeFileName('  Name  ')).toBe('Name')
  })
  it('avoids reserved device names', () => {
    expect(safeFileName('CON')).toBe('_CON')
    expect(safeFileName('nul.theme')).toBe('_nul.theme')
    expect(safeFileName('Console')).toBe('Console')
  })
  it('falls back when nothing is left', () => {
    expect(safeFileName('???')).toBe('Untitled')
    expect(safeFileName('', 'Theme')).toBe('Theme')
  })
  it('keeps names short', () => {
    expect(safeFileName('x'.repeat(300))).toHaveLength(120)
  })
})
