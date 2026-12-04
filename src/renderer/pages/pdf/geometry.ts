// Where things are on a page. A PDF rectangle is in page points from the bottom-left of the page (see
// src/shared/pdf/types.ts); the screen is in CSS pixels from the top-left of the drawn page. pdf.js's PageViewport
// converts points between the two, scale and page turn included. These helpers do the rectangles and the line
// merging, with no DOM, so tests can run them with a fake viewport.
import type { ShapeKind } from '@shared/pdf/annotate'
import type { Rect } from '@shared/pdf/types'

/** The part of pdf.js's PageViewport that is used here. */
export interface ViewportLike {
  convertToViewportPoint(x: number, y: number): number[]
  convertToPdfPoint(x: number, y: number): number[]
}

/** A rectangle on the screen, in CSS pixels from the page's top-left. */
export interface PxRect {
  left: number
  top: number
  width: number
  height: number
}

/** A PDF rectangle as pixels on the drawn page. */
export function pdfRectToPx(vp: ViewportLike, r: Rect): PxRect {
  const [x0, y0] = vp.convertToViewportPoint(r.x, r.y)
  const [x1, y1] = vp.convertToViewportPoint(r.x + r.w, r.y + r.h)
  return { left: Math.min(x0, x1), top: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) }
}

/** Pixels on the drawn page as a PDF rectangle. */
export function pxRectToPdf(vp: ViewportLike, p: PxRect): Rect {
  const [x0, y0] = vp.convertToPdfPoint(p.left, p.top)
  const [x1, y1] = vp.convertToPdfPoint(p.left + p.width, p.top + p.height)
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) }
}

export function pxPointToPdf(vp: ViewportLike, x: number, y: number): { x: number; y: number } {
  const [px, py] = vp.convertToPdfPoint(x, y)
  return { x: px, y: py }
}

/**
 * The boxes of a text selection, one per line. A selection reports a box for every piece of text, nested ones
 * included; boxes on one line that touch or overlap become one box. Boxes thinner than 1 pixel are dropped.
 */
export function mergeLineRects(rects: PxRect[]): PxRect[] {
  const boxes = rects.filter((r) => r.width >= 1 && r.height >= 1).sort((a, b) => a.top - b.top || a.left - b.left)
  const out: PxRect[] = []
  for (const r of boxes) {
    const mid = r.top + r.height / 2
    const line = out.find((o) => mid > o.top && mid < o.top + o.height && r.left <= o.left + o.width + 2 && r.left + r.width >= o.left - 2)
    if (!line) {
      out.push({ ...r })
      continue
    }
    const right = Math.max(line.left + line.width, r.left + r.width)
    const bottom = Math.max(line.top + line.height, r.top + r.height)
    line.left = Math.min(line.left, r.left)
    line.top = Math.min(line.top, r.top)
    line.width = right - line.left
    line.height = bottom - line.top
  }
  return out
}

/**
 * A freehand stroke made smoother: points closer than `minGap` to the last kept one are dropped (a still pen makes
 * hundreds), then each point is averaged with its neighbours, with the two ends held where they are.
 */
export function smoothStroke(points: { x: number; y: number }[], minGap = 1.5): { x: number; y: number }[] {
  if (points.length < 3) return points.map((p) => ({ ...p }))
  const kept = [points[0]]
  for (let i = 1; i < points.length - 1; i++) {
    const last = kept[kept.length - 1]
    if (Math.hypot(points[i].x - last.x, points[i].y - last.y) >= minGap) kept.push(points[i])
  }
  kept.push(points[points.length - 1])
  if (kept.length < 3) return kept.map((p) => ({ ...p }))
  return kept.map((p, i) => {
    if (i === 0 || i === kept.length - 1) return { ...p }
    return { x: (kept[i - 1].x + 2 * p.x + kept[i + 1].x) / 4, y: (kept[i - 1].y + 2 * p.y + kept[i + 1].y) / 4 }
  })
}

/** A smooth SVG or canvas path through the points: quadratic curves between the mid-points. */
export function curvePath(points: { x: number; y: number }[]): string {
  if (points.length === 0) return ''
  if (points.length === 1) return `M ${points[0].x} ${points[0].y} l 0.01 0`
  let d = `M ${points[0].x} ${points[0].y}`
  for (let i = 1; i < points.length - 1; i++) {
    const mx = (points[i].x + points[i + 1].x) / 2
    const my = (points[i].y + points[i + 1].y) / 2
    d += ` Q ${points[i].x} ${points[i].y} ${mx} ${my}`
  }
  const last = points[points.length - 1]
  return `${d} L ${last.x} ${last.y}`
}

/** A rectangle from two corners, whichever way the pointer was dragged. */
export function rectFromCorners(a: { x: number; y: number }, b: { x: number; y: number }): PxRect {
  return { left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
}

/**
 * An SVG path for a shape between two points on the drawn page, the way the saved file draws it
 * (src/shared/pdf/annotate.ts): a box shape sits inside its corners by half the line, an arrow has two strokes back
 * from `b`. `width` is the line in points and `scale` the pixels per point.
 */
export function shapePath(kind: ShapeKind, a: { x: number; y: number }, b: { x: number; y: number }, width: number, scale: number): string {
  const f = (n: number): string => n.toFixed(2)
  if (kind === 'line' || kind === 'arrow') {
    let d = `M ${f(a.x)} ${f(a.y)} L ${f(b.x)} ${f(b.y)}`
    if (kind === 'arrow') {
      const ang = Math.atan2(b.y - a.y, b.x - a.x)
      const len = (width * 4 + 6) * scale
      for (const turn of [Math.PI - Math.PI / 6, Math.PI + Math.PI / 6]) d += ` M ${f(b.x)} ${f(b.y)} L ${f(b.x + len * Math.cos(ang + turn))} ${f(b.y + len * Math.sin(ang + turn))}`
    }
    return d
  }
  const half = (width * scale) / 2
  const x0 = Math.min(a.x, b.x) + half
  const y0 = Math.min(a.y, b.y) + half
  const x1 = Math.max(x0, Math.max(a.x, b.x) - half)
  const y1 = Math.max(y0, Math.max(a.y, b.y) - half)
  if (kind === 'circle') {
    const [cx, cy, rx, ry] = [(x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2]
    return `M ${f(cx - rx)} ${f(cy)} A ${f(rx)} ${f(ry)} 0 1 0 ${f(cx + rx)} ${f(cy)} A ${f(rx)} ${f(ry)} 0 1 0 ${f(cx - rx)} ${f(cy)} Z`
  }
  if (kind === 'cloud') {
    // Bumps along each side, going round the box; the outward side is the same rule as the file's (y is flipped
    // here, and so is the way round).
    const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
    let d = `M ${f(x0)} ${f(y0)}`
    for (let s = 0; s < 4; s++) {
      const [sx, sy] = corners[s]
      const [ex, ey] = corners[(s + 1) % 4]
      const n = Math.max(1, Math.round(Math.hypot(ex - sx, ey - sy) / (14 * scale)))
      const [dx, dy] = [(ex - sx) / n, (ey - sy) / n]
      const step = Math.hypot(dx, dy) || 1
      const [ox, oy] = [dy / step, -dx / step]
      const bulge = step * 0.66
      for (let i = 0; i < n; i++) {
        const [px, py] = [sx + dx * i, sy + dy * i]
        d += ` C ${f(px + ox * bulge)} ${f(py + oy * bulge)} ${f(px + dx + ox * bulge)} ${f(py + dy + oy * bulge)} ${f(px + dx)} ${f(py + dy)}`
      }
    }
    return `${d} Z`
  }
  return `M ${f(x0)} ${f(y0)} H ${f(x1)} V ${f(y1)} H ${f(x0)} Z`
}

/** The size in points of a text box for `text` at 12 pt Helvetica no wider than `maxWidth`, by an average width of 0.5 em. */
export function textBoxSize(text: string, maxWidth = 220, size = 12): { w: number; h: number } {
  const per = size * 0.52
  const perLine = Math.max(8, Math.floor((maxWidth - 4) / per))
  let lines = 0
  let widest = 0
  for (const para of text.split('\n')) {
    let line = 0
    let count = 0
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const need = line === 0 ? word.length : line + 1 + word.length
      if (need > perLine && line > 0) {
        widest = Math.max(widest, line)
        count++
        line = word.length
      } else line = need
    }
    widest = Math.max(widest, line)
    lines += count + 1
  }
  return { w: Math.min(maxWidth, Math.max(60, widest * per + 8)), h: Math.max(size + 6, lines * (size + 2) + 4) }
}
