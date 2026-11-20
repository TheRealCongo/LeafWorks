import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import { createCloseGuard } from '../../../src/main/closeGuard'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function event(): { preventDefault: Mock<() => void> } {
  return { preventDefault: vi.fn<() => void>() }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('close handshake', () => {
  it('holds the first close back and asks the renderer once', () => {
    const ask = vi.fn()
    const close = vi.fn()
    const g = createCloseGuard(ask, close, 1000)
    const e1 = event()
    const e2 = event()
    g.onClose(e1)
    g.onClose(e2)
    expect(e1.preventDefault).toHaveBeenCalledOnce()
    expect(e2.preventDefault).toHaveBeenCalledOnce()
    expect(ask).toHaveBeenCalledOnce()
    expect(close).not.toHaveBeenCalled()
    g.allow(false)
  })

  it('closes for real when the renderer allows it, and then lets the close through', () => {
    const close = vi.fn()
    const g = createCloseGuard(vi.fn(), close, 1000)
    g.onClose(event())
    g.allow(true)
    expect(close).toHaveBeenCalledOnce()
    const again = event()
    g.onClose(again)
    expect(again.preventDefault).not.toHaveBeenCalled()
  })

  it('keeps the window open when the renderer says no, and asks again on the next close', () => {
    const ask = vi.fn()
    const close = vi.fn()
    const g = createCloseGuard(ask, close, 1000)
    g.onClose(event())
    g.allow(false)
    expect(close).not.toHaveBeenCalled()
    const e = event()
    g.onClose(e)
    expect(e.preventDefault).toHaveBeenCalledOnce()
    expect(ask).toHaveBeenCalledTimes(2)
    g.allow(false)
  })

  it('does not close on its own after a no, even once the time is up', async () => {
    const close = vi.fn()
    const g = createCloseGuard(vi.fn(), close, 30)
    g.onClose(event())
    g.allow(false)
    await sleep(120)
    expect(close).not.toHaveBeenCalled()
  })

  it('closes anyway when the renderer does not answer in time', async () => {
    const close = vi.fn()
    const g = createCloseGuard(vi.fn(), close, 30)
    g.onClose(event())
    expect(close).not.toHaveBeenCalled()
    await sleep(150)
    expect(close).toHaveBeenCalledOnce()
    const again = event()
    g.onClose(again)
    expect(again.preventDefault).not.toHaveBeenCalled()
  })

  it('waits 5 seconds by default', () => {
    vi.useFakeTimers()
    const close = vi.fn()
    const g = createCloseGuard(vi.fn(), close)
    g.onClose(event())
    vi.advanceTimersByTime(4999)
    expect(close).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2)
    expect(close).toHaveBeenCalledOnce()
  })

  it('an answer in time cancels the timeout', async () => {
    const close = vi.fn()
    const g = createCloseGuard(vi.fn(), close, 40)
    g.onClose(event())
    g.allow(true)
    await sleep(150)
    expect(close).toHaveBeenCalledOnce()
  })

  it('allowing with no request pending closes the window', () => {
    const close = vi.fn()
    createCloseGuard(vi.fn(), close, 1000).allow(true)
    expect(close).toHaveBeenCalledOnce()
  })
})
