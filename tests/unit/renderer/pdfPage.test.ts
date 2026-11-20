// The pure parts of the PDF page: page geometry, line merging, strokes, and the selection after page operations.
import { describe, expect, it } from 'vitest'
import { curvePath, mergeLineRects, pdfRectToPx, pxRectToPdf, rectFromCorners, smoothStroke, textBoxSize, type ViewportLike } from '../../../src/renderer/pages/pdf/geometry'
import { afterDelete, dropBefore, isNoMove, movedPositions, rangeBetween } from '../../../src/renderer/pages/pdf/pageSelect'

/** A viewport like pdf.js's for a 600 x 800 page at scale 2: y is flipped, as on the screen. */
const vp: ViewportLike = {
  convertToViewportPoint: (x, y) => [x * 2, (800 - y) * 2],
  convertToPdfPoint: (x, y) => [x / 2, 800 - y / 2]
}

describe('page geometry', () => {
  it('turns a PDF rectangle into pixels and back', () => {
    const px = pdfRectToPx(vp, { x: 50, y: 700, w: 100, h: 20 })
    expect(px).toEqual({ left: 100, top: 160, width: 200, height: 40 })
    expect(pxRectToPdf(vp, px)).toEqual({ x: 50, y: 700, w: 100, h: 20 })
  })

  it('gives the same rectangle whichever way the corners are dragged', () => {
    expect(rectFromCorners({ x: 90, y: 40 }, { x: 10, y: 10 })).toEqual({ left: 10, top: 10, width: 80, height: 30 })
  })

  it('joins the boxes of one line and keeps lines apart', () => {
    const lines = mergeLineRects([
      { left: 10, top: 10, width: 40, height: 12 },
      { left: 48, top: 10, width: 40, height: 12 }, // touches the first
      { left: 12, top: 30, width: 30, height: 12 }, // the next line
      { left: 20, top: 10, width: 0.2, height: 12 } // a sliver
    ])
    expect(lines).toEqual([
      { left: 10, top: 10, width: 78, height: 12 },
      { left: 12, top: 30, width: 30, height: 12 }
    ])
  })

  it('smooths a stroke without moving its ends and drops points that barely moved', () => {
    const raw = [
      { x: 0, y: 0 },
      { x: 0.2, y: 0 },
      { x: 10, y: 10 },
      { x: 20, y: 0 },
      { x: 30, y: 10 }
    ]
    const s = smoothStroke(raw)
    expect(s[0]).toEqual({ x: 0, y: 0 })
    expect(s[s.length - 1]).toEqual({ x: 30, y: 10 })
    expect(s.length).toBe(4)
    expect(smoothStroke([{ x: 1, y: 1 }])).toEqual([{ x: 1, y: 1 }])
  })

  it('writes a path through the points', () => {
    expect(curvePath([])).toBe('')
    expect(curvePath([{ x: 1, y: 2 }])).toContain('M 1 2')
    const d = curvePath([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 10 }])
    expect(d.startsWith('M 0 0')).toBe(true)
    expect(d).toContain('Q 10 0')
  })

  it('sizes a text box for its words', () => {
    const one = textBoxSize('Hi')
    const long = textBoxSize('This is a much longer piece of text that has to wrap onto several lines of the box')
    expect(one.h).toBeLessThan(long.h)
    expect(long.w).toBeLessThanOrEqual(220)
    expect(one.w).toBeGreaterThanOrEqual(60)
  })
})

describe('page selection after operations', () => {
  it('finds where moved pages end up', () => {
    expect(movedPositions([7], 1)).toEqual([1])
    expect(movedPositions([2, 3], 6)).toEqual([4, 5])
    expect(movedPositions([1, 4], 9)).toEqual([7, 8])
    expect(movedPositions([3, 3, 2], 1)).toEqual([1, 2])
  })

  it('knows a move that changes nothing', () => {
    expect(isNoMove([3], 3)).toBe(true)
    expect(isNoMove([3], 4)).toBe(true)
    expect(isNoMove([3, 4], 5)).toBe(true)
    expect(isNoMove([3], 5)).toBe(false)
    expect(isNoMove([2, 4], 3)).toBe(false)
    expect(isNoMove([], 1)).toBe(true)
  })

  it('drops before or after the page under the pointer', () => {
    expect(dropBefore(4, false)).toBe(4)
    expect(dropBefore(4, true)).toBe(5)
  })

  it('selects a range in either direction and clears after a delete', () => {
    expect(rangeBetween(2, 5)).toEqual([2, 3, 4, 5])
    expect(rangeBetween(5, 3)).toEqual([3, 4, 5])
    expect(afterDelete()).toEqual([])
  })
})
