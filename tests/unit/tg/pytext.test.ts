import { describe, expect, it } from 'vitest'
import { asciiDigits, isPySpace, lstripIndex, pyFloat, pyInt, pyLstrip, pySplit, pyStrip, rstripIndex } from '@shared/tg/pytext'

describe('Python string semantics', () => {
  it('strips what Python strips, not what JavaScript trims', () => {
    expect(pyStrip(' \t a b \r\n')).toBe('a b')
    expect(pyStrip('\x1c\x1fa\x85')).toBe('a') // Python whitespace that JS trim keeps
    expect(pyStrip('\ufeffa')).toBe('\ufeffa') // a BOM JS trim would drop
    expect(pyStrip('\u00a0a\u3000')).toBe('a')
    expect(pyStrip('   ')).toBe('')
    expect(pyLstrip('  a  ')).toBe('a  ')
    expect(lstripIndex('  a')).toBe(2)
    expect(rstripIndex('a  ')).toBe(1)
    expect(isPySpace(0x2028)).toBe(true)
    expect(isPySpace(0xfeff)).toBe(false)
  })

  it('splits on runs of whitespace', () => {
    expect(pySplit('  14 12\t74  ')).toEqual(['14', '12', '74'])
    expect(pySplit('')).toEqual([])
  })

  it('reads Unicode digits as int() and float() do', () => {
    expect(asciiDigits('٣٤')).toBe('34')
    expect(asciiDigits('𝟗')).toBe('9')
    expect(pyInt('١٢')).toBe(12)
    expect(pyFloat('14.5')).toBe(14.5)
    expect(pyFloat('1.')).toBe(1)
    expect(pyFloat('.5')).toBe(0.5)
    expect(pyFloat('.')).toBeNaN()
    expect(pyFloat('1.2.3')).toBeNaN()
  })
})
