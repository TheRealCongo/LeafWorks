import { afterEach, describe, expect, it } from 'vitest'
import { exportStyle } from '@shared/exportRequest'
import { allStyles, BUILTIN_STYLES, getUserStyles, isBuiltinStyle, PAPER_STYLE, setUserStyles, styleForDoc, validateStyle } from '@shared/styles/manifest'
import { parseTg } from '@shared/tg/parse'

const user = (id: string, name = id) => validateStyle({ format: 'press-style', version: 1, id, name })
const doc = (style: string) => parseTg(`---\ntitle: T\nstyle: ${style}\n---\n\nBody.\n`)

afterEach(() => setUserStyles([]))

describe('user styles in the style registry', () => {
  it('starts with none: every style is a built-in one', () => {
    expect(getUserStyles()).toEqual([])
    expect(allStyles().map((s) => s.id)).toEqual(BUILTIN_STYLES.map((s) => s.id))
  })

  it('lists the user styles after the built-in ones', () => {
    setUserStyles([user('act-paper', 'ACT Paper')])
    expect(allStyles().map((s) => s.id)).toEqual([...BUILTIN_STYLES.map((s) => s.id), 'act-paper'])
    expect(isBuiltinStyle('act-paper')).toBe(false)
    expect(isBuiltinStyle('paper')).toBe(true)
  })

  it('never lets a user style replace a built-in one, and keeps the first of two with one id', () => {
    setUserStyles([user('paper', 'Not Paper'), user('mine', 'First'), user('mine', 'Second')])
    expect(getUserStyles().map((s) => s.name)).toEqual(['First'])
    expect(styleForDoc(doc('paper'))).toBe(PAPER_STYLE)
  })

  it('gives a document the user style its style key names, and Paper for an id nobody has', () => {
    const mine = user('act-paper', 'ACT Paper')
    setUserStyles([mine])
    expect(styleForDoc(doc('act-paper'))).toBe(mine)
    expect(styleForDoc(doc('bifrost-paper'))).toBe(PAPER_STYLE)
    setUserStyles([])
    expect(styleForDoc(doc('act-paper'))).toBe(PAPER_STYLE)
  })

  it('exports with a user style asked for by id, and names the user styles when the id is unknown', () => {
    setUserStyles([user('act-paper')])
    expect(exportStyle(doc('paper'), 'act-paper').id).toBe('act-paper')
    expect(() => exportStyle(doc('paper'), 'nope')).toThrow(/The styles are guide, paper, opord, training-guide, memo, act-paper\./)
  })
})
