// Visual compare: two pictures of a page (RGBA), and which pixels differ. Used by Compare PDFs' "Look" mode for
// changes the words don't show (pictures, lines, colour, layout). A small difference in a channel is ignored, so
// the soft edges of the same text drawn twice don't count.

export interface Pixels {
  width: number
  height: number
  /** RGBA, 4 bytes a pixel, rows from the top. */
  data: Uint8Array | Uint8ClampedArray
}

export interface PixelDiff {
  /** The size of both pictures together (the larger of each side). */
  width: number
  height: number
  /** 1 where the pixel differs. */
  mask: Uint8Array
  changed: number
  /** Changed pixels as a share of the picture, 0 to 1. */
  share: number
  /** The box round every change, in pixels, or null when nothing changed. */
  box: { x: number; y: number; w: number; h: number } | null
}

const nearWhite = (d: Pixels['data'], i: number, tol: number): boolean => d[i] >= 255 - tol && d[i + 1] >= 255 - tol && d[i + 2] >= 255 - tol

export function diffPixels(a: Pixels, b: Pixels, tolerance = 48): PixelDiff {
  const width = Math.max(a.width, b.width)
  const height = Math.max(a.height, b.height)
  const mask = new Uint8Array(width * height)
  let changed = 0
  let [x0, y0, x1, y1] = [width, height, -1, -1]
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inA = x < a.width && y < a.height
      const inB = x < b.width && y < b.height
      const ia = (y * a.width + x) * 4
      const ib = (y * b.width + x) * 4
      let diff: boolean
      // Where only one picture reaches, it counts only if something is drawn there.
      if (inA && inB) diff = Math.abs(a.data[ia] - b.data[ib]) > tolerance || Math.abs(a.data[ia + 1] - b.data[ib + 1]) > tolerance || Math.abs(a.data[ia + 2] - b.data[ib + 2]) > tolerance
      else diff = inA ? !nearWhite(a.data, ia, tolerance) : !nearWhite(b.data, ib, tolerance)
      if (!diff) continue
      mask[y * width + x] = 1
      changed++
      if (x < x0) x0 = x
      if (y < y0) y0 = y
      if (x > x1) x1 = x
      if (y > y1) y1 = y
    }
  }
  return { width, height, mask, changed, share: width * height ? changed / (width * height) : 0, box: changed ? { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } : null }
}

/** The later page, faded, with what changed in red: an RGBA picture the size of the diff. */
export function paintDiff(later: Pixels, d: PixelDiff): Uint8ClampedArray {
  const out = new Uint8ClampedArray(d.width * d.height * 4)
  for (let y = 0; y < d.height; y++) {
    for (let x = 0; x < d.width; x++) {
      const o = (y * d.width + x) * 4
      if (d.mask[y * d.width + x]) {
        out.set([220, 30, 40, 255], o)
        continue
      }
      const inside = x < later.width && y < later.height
      const i = (y * later.width + x) * 4
      for (let c = 0; c < 3; c++) out[o + c] = inside ? 255 - (255 - later.data[i + c]) * 0.35 : 255
      out[o + 3] = 255
    }
  }
  return out
}
