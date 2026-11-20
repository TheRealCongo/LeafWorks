// Shapes shared by the PDF modules.

/**
 * A rectangle in PDF points, in the page's own coordinates: the origin is the bottom-left of the page, y grows
 * upward, and page rotation is not applied (the same space pdf.js reports text positions in).
 */
export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/**
 * Pages as the tools write them: "1-3,7", "7-" (to the end), "all", one number, or a list of numbers. Page
 * numbers start at 1.
 */
export type PageSpec = string | number | number[]

/** A rectangle to black out. `page` starts at 1. */
export interface RedactionMark {
  page: number
  rect: Rect
  reason?: string
}
