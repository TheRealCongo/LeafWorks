import { describe, expect, it } from 'vitest'
import { diffPixels, paintDiff, type Pixels } from '@shared/pdf/pixelDiff'

/** A white picture with black boxes. */
function pic(width: number, height: number, black: [number, number, number, number][] = [], grey = 0): Pixels {
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  for (const [bx, by, bw, bh] of black)
    for (let y = by; y < by + bh; y++)
      for (let x = bx; x < bx + bw; x++) data.set([grey, grey, grey, 255], (y * width + x) * 4)
  return { width, height, data }
}

describe('diffPixels', () => {
  it('finds nothing between the same pictures, and ignores small shade changes', () => {
    expect(diffPixels(pic(20, 10, [[2, 2, 3, 3]]), pic(20, 10, [[2, 2, 3, 3]])).changed).toBe(0)
    expect(diffPixels(pic(20, 10, [[2, 2, 3, 3]], 0), pic(20, 10, [[2, 2, 3, 3]], 30)).changed).toBe(0)
  })

  it('marks the pixels that differ and the box round them', () => {
    const d = diffPixels(pic(20, 10, [[2, 2, 3, 3]]), pic(20, 10, [[2, 2, 3, 3], [10, 4, 4, 2]]))
    expect(d.changed).toBe(8)
    expect(d.box).toEqual({ x: 10, y: 4, w: 4, h: 2 })
    expect(d.share).toBeCloseTo(8 / 200)
    expect(d.mask[4 * 20 + 10]).toBe(1)
  })

  it('counts a larger page only where something is drawn beyond the smaller one', () => {
    expect(diffPixels(pic(10, 10), pic(12, 10)).changed).toBe(0)
    const d = diffPixels(pic(10, 10), pic(12, 10, [[11, 0, 1, 2]]))
    expect(d.changed).toBe(2)
    expect([d.width, d.height]).toEqual([12, 10])
  })

  it('paints the later page faded with the changes in red', () => {
    const later = pic(4, 1, [[0, 0, 1, 1]])
    const d = diffPixels(pic(4, 1), later)
    const out = paintDiff(later, d)
    expect([...out.slice(0, 4)]).toEqual([220, 30, 40, 255])
    expect([...out.slice(4, 8)]).toEqual([255, 255, 255, 255])
  })
})
