// The close handshake, without Electron so that tests can load it. fileIpc.ts wires it to the main window.

/** How long the renderer has to answer a close request before the window closes anyway (it may have crashed). */
export const CLOSE_ANSWER_MS = 5000

export interface CloseGuard {
  /** The window's `close` event: lets it through, or holds it back and asks the renderer. */
  onClose(e: { preventDefault(): void }): void
  /** The renderer's answer: true closes the window, false keeps it open. */
  allow(ok: boolean): void
}

/**
 * The first close is held back and `ask` tells the renderer, which answers with `allow`. With no answer within
 * `timeoutMs` the window closes anyway. A second close while waiting changes nothing.
 */
export function createCloseGuard(ask: () => void, close: () => void, timeoutMs = CLOSE_ANSWER_MS): CloseGuard {
  let allowed = false
  let waiting: ReturnType<typeof setTimeout> | null = null
  return {
    onClose(e) {
      if (allowed) return
      e.preventDefault()
      if (waiting) return
      waiting = setTimeout(() => {
        waiting = null
        allowed = true
        close()
      }, timeoutMs)
      ask()
    },
    allow(ok) {
      if (waiting) clearTimeout(waiting)
      waiting = null
      allowed = ok
      if (ok) close()
    }
  }
}
