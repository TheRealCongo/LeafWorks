// PDF to Word: the text of a PDF read into the blocks of a Word document, to be edited as one (Acrobat's Export to
// Word, LeafWorks' way). It reads one column per page, top to bottom:
//
//   the largest text sizes above the body size   -> Heading 1, 2, 3 (largest first)
//   a short bold line at body size on its own    -> Heading 3
//   lines wrapped across the text width          -> one paragraph (a short line, a wider gap or an indent ends it)
//   "•", "-", "*" and the like at a line's start -> a bulleted list item; "1." or "1)" -> a numbered one
//   a wide gap inside a line (aligned columns)   -> a tab
//   pictures                                     -> a picture block where it stands (its pixels come from the page)
//   a page number alone at the top or foot       -> left out
//
// Bold and italic come from the fonts' names (text.ts). It is a draft of the PDF to edit, not a copy of its layout.

import type { ImageBox, PageBox, TextItem } from './text'
import { widthOf } from './text'

export interface WordRun {
  text: string
  bold?: boolean
  italic?: boolean
  /** A tab before this run (aligned columns). */
  tab?: boolean
}

export type WordBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; runs: WordRun[] }
  | { kind: 'para'; runs: WordRun[] }
  | { kind: 'bullet' | 'number'; runs: WordRun[] }
  | { kind: 'image'; page: number; rect: { x: number; y: number; w: number; h: number } }

interface Line {
  page: number
  y: number
  x: number
  xEnd: number
  size: number
  bold: boolean
  runs: WordRun[]
  text: string
}

const BULLET = /^[•◦▪▫‣∙·●○■□\-–*]\s+/
const NUMBERED = /^\(?\d{1,3}[.)]\s+/

function lineOf(cluster: TextItem[]): Line {
  const sorted = [...cluster].sort((a, b) => a.x - b.x)
  const by = new Map<number, number>()
  for (const i of sorted) by.set(Math.round(i.size * 10) / 10, (by.get(Math.round(i.size * 10) / 10) ?? 0) + i.str.trim().length)
  const size = [...by].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0]
  const runs: WordRun[] = []
  let prev: TextItem | undefined
  for (const it of sorted) {
    const gap = prev ? it.x - (prev.x + widthOf(prev)) : 0
    const tab = !!prev && gap > 2.5 * size
    const space = !!prev && !tab && gap > 0.15 * size && !prev.str.endsWith(' ') && !it.str.startsWith(' ')
    const text = it.str.replace(/\s+/g, ' ')
    const last = runs[runs.length - 1]
    const same = last && !tab && !!last.bold === !!it.bold && !!last.italic === !!it.italic
    if (same) last.text += (space ? ' ' : '') + text
    else runs.push({ text: (space ? ' ' : '') + text, ...(it.bold ? { bold: true } : {}), ...(it.italic ? { italic: true } : {}), ...(tab ? { tab: true } : {}) })
    prev = it
  }
  const last = sorted[sorted.length - 1]
  return { page: sorted[0].page, y: sorted[0].y, x: sorted[0].x, xEnd: last.x + widthOf(last), size, bold: sorted.every((i) => i.bold), runs, text: runs.map((r) => r.text).join('').trim() }
}

function pageLines(items: TextItem[]): Line[] {
  const real = items.filter((i) => i.str.trim() !== '').sort((a, b) => b.y - a.y || a.x - b.x)
  const clusters: TextItem[][] = []
  for (const it of real) {
    const c = clusters[clusters.length - 1]
    if (c && Math.abs(c[0].y - it.y) <= 0.35 * Math.max(c[0].size, it.size)) c.push(it)
    else clusters.push([it])
  }
  return clusters.map(lineOf)
}

/** The runs with leading and trailing spaces trimmed off the line, and a list marker taken off its start. */
function trimRuns(runs: WordRun[], cut: RegExp | null): WordRun[] {
  const out = runs.map((r) => ({ ...r }))
  if (out.length) out[0].text = out[0].text.replace(/^\s+/, '')
  if (cut && out.length) out[0].text = out[0].text.replace(cut, '')
  if (out.length) out[out.length - 1].text = out[out.length - 1].text.replace(/\s+$/, '')
  return out.filter((r) => r.text !== '' || r.tab)
}

/** Joins a wrapped line onto the runs before it, with a space (or none after a hyphen at a line's end). */
function joinRuns(into: WordRun[], next: WordRun[]): void {
  const last = into[into.length - 1]
  const hyphen = last && /[A-Za-z]-$/.test(last.text)
  if (last && !hyphen && !last.text.endsWith(' ')) last.text += ' '
  if (hyphen) last.text = last.text.slice(0, -1)
  for (const r of next) {
    const tail = into[into.length - 1]
    if (tail && !r.tab && !!tail.bold === !!r.bold && !!tail.italic === !!r.italic) tail.text += r.text
    else into.push({ ...r })
  }
}

/**
 * The PDF's text and pictures as Word blocks. `boxes` gives each page's box (for the text width); without them the
 * text's own extent is used.
 */
export function pdfToWordBlocks(items: TextItem[], opts: { boxes?: PageBox[]; images?: ImageBox[] } = {}): WordBlock[] {
  const pages = [...new Set([...items.map((i) => i.page), ...(opts.images ?? []).map((i) => i.page)])].sort((a, b) => a - b)
  // The body size: the size most of the document's letters have.
  const weight = new Map<number, number>()
  for (const i of items) weight.set(Math.round(i.size * 2) / 2, (weight.get(Math.round(i.size * 2) / 2) ?? 0) + i.str.trim().length)
  const body = [...weight].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 11
  // Heading sizes: sizes clearly above the body, the largest three, largest first.
  const larger = [...weight.keys()].filter((s) => s >= body * 1.15).sort((a, b) => b - a).slice(0, 3)
  const headingLevel = (size: number): 1 | 2 | 3 | 0 => {
    const k = larger.findIndex((s) => Math.abs(s - Math.round(size * 2) / 2) < 0.6)
    return k < 0 ? 0 : ((k + 1) as 1 | 2 | 3)
  }
  const out: WordBlock[] = []
  for (const page of pages) {
    const lines = pageLines(items.filter((i) => i.page === page))
    const box = opts.boxes?.find((b) => b.page === page)
    // The right edge of the body text: a line that reaches it was wrapped, not ended.
    const right = Math.max(...lines.filter((l) => l.size <= body * 1.05).map((l) => l.xEnd), 0)
    let lastHeading: Line | null = null
    const top = box ? box.y1 : Math.max(...lines.map((l) => l.y), 0)
    const bottom = box ? box.y0 : Math.min(...lines.map((l) => l.y), 0)
    // A page number alone near the top or foot of the page is the page's, not the text's.
    const kept = lines.filter((l, i) => !(/^(page\s+)?\d{1,4}(\s+of\s+\d{1,4})?$/i.test(l.text) && (i === 0 || i === lines.length - 1) && (l.y < bottom + 72 || l.y > top - 72)))
    // Pictures stand in the reading order by their top edge.
    const pics = (opts.images ?? []).filter((im) => im.page === page).sort((a, b) => b.y + b.h - (a.y + a.h))
    let open: { block: Extract<WordBlock, { kind: 'para' | 'bullet' | 'number' }>; line: Line } | null = null
    const close = (): void => {
      open = null
    }
    for (const line of kept) {
      while (pics.length && pics[0].y + pics[0].h >= line.y) {
        close()
        const p = pics.shift()!
        out.push({ kind: 'image', page, rect: { x: p.x, y: p.y, w: p.w, h: p.h } })
      }
      const level = headingLevel(line.size)
      const shortBold = line.bold && Math.abs(line.size - body) < 0.6 && line.text.length <= 80 && !/[.:;,]$/.test(line.text)
      if (level || shortBold) {
        // A heading wrapped over two lines of the same size stays one heading.
        const prev = out[out.length - 1]
        const above = lastHeading as Line | null
        if (prev?.kind === 'heading' && open === null && above?.size === line.size && above.y - line.y < line.size * 1.6) {
          joinRuns(prev.runs, trimRuns(line.runs, null))
          lastHeading = line
          continue
        }
        close()
        out.push({ kind: 'heading', level: level || 3, runs: trimRuns(line.runs, null) })
        lastHeading = line
        continue
      }
      lastHeading = null
      const bullet = BULLET.test(line.text)
      const numbered = !bullet && NUMBERED.test(line.text)
      const cur = open as { block: Extract<WordBlock, { kind: 'para' | 'bullet' | 'number' }>; line: Line } | null
      if (cur && !bullet && !numbered) {
        const prevLine = cur.line
        const gap = prevLine.y - line.y
        // Wrapped: same size, an ordinary line gap, the line above ran to the right edge, and this one isn't indented
        // more than a list's hanging text.
        const wrapped = Math.abs(prevLine.size - line.size) < 0.6 && gap > 0 && gap < line.size * 1.75 && prevLine.xEnd > right - line.size * 4 && line.x < prevLine.x + line.size * 2.5
        if (wrapped) {
          joinRuns(cur.block.runs, trimRuns(line.runs, null))
          cur.line = line
          continue
        }
      }
      close()
      const block = { kind: bullet ? 'bullet' : numbered ? 'number' : 'para', runs: trimRuns(line.runs, bullet ? BULLET : numbered ? NUMBERED : null) } as Extract<WordBlock, { kind: 'para' | 'bullet' | 'number' }>
      out.push(block)
      open = { block, line }
    }
    for (const p of pics) out.push({ kind: 'image', page, rect: { x: p.x, y: p.y, w: p.w, h: p.h } })
  }
  return out.filter((b) => b.kind === 'image' || b.runs.some((r) => r.text.trim()))
}

/** A PDF's bytes to Word blocks: its text with fonts read (for bold and italic), its page boxes and its pictures. */
export async function pdfToWord(bytes: Uint8Array): Promise<WordBlock[]> {
  const { extractItems, findImages, readLayout } = await import('./text')
  const items = await extractItems(bytes, { bold: true })
  const { boxes } = await readLayout(bytes)
  const images = await findImages(bytes)
  return pdfToWordBlocks(items, { boxes, images })
}
