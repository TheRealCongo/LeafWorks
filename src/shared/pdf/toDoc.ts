// Convert to document: the text of a PDF becomes a TG Markdown draft (docs/spec/tg-markdown.md). It is a draft to
// be corrected, so anything uncertain is left as plain text with a `<!-- check: ... -->` comment.
//
//   lines in the largest heading size       -> parts      "# Chapter N - Title"
//   the next heading size                   -> bands      "## Title"
//   a bold line at body size                -> subheads   "### Title"
//   "Preface", "Introduction", "Chapter 3", "Appendix B", "Section II" headings are read by name
//   lines starting with a label like 1-23.  -> numbered paragraphs (a bold lead-in stays bold)
//   bullet glyphs                           -> "- " bullets
//   aligned columns                         -> paragraphs, one per row, after "<!-- check: table -->"
//   pictures                                -> "<!-- check: figure on page N -->" (the picture itself is skipped)
//
// It reads one column of text per page, top to bottom. Running headers and footers, and contents lists, are left out.
//
// When the PDF has CST highlights (cst.ts) each block takes the CST colour that covers most of its text: yellow
// blocks are left out, red ones are listed so they can be commented, and each run of green ones becomes a draft of
// its own. Blue blocks and blocks with no colour come across as they always did.

import { extractItems, findImages, readLayout, widthOf, type ImageBox, type PageBox, type TextItem } from './text'
import type { OpenOptions } from './pdfjs'
import { addCovers, coverOf, readCstMarks, splitByColour, type CstBlock, type CstMark, type Cover } from './cst'

export interface DraftOptions {
  /** Each page's box. Without it the extent of the text on the page is used, which makes margins less certain. */
  boxes?: PageBox[]
  /** Pictures from findImages. Without them no figure comments are written. */
  images?: ImageBox[]
  /** The file's title, used for the draft's title when there is no cover to read it from. */
  title?: string
  /** The PDF's CST highlights (readCstMarks). Without any, nothing is left out, listed or moved. */
  marks?: CstMark[]
}

interface Run {
  text: string
  bold: boolean
}

interface Seg {
  x: number
  xEnd: number
  text: string
}

interface Line {
  page: number
  y: number
  x: number
  xEnd: number
  size: number
  bold: boolean
  runs: Run[]
  text: string
  segs: Seg[]
  /** A picture standing in the reading order. */
  figure?: boolean
  /** Set when the line belongs to a table, by table number. */
  table?: number
  /** Set when the line is dropped from the draft. */
  skip?: boolean
  /** How much of the line the CST highlights cover; set only when the PDF has some. */
  cover?: Cover
}

// ---------------------------------------------------------------- lines

const sameSize = (a: number, b: number): boolean => Math.abs(a - b) < 0.6

function lineFrom(cluster: TextItem[], marks: readonly CstMark[]): Line {
  const size = dominantSize(cluster)
  const runs: Run[] = []
  const segs: Seg[] = []
  let text = ''
  let prev: TextItem | undefined
  for (const it of cluster) {
    const s = it.str.replace(/\s+/g, ' ')
    const gap = prev ? it.x - (prev.x + widthOf(prev)) : 0
    let lead = ''
    if (prev && gap > 0.15 * size && !prev.str.endsWith(' ') && !s.startsWith(' ')) lead = ' '
    const bold = it.bold === true
    // A space between two bold items is bold; anywhere else it is plain.
    const last = runs[runs.length - 1]
    if (lead) {
      if (last && last.bold && bold) last.text += lead
      else runs.push({ text: lead, bold: false })
    }
    const tail = runs[runs.length - 1]
    if (tail && tail.bold === bold) tail.text += s
    else runs.push({ text: s, bold })
    text += lead + s
    if (!prev || gap > 1.5 * size) segs.push({ x: it.x, xEnd: it.x + widthOf(it), text: s })
    else {
      const seg = segs[segs.length - 1]
      seg.text += lead + s
      seg.xEnd = it.x + widthOf(it)
    }
    prev = it
  }
  const last = cluster[cluster.length - 1]
  return {
    page: cluster[0].page,
    y: cluster[0].y,
    x: cluster[0].x,
    xEnd: last.x + widthOf(last),
    size,
    bold: cluster.every((i) => i.bold === true),
    runs,
    text: text.replace(/\s+/g, ' ').trim(),
    segs: segs.map((g) => ({ ...g, text: g.text.replace(/\s+/g, ' ').trim() })),
    ...(marks.length ? { cover: coverOf(cluster, marks) } : {})
  }
}

/** The size most of the line's letters have. */
function dominantSize(items: TextItem[]): number {
  const by = new Map<number, number>()
  for (const i of items) {
    const key = Math.round(i.size * 10) / 10
    by.set(key, (by.get(key) ?? 0) + i.str.trim().length)
  }
  return [...by].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0]
}

/** Runs of text on one baseline become a line. Items are read top to bottom, then left to right. */
function pageLines(items: TextItem[], marks: readonly CstMark[]): Line[] {
  const real = items.filter((i) => i.str.trim() !== '').sort((a, b) => b.y - a.y || a.x - b.x)
  const clusters: TextItem[][] = []
  for (const it of real) {
    const c = clusters[clusters.length - 1]
    if (c && Math.abs(c[0].y - it.y) <= 0.35 * Math.max(c[0].size, it.size)) c.push(it)
    else clusters.push([it])
  }
  return clusters.map((c) => lineFrom(c.sort((a, b) => a.x - b.x), marks))
}

// ---------------------------------------------------------------- text helpers

const SMALL = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'vs'])
const ACRONYMS = new Set(
  'AI PDF USB API GPU CPU RAM XML HTML CSS SQL URL SSD HDR LUT RGB TV UI ID OS PC FAQ'.split(' ')
)

/** "INSTALL AND SETUP" -> "Install and Setup". Text that isn't all capitals is left alone. */
export function titleCase(s: string): string {
  if (s !== s.toUpperCase() || !/[A-Z]/.test(s)) return s
  return s
    .split(/(\s+)/)
    .map((word, i) => {
      if (/^\s*$/.test(word)) return word
      const core = word.replace(/[^A-Za-z0-9]/g, '')
      if (ACRONYMS.has(core)) return word
      const lower = word.toLowerCase()
      if (i > 0 && SMALL.has(core.toLowerCase())) return lower
      return lower.replace(/(^|[-/(])([a-z])/g, (_, p: string, c: string) => p + c.toUpperCase())
    })
    .join('')
}

/** The runs as inline Markdown: bold runs become **text**, with spaces kept outside the marks. */
function inline(runs: Run[]): string {
  const merged: Run[] = []
  for (const r of runs) {
    const last = merged[merged.length - 1]
    if (last && last.bold === r.bold) last.text += r.text
    else merged.push({ ...r })
  }
  let out = ''
  for (const r of merged) {
    if (!r.bold || !r.text.trim()) {
      out += r.text
      continue
    }
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(r.text) as RegExpExecArray
    out += `${m[1]}**${m[2]}**${m[3]}`
  }
  return out.replace(/\s+/g, ' ').trim()
}

/** Letters set far apart ("H O W - T O G U I D E") read as one character per word. */
const isSpaced = (text: string): boolean => {
  const words = text.split(' ')
  return words.length >= 5 && words.filter((w) => w.length === 1).length / words.length > 0.8
}

const BULLET = /^([•·▪◦●○■□‣⁃]|[-–—](?=\s))\s*/
const LABEL = /^((?:[PI]|\d+|[A-Z])-\d+\.)\s+/
const REFERENCE_LEAD = /\b(?:paragraphs?|Figure|Table|Chapters?|Appendix|and|or|to|through)$/
const TABLE_CAPTION = /^Table\s+(?:[PI]|\d+|[A-Z])-\d+\./
const ROMAN = /^[IVXLCDM]+$/i

// ---------------------------------------------------------------- headers, footers, contents, tables

/** A margin line with its digits taken out, so "Guide 4" and "Guide 5" count as the same line. */
const sigOf = (l: Line): string => l.text.toLowerCase().replace(/\d+/g, '').replace(/\s+/g, ' ').trim()

function dropRunningLines(lines: Line[], boxes: Map<number, PageBox>, pageCount: number): void {
  const margin = (l: Line): boolean => {
    const b = boxes.get(l.page)
    if (!b) return false
    const rel = (l.y - b.y0) / (b.y1 - b.y0)
    return rel < 0.08 || rel > 0.92
  }
  const seen = new Map<string, Set<number>>()
  for (const l of lines) {
    if (l.figure || !margin(l)) continue
    const sig = sigOf(l)
    seen.set(sig, (seen.get(sig) ?? new Set()).add(l.page))
  }
  const need = Math.max(2, Math.ceil(pageCount / 2))
  for (const l of lines) {
    if (l.figure || !margin(l)) continue
    const sig = sigOf(l)
    const pageNumber = /^(?:page\s+)?(?:\d+|[ivxlc]+)(?:\s+of\s+\d+)?$/i.test(l.text)
    if (pageNumber || (pageCount >= 3 && (seen.get(sig)?.size ?? 0) >= need)) l.skip = true
  }
}

/** A title and a page number at the right edge, or a title, dots and a page number. */
const isContentsLine = (l: Line, right: number): boolean => {
  if (l.figure) return false
  const last = l.segs[l.segs.length - 1]
  const numberAtEdge = l.segs.length >= 2 && /^\d{1,4}$/.test(last.text) && (right <= 0 || last.xEnd >= right * 0.75)
  return numberAtEdge || /\.{3,}\s*\d{1,4}$/.test(l.text)
}

/** One line of a contents list: its chapter number or appendix letter (when it has one) and its title. */
interface Entry {
  label: string | null
  title: string
}

function entryOf(l: Line): Entry | null {
  const segs = l.segs.map((s) => s.text)
  if (segs.length >= 3 && /^(\d{1,2}|[A-Z])$/.test(segs[0])) return { label: segs[0], title: segs.slice(1, -1).join(' ') }
  if (segs.length >= 2) return { label: null, title: segs.slice(0, -1).join(' ') }
  const m = /^(?:(\d{1,2}|[A-Z])[.)]?\s+)?(.+?)\s*\.{3,}\s*\d{1,4}$/.exec(l.text)
  return m ? { label: m[1] ?? null, title: m[2] } : null
}

/**
 * Three or more contents-list lines in a row are navigation, not content: they are dropped. Returns the pages they
 * were on and the entries they listed, which tell later headings their numbers and letters.
 */
function dropContents(lines: Line[], boxes: Map<number, PageBox>): { pages: number[]; entries: Entry[] } {
  const pages: number[] = []
  const entries: Entry[] = []
  const contents = (l: Line): boolean => !l.skip && isContentsLine(l, boxes.get(l.page)?.x1 ?? 0)
  for (let i = 0; i < lines.length; ) {
    if (!contents(lines[i])) {
      i++
      continue
    }
    let j = i
    while (j < lines.length && contents(lines[j])) j++
    if (j - i >= 3) {
      for (let k = i; k < j; k++) {
        lines[k].skip = true
        const e = entryOf(lines[k])
        if (e) entries.push(e)
      }
      const before = lines[i - 1]
      if (before && !before.skip && /^(table of )?contents?$/i.test(before.text)) before.skip = true
      pages.push(lines[i].page)
    }
    i = j
  }
  return { pages, entries }
}

/** Marks runs of aligned columns as tables, numbering them from 1. */
function findTables(lines: Line[]): void {
  let tables = 0
  for (let i = 0; i < lines.length; i++) {
    const first = lines[i]
    if (first.skip || first.figure || first.table !== undefined || first.segs.length < 2) continue
    const xs: number[] = first.segs.map((s) => s.x)
    const run: Line[] = [first]
    let multi = 1
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j]
      const prev = run[run.length - 1]
      if (l.skip || l.figure || l.page !== first.page || prev.y - l.y > 3 * Math.max(l.size, prev.size)) break
      const onColumn = (x: number): boolean => xs.some((c) => Math.abs(c - x) <= 3)
      if (l.segs.length >= 2) {
        const hits = l.segs.filter((s) => onColumn(s.x)).length
        if (hits < 2 && hits < l.segs.length) break
        for (const s of l.segs) if (!onColumn(s.x)) xs.push(s.x)
        multi++
      } else if (!onColumn(l.segs[0].x)) break
      run.push(l)
    }
    // Aligned means at least two rows share at least two columns.
    const shared = xs.filter((c) => run.filter((l) => l.segs.some((s) => Math.abs(s.x - c) <= 3)).length >= 2)
    if (multi >= 2 && shared.length >= 2) {
      tables++
      for (const l of run) l.table = tables
      i += run.length - 1
    }
  }
}

/** One text row per table row, with its CST cover. A line with no text in the first column belongs to the row nearest to it. */
function tableRows(rows: Line[]): { text: string; cover?: Cover }[] {
  const cols: number[] = []
  for (const l of rows) for (const s of l.segs) if (!cols.some((c) => Math.abs(c - s.x) <= 3)) cols.push(s.x)
  cols.sort((a, b) => a - b)
  const colOf = (x: number): number => Math.max(0, cols.findLastIndex((c) => c <= x + 3))
  const starts = rows.filter((l) => l.segs.some((s) => colOf(s.x) === 0))
  const cells = starts.map((): string[][] => cols.map(() => []))
  const covers = starts.map((): Cover | undefined => undefined)
  for (const l of rows) {
    let best = 0
    starts.forEach((s, i) => {
      if (Math.abs(s.y - l.y) < Math.abs(starts[best].y - l.y)) best = i
    })
    for (const s of l.segs) cells[best][colOf(s.x)].push(s.text)
    covers[best] = addCovers(covers[best], l.cover)
  }
  return cells.map((row, i) => ({ text: row.map((c) => c.join(' ')).join(' | ').replace(/(?:\s\|)+\s*$/, '').trim(), cover: covers[i] }))
}

// ---------------------------------------------------------------- sizes

/** The size most letters in the text have, to the nearest half point. */
function bodySizeOf(lines: Line[]): number {
  const by = new Map<number, number>()
  for (const l of lines) {
    if (l.skip || l.figure) continue
    const key = Math.round(l.size * 2) / 2
    by.set(key, (by.get(key) ?? 0) + l.text.length)
  }
  return [...by].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10
}

/** How far apart the baselines of a paragraph's lines are, as a multiple of the font size. */
function leadingOf(lines: Line[]): number {
  const ratios: number[] = []
  for (let i = 1; i < lines.length; i++) {
    const a = lines[i - 1]
    const b = lines[i]
    if (a.skip || b.skip || a.figure || b.figure || a.page !== b.page || !sameSize(a.size, b.size)) continue
    const r = (a.y - b.y) / b.size
    if (r > 0.9 && r < 2) ratios.push(r)
  }
  ratios.sort((x, y) => x - y)
  return ratios.length ? ratios[Math.floor(ratios.length / 2)] : 1.3
}

// ---------------------------------------------------------------- the draft

type PartHeading = { kind: 'part'; number: number | null; appendix: string | null; title: string }
type Heading = PartHeading | { kind: 'front'; title: string } | { kind: 'band' | 'sub'; title: string }

/** Reads a heading by its name: Preface, Chapter 3, Appendix B, Section II. Null when it has no such name. */
function namedHeading(text: string): Heading | null {
  let m = /^(preface|introduction)$/i.exec(text)
  if (m) return { kind: 'front', title: m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() }
  m = /^chapter\s+(\d+)\b\s*[-–—:.]?\s*(.*)$/i.exec(text)
  if (m) return { kind: 'part', number: Number(m[1]), appendix: null, title: titleCase(m[2]) }
  m = /^appendix\s+([A-Z])\b\s*[-–—:.]?\s*(.*)$/i.exec(text)
  if (m) return { kind: 'part', number: null, appendix: m[1].toUpperCase(), title: titleCase(m[2]) }
  m = /^section\s+([ivxlcdm]+|\d+)\b\s*[-–—:.]?\s*(.*)$/i.exec(text)
  if (m) {
    const numeral = ROMAN.test(m[1]) ? m[1].toUpperCase() : m[1]
    return { kind: 'band', title: m[2] ? `Section ${numeral} - ${titleCase(m[2])}` : `Section ${numeral}` }
  }
  return null
}

/** Text with case, punctuation and spacing flattened, to compare a heading with a contents entry. */
const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

interface Para {
  kind: 'para' | 'bullet'
  level: number
  runs: Run[]
  last: Line
  /** Where a bullet's text starts, so its wrapped lines can be told from the next bullet. */
  textX: number
  cover?: Cover
}

/** A paragraph's pieces join with a space, except a word split at a line end ("non-" "linear"). */
function joinRuns(runs: Run[], more: Run[]): Run[] {
  const text = runs.map((r) => r.text).join('')
  if (/[A-Za-z]-$/.test(text) && /^[a-z]/.test(more[0]?.text ?? '')) return [...runs, ...more]
  const bold = runs[runs.length - 1]?.bold === true && more[0]?.bold === true
  return [...runs, { text: ' ', bold }, ...more]
}

/** What a draft is made of before it is written out: the front matter, the notes, and the blocks. */
interface Built {
  head: string[]
  notes: string[]
  blocks: CstBlock[]
  title: string
}

/** The front matter, the notes and the blocks as one text. Bullets that were next to each other make one list. */
function assemble(head: string[], notes: string[], blocks: readonly CstBlock[]): string {
  const body: string[] = []
  let prev: CstBlock | undefined
  for (const b of blocks) {
    if (prev && prev.bullet && b.bullet && b.at === prev.at + 1) body[body.length - 1] += `\n${b.text}`
    else body.push(b.text)
    prev = b
  }
  const out = [...(head.length ? [head.join('\n')] : []), ...notes, ...body].join('\n\n')
  return out ? `${out}\n` : ''
}

/**
 * Builds the draft from text runs. `items` need `bold` for subheads and bold lead-ins to be found; without it only
 * sizes and names decide what a heading is. CST highlights in `opts.marks` are not used here: textToDrafts does.
 */
export function textToDraft(items: TextItem[], opts: DraftOptions = {}): string {
  const built = buildDraft(items, { ...opts, marks: undefined })
  return assemble(built.head, built.notes, built.blocks)
}

/** A PDF converted with its CST highlights taken into account. */
export interface Converted {
  /** The main draft. */
  main: string
  /** How many blocks the main draft has. */
  blocks: number
  /** Each run of green blocks as a draft of its own. */
  drafts: { title: string; text: string }[]
  /** The plain text of the start of each red block in the main draft, in order. */
  reds: string[]
  /** How many blocks yellow highlights left out. */
  cut: number
}

/**
 * The draft with the PDF's CST highlights applied (`opts.marks`): yellow blocks left out, each run of green blocks a
 * draft of its own with a pointer in the main one, red blocks listed in `reds`. Without marks `main` is exactly what
 * textToDraft gives.
 */
export function textToDrafts(items: TextItem[], opts: DraftOptions = {}): Converted {
  const built = buildDraft(items, opts)
  if (!opts.marks?.length) return { main: assemble(built.head, built.notes, built.blocks), blocks: built.blocks.length, drafts: [], reds: [], cut: 0 }
  const split = splitByColour(built.blocks, built.title)
  return {
    main: assemble(built.head, built.notes, split.main),
    blocks: split.main.length,
    drafts: split.drafts.map((d) => ({ title: d.title, text: assemble(['---', `title: ${d.title}`, '---'], [], d.blocks) })),
    reds: split.reds,
    cut: split.cut
  }
}

function buildDraft(items: TextItem[], opts: DraftOptions): Built {
  const images = opts.images ?? []
  const given = opts.boxes ?? []
  const all = [...items.map((i) => i.page), ...images.map((i) => i.page), ...given.map((b) => b.page)]
  const pageNumbers = [...new Set(all)].sort((a, b) => a - b)
  const boxes = new Map<number, PageBox>(given.map((b) => [b.page, b]))
  for (const p of pageNumbers) {
    if (boxes.has(p)) continue
    // No box given: the text's own extent stands in, and x1 = 0 says the width is not known.
    const ys = items.filter((i) => i.page === p).flatMap((i) => [i.y, i.y + i.size])
    boxes.set(p, { page: p, x0: 0, x1: 0, y0: Math.min(0, ...ys), y1: Math.max(1, ...ys) })
  }

  // The CST highlights by page.
  const marksOn = new Map<number, CstMark[]>()
  for (const m of opts.marks ?? []) marksOn.set(m.page, [...(marksOn.get(m.page) ?? []), m])

  // Lines in reading order, pictures standing among them.
  const lines: Line[] = []
  for (const p of pageNumbers) {
    const text = pageLines(items.filter((i) => i.page === p), marksOn.get(p) ?? [])
    const pics = images
      .filter((i) => i.page === p)
      .map(
        (i): Line => ({
          page: p,
          y: i.y + i.h,
          x: i.x,
          xEnd: i.x + i.w,
          size: 0,
          bold: false,
          runs: [],
          text: '',
          segs: [],
          figure: true
        })
      )
    lines.push(...[...text, ...pics].sort((a, b) => b.y - a.y))
  }
  dropRunningLines(lines, boxes, pageNumbers.length)
  const contents = dropContents(lines, boxes)
  findTables(lines)

  for (const l of lines) if (!l.figure && isSpaced(l.text)) l.skip = true // "H O W - T O" is decoration
  const live = lines.filter((l) => !l.skip)
  const body = bodySizeOf(live)
  const leading = leadingOf(live)
  const isHeadingSize = (l: Line): boolean =>
    !l.figure && l.table === undefined && l.size >= body + 2 && l.text.length <= 160

  // A cover is a title in a size that no later page uses: its lines become the title and the cover title.
  const cover: Line[] = []
  const first = pageNumbers[0]
  const big = live.filter((l) => l.page === first && isHeadingSize(l))
  if (pageNumbers.length > 1 && big.length > 0) {
    const top = Math.max(...big.map((l) => l.size))
    const elsewhere = live.some((l) => l.page !== first && !l.figure && sameSize(l.size, top))
    if (!elsewhere && top >= body * 1.8) cover.push(...big.filter((l) => sameSize(l.size, top)))
  }
  for (const l of cover) l.skip = true

  // Heading sizes that have no name of their own, largest first: parts, then bands, then subheads.
  const sizes: number[] = []
  const unnamed = live.filter((l) => !l.skip && isHeadingSize(l) && !namedHeading(l.text))
  for (const s of unnamed.map((l) => l.size).sort((a, b) => b - a)) {
    if (!sizes.some((z) => sameSize(z, s))) sizes.push(s)
  }
  const rank = (l: Line): number => sizes.findIndex((s) => sameSize(s, l.size))
  const entryFor = (text: string): Entry | undefined => contents.entries.find((e) => norm(e.title) === norm(text))

  const blocks: CstBlock[] = []
  let chapter = 0
  let para: Para | null = null
  let bulletBase: number | null = null // where the current list's bullets sit, to tell nested ones
  let held: PartHeading | null = null
  let heldCover: Cover | undefined // the CST cover of the line that holds a part heading
  const shown = new Set<number>()

  const put = (text: string, more: Partial<CstBlock> = {}): void => {
    bulletBase = null
    blocks.push({ text, bullet: false, at: 0, ...more })
  }
  const flush = (): void => {
    if (!para) return
    const text = inline(para.runs)
    if (text && para.kind === 'bullet') blocks.push({ text: `${'  '.repeat(para.level - 1)}- ${text}`, bullet: true, at: 0, cover: para.cover })
    else if (text) put(text, { cover: para.cover })
    para = null
  }
  const emitPart = (h: PartHeading, title: string, cover: Cover | undefined, header?: string): void => {
    flush()
    // A header comment sits on the line right under its heading.
    const tail = header ? `\n<!-- header: ${header} -->` : ''
    if (h.appendix) put(`# Appendix ${h.appendix} - ${title || 'Untitled'}${tail}`, { cover, title: title || 'Untitled' })
    else {
      chapter = h.number ?? chapter + 1
      put(`# Chapter ${chapter} - ${title || 'Untitled'}${tail}`, { cover, title: title || 'Untitled' })
    }
  }

  let prev: Line | null = null
  for (let n = 0; n < live.length; n++) {
    const l = live[n]
    if (l.skip) continue
    if (l.figure) {
      flush()
      put(`<!-- check: figure on page ${l.page} -->`, { neutral: true })
      prev = null
      continue
    }
    if (l.table !== undefined) {
      if (!shown.has(l.table)) {
        shown.add(l.table)
        flush()
        const rows = live.filter((x) => x.table === l.table)
        put('<!-- check: table -->', { cover: rows.reduce<Cover | undefined>((c, x) => addCovers(c, x.cover), undefined) })
        for (const r of tableRows(rows)) put(r.text, { cover: r.cover })
      }
      prev = l
      continue
    }
    const text = l.text
    const boldLine = l.bold && l.size <= body + 1

    // Headings: by size, or by name.
    let heading: Heading | null = null
    if (isHeadingSize(l)) {
      const named = namedHeading(text)
      if (named) heading = named
      else if (rank(l) === 0) heading = { kind: 'part', number: null, appendix: null, title: titleCase(text) }
      else if (rank(l) === 1) heading = { kind: 'band', title: titleCase(text) }
      else heading = { kind: 'sub', title: titleCase(text) }
    } else if (boldLine) {
      const named = namedHeading(text)
      if (named && named.kind !== 'front') heading = named
      else if (text.length <= 100 && !BULLET.test(text) && !LABEL.test(text) && !/[,;]$/.test(text)) {
        heading = { kind: 'sub', title: titleCase(text) }
      }
    }
    if (heading && held && heading.kind !== 'front') {
      // "Chapter 3" alone on a line: the next heading line is its title.
      emitPart(held, heading.title, addCovers(heldCover, l.cover))
      held = null
      prev = l
      continue
    }
    if (heading) {
      if (heading.kind === 'part') {
        // When the contents list names the next heading line, that line is the title and this one the running header.
        const next = live.slice(n + 1).find((x) => !x.skip)
        const named = next && isHeadingSize(next) && !sameSize(next.size, l.size) ? entryFor(next.text) : undefined
        const own = entryFor(text)
        const entry = named ?? own
        const label = entry?.label ?? null
        const part: PartHeading = {
          ...heading,
          number: label && /^\d+$/.test(label) ? Number(label) : heading.number,
          appendix: label && /^[A-Z]$/.test(label) ? label : heading.appendix
        }
        if (named && next) {
          next.skip = true
          emitPart(part, named.title, addCovers(l.cover, next.cover), titleCase(text))
        } else if (!heading.title) {
          held = part
          heldCover = l.cover
        } else emitPart(part, own?.title ?? heading.title, l.cover)
        prev = l
        continue
      }
      const lastBlock = blocks[blocks.length - 1]
      const joined =
        prev && prev.page === l.page && isHeadingSize(prev) && sameSize(prev.size, l.size) && prev.y - l.y < 1.6 * l.size
      if (joined && para === null && lastBlock && /^#{1,3} /.test(lastBlock.text) && heading.kind !== 'front') {
        // A heading that runs over two lines of the same size is one heading.
        lastBlock.text = `${lastBlock.text} ${heading.title}`
        lastBlock.title = lastBlock.title ? `${lastBlock.title} ${heading.title}` : heading.title
        lastBlock.cover = addCovers(lastBlock.cover, l.cover)
      } else {
        flush()
        const mark = heading.kind === 'front' ? '#' : heading.kind === 'band' ? '##' : '###'
        put(`${mark} ${heading.title}`, { cover: l.cover, title: heading.title })
      }
      prev = l
      continue
    }
    if (held) {
      emitPart(held, '', heldCover)
      held = null
    }

    // Bullets.
    const bullet = BULLET.exec(text)
    if (bullet && (/^[-–—]/.test(bullet[1]) ? l.x > (boxes.get(l.page)?.x0 ?? 0) + 4 : true)) {
      flush()
      bulletBase ??= l.x
      const runs = l.runs.map((r) => ({ ...r }))
      runs[0].text = runs[0].text.replace(BULLET, '')
      para = { kind: 'bullet', level: l.x > bulletBase + 8 ? 2 : 1, runs, last: l, textX: l.x, cover: l.cover }
      prev = l
      continue
    }

    // A table caption closes the table before it.
    if (TABLE_CAPTION.test(text)) {
      flush()
      put(`Table: ${text}`, { cover: l.cover })
      prev = l
      continue
    }

    // Everything else is a paragraph, or the continuation of one.
    let continues = false
    const cur = para as Para | null
    // "...shown in Figure" / "3-1. It reads..." : a label after a reference word is a reference, not a new paragraph.
    const startsLabel = LABEL.test(text) && !(cur && REFERENCE_LEAD.test(cur.last.text))
    if (cur && !startsLabel) {
      const box = boxes.get(l.page)
      if (cur.last.page === l.page) {
        const gap = cur.last.y - l.y
        const shortEnd = box && box.x1 > 0 ? cur.last.xEnd < box.x1 * 0.78 : false
        const ended = /[.!?:]["”')]?$/.test(cur.last.text)
        continues = gap <= leading * Math.max(l.size, cur.last.size) * 1.3 && !(shortEnd && ended)
        if (cur.kind === 'bullet' && l.x < cur.textX - 4) continues = false
      } else {
        // The next page: a paragraph that ran to the bottom goes on at the top.
        const lastBox = boxes.get(cur.last.page)
        const low = lastBox ? (cur.last.y - lastBox.y0) / (lastBox.y1 - lastBox.y0) < 0.25 : false
        const firstOnPage = !prev || prev.page !== l.page
        continues = low && firstOnPage && (/^[a-z(]/.test(text) || !/[.!?:]["”')]?$/.test(cur.last.text))
      }
    }
    if (continues && cur) {
      cur.runs = joinRuns(cur.runs, l.runs)
      cur.last = l
      cur.cover = addCovers(cur.cover, l.cover)
    } else {
      flush()
      para = { kind: 'para', level: 1, runs: l.runs.map((r) => ({ ...r })), last: l, textX: l.x, cover: l.cover }
    }
    prev = l
  }
  if (held) emitPart(held, '', heldCover)
  flush()
  blocks.forEach((b, i) => (b.at = i))

  // The front matter: the title, and the cover's lines if there was a cover.
  const head: string[] = []
  const coverText = cover.sort((a, b) => b.y - a.y).map((l) => l.text)
  const title = opts.title?.trim() || (coverText.length ? titleCase(coverText.join(' ')) : '')
  if (title || coverText.length) {
    head.push('---')
    if (title) head.push(`title: ${title}`)
    if (coverText.length) head.push(`cover_title: ${coverText.join(' | ')}`)
    head.push('---')
  }
  const notes = contents.pages.map((p) => `<!-- check: contents list skipped on page ${p} -->`)
  return { head, notes, blocks, title }
}

export interface ConvertOptions extends OpenOptions {
  /** The draft's title. Without it the file's own title is used, then the cover's lines. */
  title?: string
}

/**
 * Reads a PDF and returns the draft. The text, the pictures and the page boxes come from pdf.js; the rest is
 * textToDraft.
 */
export async function pdfToDraft(bytes: Uint8Array, opts: ConvertOptions = {}): Promise<string> {
  const open = { password: opts.password }
  const [items, images, layout] = await Promise.all([
    extractItems(bytes, { ...open, bold: true }),
    findImages(bytes, open),
    readLayout(bytes, open)
  ])
  const pics = dropRepeatedImages(images, layout.boxes.length)
  return textToDraft(items, { boxes: layout.boxes, images: pics, title: opts.title ?? layout.title })
}

/**
 * Reads a PDF and returns the draft with its CST highlights applied (textToDrafts): yellow blocks left out, each
 * run of green blocks a draft of its own, red blocks listed. A PDF without CST highlights gives the same `main`
 * as pdfToDraft and nothing else.
 */
export async function pdfToDrafts(bytes: Uint8Array, opts: ConvertOptions = {}): Promise<Converted> {
  const open = { password: opts.password }
  const [items, images, layout, marks] = await Promise.all([
    extractItems(bytes, { ...open, bold: true }),
    findImages(bytes, open),
    readLayout(bytes, open),
    readCstMarks(bytes, open).catch((): CstMark[] => []) // colours are a bonus: a page that won't give them converts plain
  ])
  const pics = dropRepeatedImages(images, layout.boxes.length)
  return textToDrafts(items, { boxes: layout.boxes, images: pics, title: opts.title ?? layout.title, marks })
}

/** A picture that sits in the same place on half the pages or more is page decoration (a logo), not a figure. */
function dropRepeatedImages(images: ImageBox[], pageCount: number): ImageBox[] {
  if (pageCount < 3) return images
  const key = (i: ImageBox): string => [i.x, i.y, i.w, i.h].map((n) => Math.round(n / 4)).join(',')
  const pages = new Map<string, Set<number>>()
  for (const i of images) pages.set(key(i), (pages.get(key(i)) ?? new Set()).add(i.page))
  return images.filter((i) => (pages.get(key(i))?.size ?? 0) < Math.max(2, Math.ceil(pageCount / 2)))
}

