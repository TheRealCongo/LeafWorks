import { describe, expect, it } from 'vitest'
import { speechChunks } from '@shared/speech'

describe('speechChunks', () => {
  it('keeps sentences together and splits only between them, or between words when one is too long', () => {
    expect(speechChunks('One. Two? Three!', 10)).toEqual(['One. Two?', 'Three!'])
    expect(speechChunks('Short.')).toEqual(['Short.'])
    expect(speechChunks('')).toEqual([])
    const long = 'word '.repeat(100).trim()
    const parts = speechChunks(long, 50)
    expect(parts.every((p) => p.length <= 50)).toBe(true)
    expect(parts.join(' ')).toBe(long)
  })
})
