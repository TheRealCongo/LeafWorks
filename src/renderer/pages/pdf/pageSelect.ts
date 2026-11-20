// Which pages are selected after a page operation. Pure, so it can be tested without a window.

/** Page numbers (from 1) of the pages that were moved, once they have been put before page `before`. */
export function movedPositions(selected: number[], before: number): number[] {
  const pages = [...new Set(selected)].sort((a, b) => a - b)
  const below = pages.filter((p) => p < before).length
  const start = before - below
  return pages.map((_, i) => start + i)
}

/** The selection after pages are deleted: nothing, because the numbers no longer point at the same pages. */
export const afterDelete = (): number[] => []

/** The pages a range of thumbnails covers, for a Shift+click from `anchor` to `to`. */
export function rangeBetween(anchor: number, to: number): number[] {
  const lo = Math.min(anchor, to)
  const hi = Math.max(anchor, to)
  return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i)
}

/** Where a dragged page lands: before page `over`, or after it when the pointer is in its lower half. */
export function dropBefore(over: number, lowerHalf: boolean): number {
  return lowerHalf ? over + 1 : over
}

/** True when moving `pages` before `before` would leave them where they are. */
export function isNoMove(pages: number[], before: number): boolean {
  const sorted = [...new Set(pages)].sort((a, b) => a - b)
  if (sorted.length === 0) return true
  const contiguous = sorted.every((p, i) => i === 0 || p === sorted[i - 1] + 1)
  return contiguous && before >= sorted[0] && before <= sorted[sorted.length - 1] + 1
}
