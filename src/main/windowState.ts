import type { WindowState } from '@shared/api'

export const MIN_WIDTH = 1100
export const MIN_HEIGHT = 700
const DEFAULT_WIDTH = 1440
const DEFAULT_HEIGHT = 900
/** How much of the saved window must still be on a screen to reopen it there: enough to grab its title bar. */
const VISIBLE_W = 120
const VISIBLE_H = 40

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Where the main window opens: the saved size (never below the minimum) and the saved place, unless that place
 * is no longer on any screen (a monitor was unplugged), in which case Windows centres it.
 */
export function initialBounds(saved: WindowState | null, workAreas: Rect[]): WindowState {
  const width = Math.max(MIN_WIDTH, saved?.width ?? DEFAULT_WIDTH)
  const height = Math.max(MIN_HEIGHT, saved?.height ?? DEFAULT_HEIGHT)
  const out: WindowState = { width, height, maximized: saved?.maximized ?? false }
  if (saved?.x === undefined || saved.y === undefined) return out
  const { x, y } = saved
  const onScreen = workAreas.some((a) => {
    const w = Math.min(x + width, a.x + a.width) - Math.max(x, a.x)
    const h = Math.min(y + height, a.y + a.height) - Math.max(y, a.y)
    return w >= VISIBLE_W && h >= VISIBLE_H
  })
  return onScreen ? { ...out, x, y } : out
}
