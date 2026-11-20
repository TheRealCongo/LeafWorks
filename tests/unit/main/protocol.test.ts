import { describe, expect, it } from 'vitest'
import { shouldRegisterProtocol } from '../../../src/main/protocol'

describe('shouldRegisterProtocol', () => {
  it('registers leafworks:// only for the installed program', () => {
    expect(shouldRegisterProtocol(true, {})).toBe(true)
  })

  it('never from a development run', () => {
    expect(shouldRegisterProtocol(false, {})).toBe(false)
  })

  it('never from a test run, even of the installed program', () => {
    expect(shouldRegisterProtocol(true, { PRESS_TEST: '1' })).toBe(false)
    expect(shouldRegisterProtocol(false, { PRESS_TEST: '1' })).toBe(false)
  })
})
