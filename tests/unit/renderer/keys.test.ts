import { describe, expect, it } from 'vitest'
import { eventKey, matchKeys, typesText, type KeyLike } from '../../../src/renderer/ui/keys'

const ev = (key: string, code: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key,
  code,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...mods
})

describe('shortcuts', () => {
  it('matches Ctrl+K whatever the case of the letter', () => {
    expect(matchKeys('Ctrl+K', ev('k', 'KeyK', { ctrlKey: true }))).toBe(true)
    expect(matchKeys('Ctrl+K', ev('K', 'KeyK', { ctrlKey: true }))).toBe(true)
    expect(matchKeys('Ctrl+K', ev('k', 'KeyK'))).toBe(false)
    expect(matchKeys('Ctrl+K', ev('k', 'KeyK', { ctrlKey: true, shiftKey: true }))).toBe(false)
    expect(matchKeys('Ctrl+K', ev('k', 'KeyK', { ctrlKey: true, altKey: true }))).toBe(false)
  })

  it('matches Shift+1 by the key position, though it types "!"', () => {
    expect(matchKeys('Shift+1', ev('!', 'Digit1', { shiftKey: true }))).toBe(true)
    expect(matchKeys('Shift+5', ev('%', 'Digit5', { shiftKey: true }))).toBe(true)
    expect(matchKeys('Shift+1', ev('1', 'Digit1'))).toBe(false)
    expect(matchKeys('Shift+1', ev('@', 'Digit2', { shiftKey: true }))).toBe(false)
  })

  it('matches letters on non-Latin layouts by position', () => {
    expect(eventKey(ev('л', 'KeyK', { ctrlKey: true }))).toBe('K')
    expect(matchKeys('Ctrl+K', ev('л', 'KeyK', { ctrlKey: true }))).toBe(true)
  })

  it('matches ? by the character, whatever Shift it took', () => {
    expect(matchKeys('?', ev('?', 'Slash', { shiftKey: true }))).toBe(true)
    expect(matchKeys('?', ev('?', 'Minus'))).toBe(true)
    expect(matchKeys('?', ev('/', 'Slash'))).toBe(false)
    expect(matchKeys('?', ev('?', 'Slash', { ctrlKey: true, shiftKey: true }))).toBe(false)
  })

  it('matches named keys and three-part chords', () => {
    expect(matchKeys('F8', ev('F8', 'F8'))).toBe(true)
    expect(matchKeys('F8', ev('F8', 'F8', { shiftKey: true }))).toBe(false)
    expect(matchKeys('Ctrl+Enter', ev('Enter', 'Enter', { ctrlKey: true }))).toBe(true)
    expect(matchKeys('Ctrl+Shift+M', ev('M', 'KeyM', { ctrlKey: true, shiftKey: true }))).toBe(true)
    expect(matchKeys('Ctrl+Shift+M', ev('m', 'KeyM', { ctrlKey: true }))).toBe(false)
  })

  it('ignores the Windows key', () => {
    expect(matchKeys('Ctrl+K', ev('k', 'KeyK', { ctrlKey: true, metaKey: true }))).toBe(false)
  })

  it('knows which shortcuts would type into a text field', () => {
    expect(typesText('Shift+1')).toBe(true)
    expect(typesText('?')).toBe(true)
    expect(typesText('Ctrl+K')).toBe(false)
    expect(typesText('F8')).toBe(false)
    expect(typesText('Ctrl+Enter')).toBe(false)
  })
})
