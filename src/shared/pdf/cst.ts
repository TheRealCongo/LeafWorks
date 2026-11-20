// CST colours on a PDF's highlights. CST is the method of Condense, Simplify, Translate: the highlighter has four
// colours that say what becomes of the text under them when the PDF is converted to a document.
//
//   yellow  Cut        left out of the document
//   blue    Full       kept as it is
//   red     Tighter    kept, with a review comment to condense it harder
//   green   Own guide  moved into its own draft; the main draft says where to find it
//
// This file reads the highlights from a PDF, works out which colour covers most of each block of a draft, and
// splits the blocks by colour. Pure apart from the pdf.js read in readCstMarks.

import { withPdfJs, type OpenOptions } from './pdfjs'
import { span, type TextItem } from './text'
import type { Rect } from './types'

export type CstColor = 'yellow' | 'blue' | 'red' | 'green'

/** The legend the highlighter shows, in the order the colours are offered. */
export const CST_LEGEND: readonly { color: CstColor; name: string; meaning: string }[] = [
  { color: 'yellow', name: 'Cut', meaning: 'Leave out when converting to a document' },
  { color: 'blue', name: 'Full', meaning: 'Keep with the full treatment' },
  { color: 'red', name: 'Tighter', meaning: 'Keep, and condense harder' },
  { color: 'green', name: 'Own guide', meaning: 'Move into its own draft' }
]

/** The review comment a red block gets. */
export const CST_RED_COMMENT = 'CST: condense harder'

/** The legend entry for a highlighter colour name, or undefined for a colour that is not one of the four. */
export const cstEntry = (colour: string): (typeof CST_LEGEND)[number] | undefined => CST_LEGEND.find((e) => e.color === colour)

// ---------------------------------------------------------------- colours

/**
 * Which CST colour a highlight's RGB (each 0 to 1) is, or null when it is none of them (pink, orange, grey...).
 * Other readers write their own yellows and greens, so the colour is told by its hue: yellow 40 to 70 degrees,
 * green 85 to 165, blue 185 to 265, red around 0. Pale and dark colours still count while they have some colour.
 */
export function cstColorOf(rgb: readonly number[] | null | undefined): CstColor | null {
  if (!rgb || rgb.length < 3) return null
  const [r, g, b] = rgb
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  if (max < 0.35 || d / max < 0.25) return null
  let h = 0
  if (max === r) h = 60 * (((g - b) / d + 6) % 6)
  else if (max === g) h = 60 * ((b - r) / d + 2)
  else h = 60 * ((r - g) / d + 4)
  if (h < 12 || h >= 350) return 'red'
  if (h >= 40 && h < 70) return 'yellow'
  if (h >= 85 && h < 165) return 'green'
  if (h >= 185 && h < 265) return 'blue'
  return null
}

// ---------------------------------------------------------------- reading the highlights

/** The boxes of one highlight, in the points of TextItem, with the CST colour it has. */
export interface CstMark {
  /** From 1. */
  page: number
  color: CstColor
  rects: Rect[]
}

type Num = number | { x: number; y: number }
interface AnnotationLike {
  subtype?: string
  color?: ArrayLike<number> | null
  quadPoints?: ArrayLike<Num> | ArrayLike<ArrayLike<Num>> | null
  rect?: ArrayLike<number> | null
}

/** The numbers of a quadPoints value, however pdf.js shaped it: flat, in groups, or as points. */
function flatten(q: AnnotationLike['quadPoints']): number[] {
  const out: number[] = []
  const walk = (v: unknown): void => {
    if (typeof v === 'number') out.push(v)
    else if (v && typeof v === 'object' && 'x' in v && 'y' in v) out.push((v as { x: number }).x, (v as { y: number }).y)
    else if (v && typeof v === 'object' && 'length' in v) for (let i = 0; i < (v as ArrayLike<unknown>).length; i++) walk((v as ArrayLike<unknown>)[i])
  }
  walk(q)
  return out
}

/** The boxes in a flat list of quads (8 numbers each). */
export function quadBoxes(q: readonly number[]): Rect[] {
  const out: Rect[] = []
  for (let i = 0; i + 7 < q.length; i += 8) {
    const xs = [q[i], q[i + 2], q[i + 4], q[i + 6]]
    const ys = [q[i + 1], q[i + 3], q[i + 5], q[i + 7]]
    const x = Math.min(...xs)
    const y = Math.min(...ys)
    out.push({ x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y })
  }
  return out
}

/** The CST highlights of a PDF, in the order the file lists them (a later one is drawn over an earlier one). */
export async function readCstMarks(bytes: Uint8Array, opts: OpenOptions = {}): Promise<CstMark[]> {
  return withPdfJs(bytes, opts, async (doc) => {
    const out: CstMark[] = []
    for (let n = 1; n <= doc.numPages; n++) {
      let page
      try {
        page = await doc.getPage(n)
      } catch {
        continue // one damaged page shouldn't stop the others
      }
      try {
        for (const a of (await page.getAnnotations()) as AnnotationLike[]) {
          if (a.subtype !== 'Highlight') continue
          const color = cstColorOf(a.color ? Array.from(a.color, (c) => c / 255) : null)
          if (!color) continue
          let rects = quadBoxes(flatten(a.quadPoints))
          if (!rects.length && a.rect && a.rect.length >= 4) {
            const [x0, y0, x1, y1] = Array.from(a.rect)
            rects = [{ x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) }]
          }
          if (rects.length) out.push({ page: n, color, rects })
        }
      } catch {
        // A page whose annotations can't be read is converted without colours.
      } finally {
        page.cleanup()
      }
    }
    return out
  })
}

// ---------------------------------------------------------------- how much of some text a colour covers

/** How many letters (spaces don't count) some text has, and how many of them lie under each colour. */
export interface Cover {
  chars: number
  by: Record<CstColor, number>
}

const emptyCover = (): Cover => ({ chars: 0, by: { yellow: 0, blue: 0, red: 0, green: 0 } })

/** The sum of two covers. Neither is changed. Undefined when both are. */
export function addCovers(a: Cover | undefined, b: Cover | undefined): Cover | undefined {
  if (!a && !b) return undefined
  const out = emptyCover()
  for (const c of [a, b]) {
    if (!c) continue
    out.chars += c.chars
    for (const k of Object.keys(out.by) as CstColor[]) out.by[k] += c.by[k]
  }
  return out
}

/**
 * The cover of some runs of text on one page by that page's marks. A letter is under a mark when the middle of
 * the letter is inside one of its boxes; when two marks lie over a letter, the later one counts.
 */
export function coverOf(items: readonly TextItem[], marks: readonly CstMark[]): Cover {
  const out = emptyCover()
  for (const it of items) {
    const cy = it.y + it.size * 0.3
    for (let i = 0; i < it.str.length; i++) {
      if (/\s/.test(it.str[i])) continue
      out.chars++
      if (!marks.length) continue
      const { x0, x1 } = span(it, i, i)
      const cx = (x0 + x1) / 2
      let hit: CstColor | null = null
      for (const m of marks) if (m.rects.some((r) => cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h)) hit = m.color
      if (hit) out.by[hit]++
    }
  }
  return out
}

/** Colours that win a tie, first. Cutting loses, because it is the one that throws text away. */
const PRIORITY: CstColor[] = ['red', 'green', 'blue', 'yellow']

/**
 * The colour that covers most of a block's text: the one with the most letters under it, and only when it covers
 * at least half of the block. Null for a block with no such colour (or no letters).
 */
export function cstOf(c: Cover | undefined): CstColor | null {
  if (!c || c.chars === 0) return null
  let best: CstColor | null = null
  for (const k of PRIORITY) if (c.by[k] > 0 && (best === null || c.by[k] > c.by[best])) best = k
  return best !== null && c.by[best] * 2 >= c.chars ? best : null
}

// ---------------------------------------------------------------- splitting a draft by colour

/** One block of a draft, with the CST cover of its text. */
export interface CstBlock {
  /** The Markdown of the block. */
  text: string
  /** True for a list item; list items that were next to each other join into one list when written. */
  bullet: boolean
  /** The block's place in the draft before anything was left out or moved; set when the draft is complete. */
  at: number
  cover?: Cover
  /** The heading's title, for a heading block. */
  title?: string
  /** A block with no text of its own (a figure's check comment): it goes with the blocks around it. */
  neutral?: boolean
}

export interface CstSplit {
  /** The main draft's blocks: yellow ones gone, each run of green ones replaced by a pointer. */
  main: CstBlock[]
  /** Each run of green blocks, as a draft of its own. */
  drafts: { title: string; blocks: CstBlock[] }[]
  /** The plain text of the start of every red block kept in `main`, in order. */
  reds: string[]
  /** How many blocks were cut. */
  cut: number
}

/** A block's text without Markdown, as the editor quotes it: no marks, no list dash, no paragraph number. */
export function plainOf(b: CstBlock): string {
  if (b.title !== undefined) return b.title.replace(/\s+/g, ' ').trim()
  return b.text
    .split('\n')[0]
    .replace(/^\s*-\s+/, '')
    .replace(/^(?:[PI]|\d+|[A-Z])-\d+\.\s+/, '')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** A draft's title when no heading names it: the first words of the run. */
function titleFromText(b: CstBlock | undefined): string {
  const words = (b ? plainOf(b) : '').replace(/<!--.*?-->/g, '').split(' ').filter(Boolean)
  let out = ''
  for (const w of words) {
    if ((out + ' ' + w).trim().length > 60) break
    out = (out + ' ' + w).trim()
  }
  return out.replace(/[.,;:\s]+$/, '')
}

/** The colour each block gets: its own, or for a block with no text of its own the colour around it. */
function colours(blocks: readonly CstBlock[]): (CstColor | null)[] {
  const own = blocks.map((b) => (b.neutral ? null : cstOf(b.cover)))
  const out = [...own]
  blocks.forEach((b, i) => {
    if (!b.neutral) return
    let before: CstColor | null = null
    for (let k = i - 1; k >= 0; k--) if (!blocks[k].neutral) { before = own[k]; break }
    let after: CstColor | null = null
    for (let k = i + 1; k < blocks.length; k++) if (!blocks[k].neutral) { after = own[k]; break }
    out[i] = before !== null && before === after ? before : null
  })
  return out
}

/**
 * Splits a draft's blocks by colour. Yellow blocks are dropped. Each run of green blocks next to each other
 * becomes a draft titled from its first heading (or its first words), and a "See <title>." paragraph takes its
 * place. Red blocks stay and are listed in `reds` so they can be commented. Blue and uncoloured blocks stay.
 */
export function splitByColour(blocks: readonly CstBlock[], docTitle = ''): CstSplit {
  const kinds = colours(blocks)
  const main: CstBlock[] = []
  const drafts: CstSplit['drafts'] = []
  const reds: string[] = []
  let cut = 0
  let run: CstBlock[] = []
  const closeRun = (): void => {
    if (!run.length) return
    const title = run.find((b) => b.title)?.title?.replace(/\s+/g, ' ').trim() || titleFromText(run[0]) || `${docTitle.trim() || 'Document'}, part ${drafts.length + 1}`
    drafts.push({ title, blocks: run })
    main.push({ text: `See ${title}.`, bullet: false, at: -1 })
    run = []
  }
  blocks.forEach((b, i) => {
    const kind = kinds[i]
    if (kind === 'green') {
      run.push(b)
      return
    }
    closeRun()
    if (kind === 'yellow') {
      cut++
      return
    }
    if (kind === 'red') reds.push(plainOf(b))
    main.push(b)
  })
  closeRun()
  return { main, drafts, reds, cut }
}
