// TG Markdown to PressDoc: a line-by-line port of build_guide.py's parse(), extended as docs/spec/tg-markdown.md
// says (raw blocks, comments kept, exact source and spacing kept for the round trip).
//
// Phase 1 (scan) walks the lines exactly as parse() does and produces items; phase 2 (group) joins
// `<!-- widths -->` + table + `Table:` and heading + `<!-- header -->` into single blocks; build() turns each
// group into a Block. The same code parses a single block's `src` again, with offsets tracked, so the
// serializer can patch derived numbers and references in place.

import { newId } from '../ids'
import type { Block, Caption, Inline, MetaEntry, PressDoc } from './model'
import { parseInlineTracked } from './inline'
import { contentKey, derivedKey } from './keys'
import { PY_DIGIT, PY_WS, lstripIndex, pyFloat, pyInt, pySplit, pyStrip, rstripIndex } from './pytext'

// ---------------------------------------------------------------- lines

export interface Line {
  /** Offset of the line's first character. */
  start: number
  /** Offset just past the content (before "\r\n" or "\n"). */
  end: number
  /** Offset of the next line. */
  next: number
  /** The content, without the line break. */
  text: string
  /** pyStrip(text) */
  s: string
  /** Index in `text` where `s` starts. */
  sOff: number
}

/** Split on LF; a CR right before the LF belongs to the line break. Python's splitlines() on the decoded text. */
export function splitLines(body: string): Line[] {
  const lines: Line[] = []
  let pos = 0
  while (pos < body.length) {
    const nl = body.indexOf('\n', pos)
    let end: number
    let next: number
    if (nl < 0) {
      end = body.length
      next = body.length
    } else {
      end = nl > pos && body.charCodeAt(nl - 1) === 13 ? nl - 1 : nl
      next = nl + 1
    }
    const text = body.slice(pos, end)
    const sOff = lstripIndex(text)
    const s = sOff === text.length ? '' : text.slice(sOff, rstripIndex(text))
    lines.push({ start: pos, end, next, text, s, sOff })
    pos = next
  }
  return lines
}

// ---------------------------------------------------------------- the patterns of parse()

const WS = PY_WS
const D = PY_DIGIT
const WIDTHS = new RegExp(`^<!--[${WS}]*widths:[${WS}]*([${D}.${WS}]+)-->$`, 'u')
const HEADER = new RegExp(`^<!--[${WS}]*header:[${WS}]*([^\\n]+?)[${WS}]*-->$`, 'u')
const PAGEBREAK = new RegExp(`^<!--[${WS}]*pagebreak[${WS}]*-->$`, 'u')
const FRONT = new RegExp(`^#[${WS}]+(Preface|Introduction)$`, 'u')
const PART = new RegExp(`^#[${WS}]+(Chapter[${WS}]+([${D}]+)|Appendix[${WS}]+([A-Z]))[${WS}]+-[${WS}]+([^\\n]+)$`, 'du')
const BULLET = /^( *)- ([^\n]*)/
const CONTINUATION = new RegExp(`^ {2,}[^${WS}]`, 'u')
const BULLET_START = /^ *- /
const FIGURE = new RegExp(`^!\\[([^\\n]+)\\]\\(([^\\n]+?)\\)(?:\\{width=([${D}]+)\\})?$`, 'du')
const SEPARATOR_CELL = /^:?-{3,}:?$/
// Press's own patterns
const LABEL = new RegExp(`^((?:[PI]|[0-9]+|[A-Z])-[0-9]+)\\.[${WS}]+([^]*)$`, 'u')
const SECTION = new RegExp(`^Section[${WS}]+([IVXLCDM]+)[${WS}]+-[${WS}]+([^\\n]+)$`, 'du')
const TABLE_NUMBER = new RegExp(`^Table[${WS}]+((?:[PI]|[0-9]+|[A-Z])-[0-9]+)\\.(?:[${WS}]+([^\\n]*))?$`, 'du')
const FIGURE_NUMBER = new RegExp(`^Figure[${WS}]+((?:[PI]|[0-9]+|[A-Z])-[0-9]+)\\.(?:[${WS}]+([^\\n]*))?$`, 'du')
const FENCE_OPEN = /^(`{3,})/

// ---------------------------------------------------------------- phase 1: scan

type ItemKind =
  | 'widths' | 'header' | 'pagebreak' | 'comment' | 'front' | 'part' | 'band' | 'subhead' | 'caption'
  | 'note' | 'bullet' | 'figure' | 'table' | 'para' | 'raw'

interface Item { k: ItemKind; l0: number; l1: number }

function closingFence(lines: Line[], i: number, to: number, ticks: number): number {
  for (let j = i + 1; j < to; j++) {
    const s = lines[j].s
    if (s.length >= ticks && /^`+$/.test(s)) return j
  }
  return -1
}

function scan(lines: Line[], from: number, to: number): Item[] {
  const items: Item[] = []
  let p0 = -1
  let p1 = -1
  const flush = (): void => {
    if (p0 >= 0) items.push({ k: 'para', l0: p0, l1: p1 })
    p0 = -1
  }
  let i = from
  while (i < to) {
    const line = lines[i]
    const s = line.s
    if (!s) {
      flush()
      i++
      continue
    }
    const fence = FENCE_OPEN.exec(s)
    if (fence) {
      const j = closingFence(lines, i, to, fence[1].length)
      if (j > 0) {
        flush()
        items.push({ k: 'raw', l0: i, l1: j })
        i = j + 1
        continue
      }
    }
    let k: ItemKind | null = null
    let l1 = i
    if (WIDTHS.test(s)) k = 'widths'
    else if (HEADER.test(s)) k = 'header'
    else if (PAGEBREAK.test(s)) k = 'pagebreak'
    else if (s.startsWith('<!--')) k = 'comment'
    else if (FRONT.test(s)) k = 'front'
    else if (PART.test(s)) k = 'part'
    else if (s.startsWith('## ')) k = 'band'
    else if (s.startsWith('### ')) k = 'subhead'
    else if (s.startsWith('Table: ')) k = 'caption'
    else if (s.startsWith('> ')) {
      k = 'note'
      while (l1 + 1 < to && lines[l1 + 1].s.startsWith('> ')) l1++
    } else if (BULLET.test(line.text)) {
      k = 'bullet'
      while (l1 + 1 < to && CONTINUATION.test(lines[l1 + 1].text) && !BULLET_START.test(lines[l1 + 1].text)) l1++
    } else if (FIGURE.test(s)) k = 'figure'
    else if (s.startsWith('|')) {
      k = 'table'
      while (l1 + 1 < to && lines[l1 + 1].s.startsWith('|')) l1++
    } else if (s.startsWith('#') || s.startsWith('- ') || s.startsWith('* ')) k = 'raw'
    if (k === null) {
      if (p0 < 0) p0 = i
      p1 = i
      i++
      continue
    }
    flush()
    items.push({ k, l0: i, l1 })
    i = l1 + 1
  }
  flush()
  return items
}

// ---------------------------------------------------------------- phase 2: group

interface Group {
  k: ItemKind
  l0: number
  l1: number
  /** table: the widths line, the first and last row line, the caption line. part: the header line. */
  widths?: number
  rows?: [number, number]
  caption?: number
  header?: number
}

function widthsOf(s: string): number[] | null {
  const m = WIDTHS.exec(s)
  if (!m) return null
  const out = pySplit(m[1]).map(pyFloat)
  return out.some((n) => Number.isNaN(n)) ? null : out
}

function group(items: Item[], lines: Line[]): Group[] {
  const out: Group[] = []
  for (let n = 0; n < items.length; n++) {
    const it = items[n]
    const nx = items[n + 1]
    if (it.k === 'part') {
      if (nx && nx.k === 'header') {
        out.push({ k: 'part', l0: it.l0, l1: nx.l1, header: nx.l0 })
        n++
      } else out.push({ k: 'part', l0: it.l0, l1: it.l1 })
    } else if (it.k === 'widths' && nx && nx.k === 'table' && widthsOf(lines[it.l0].s)) {
      const g: Group = { k: 'table', l0: it.l0, l1: nx.l1, widths: it.l0, rows: [nx.l0, nx.l1] }
      n++
      const cap = items[n + 1]
      if (cap && cap.k === 'caption') {
        g.caption = cap.l0
        g.l1 = cap.l1
        n++
      }
      out.push(g)
    } else if (it.k === 'table') {
      const g: Group = { k: 'table', l0: it.l0, l1: it.l1, rows: [it.l0, it.l1] }
      if (nx && nx.k === 'caption') {
        g.caption = nx.l0
        g.l1 = nx.l1
        n++
      }
      out.push(g)
    } else if (it.k === 'widths' || it.k === 'header') {
      // A widths line not followed by a table, or a header comment not after a heading: kept verbatim.
      out.push({ k: 'raw', l0: it.l0, l1: it.l1 })
    } else if (it.k === 'caption') {
      // "A caption on its own, not after a table, parses as a paragraph."
      out.push({ k: 'para', l0: it.l0, l1: it.l1 })
    } else out.push({ k: it.k, l0: it.l0, l1: it.l1 })
  }
  return out
}

// ---------------------------------------------------------------- build

/** A span of source text, as offsets into the block's `src`. start === end is an insertion point. */
export interface Span { start: number; end: number }

/** What a tracked build records: where the derived numbers and each text field's characters are in `src`. */
export interface Tracking {
  derived: Span[]
  /** Field key ('text', 'caption', 'r:c') -> for each plain-text character, its offset in `src`. */
  fields: Map<string, number[]>
}

interface Seg { text: string; at: number }

/** Join segments with single spaces, as parse() joins stripped lines; offsets of the join spaces are -1. */
function joinSegs(segs: Seg[], track: boolean): { text: string; offs: number[] } {
  let text = ''
  const offs: number[] = []
  segs.forEach((g, k) => {
    if (k) {
      text += ' '
      if (track) offs.push(-1)
    }
    text += g.text
    if (track) for (let c = 0; c < g.text.length; c++) offs.push(g.at + c)
  })
  return { text, offs }
}

function inlineAt(s: string, offs: number[] | null, from: number, fields: Map<string, number[]> | null, key: string): Inline {
  const r = parseInlineTracked(s.slice(from))
  if (fields && offs) fields.set(key, r.plainOffs.map((o) => offs[from + o]))
  return r.runs
}

function lineSeg(line: Line, from = 0): Seg {
  return { text: line.s.slice(from), at: line.start + line.sOff + from }
}

/** The stripped text after a fixed prefix of `s`, and its offset in `s`. */
function afterPrefix(s: string, n: number): { text: string; at: number } {
  const rest = s.slice(n)
  return { text: pyStrip(rest), at: n + lstripIndex(rest) }
}

/** A caption whose text sits at offset `at` in the block's source. */
function captionOf(text: string, at: number, re: RegExp, track: Tracking | null): Caption {
  const pos = (k: number): number => at + k
  const m = re.exec(text) as (RegExpExecArray & { indices: [number, number][] }) | null
  if (m) {
    if (track) track.derived.push({ start: pos(m.indices[1][0]), end: pos(m.indices[1][1] - 1) + 1 })
    const from = m[2] !== undefined ? m.indices[2][0] : text.length
    const r = parseInlineTracked(text.slice(from))
    if (track) track.fields.set('caption', r.plainOffs.map((o) => pos(from + o)))
    return { number: m[1], text: r.runs }
  }
  if (track) track.derived.push({ start: pos(0), end: pos(0) })
  const r = parseInlineTracked(text)
  if (track) track.fields.set('caption', r.plainOffs.map((o) => pos(o)))
  return { number: null, text: r.runs }
}

type Built = Block extends infer T ? (T extends Block ? Omit<T, 'id'> : never) : never

/** One block from its group of lines. Offsets are into the text the lines were split from. */
function build(g: Group, lines: Line[], track: Tracking | null): Built {
  const first = lines[g.l0]
  const s = first.s
  const tr = !!track
  const fields = track ? track.fields : null
  switch (g.k) {
    case 'front':
      return { type: 'front', which: FRONT.exec(s)![1] as 'Preface' | 'Introduction' }
    case 'part': {
      const m = PART.exec(s) as RegExpExecArray & { indices: [number, number][] }
      const chapter = m[2] !== undefined
      const gi = chapter ? 2 : 3
      if (track) {
        const at = first.start + first.sOff
        track.derived.push({ start: at + m.indices[gi][0], end: at + m.indices[gi][1] })
      }
      const header = g.header !== undefined ? HEADER.exec(lines[g.header].s)![1] : ''
      return { type: 'part', kind: chapter ? 'chapter' : 'appendix', num: m[gi], title: m[4], header }
    }
    case 'band': {
      const t = afterPrefix(s, 3)
      const m = SECTION.exec(t.text) as (RegExpExecArray & { indices: [number, number][] }) | null
      const at = first.start + first.sOff + t.at
      if (m) {
        if (track) track.derived.push({ start: at + m.indices[1][0], end: at + m.indices[1][1] })
        return { type: 'band', section: true, numeral: m[1], title: parseInlineTracked(m[2]).runs }
      }
      return { type: 'band', section: false, numeral: null, title: parseInlineTracked(t.text).runs }
    }
    case 'subhead':
      return { type: 'subhead', text: parseInlineTracked(afterPrefix(s, 4).text).runs }
    case 'para': {
      const segs: Seg[] = []
      for (let k = g.l0; k <= g.l1; k++) segs.push(lineSeg(lines[k]))
      const j = joinSegs(segs, tr)
      const m = LABEL.exec(j.text)
      if (m) {
        if (track) track.derived.push({ start: j.offs[0], end: j.offs[m[1].length - 1] + 1 })
        const from = j.text.length - m[2].length
        return { type: 'para', numbered: true, label: m[1], text: inlineAt(j.text, tr ? j.offs : null, from, fields, 'text') }
      }
      return { type: 'para', numbered: false, label: null, text: inlineAt(j.text, tr ? j.offs : null, 0, fields, 'text') }
    }
    case 'note': {
      const segs: Seg[] = []
      for (let k = g.l0; k <= g.l1; k++) segs.push(lineSeg(lines[k], 2))
      const j = joinSegs(segs, tr)
      return { type: 'note', text: inlineAt(j.text, tr ? j.offs : null, 0, fields, 'text') }
    }
    case 'bullet': {
      const m = BULLET.exec(first.text)!
      const rest = m[2]
      const restAt = m[1].length + 2
      const segs: Seg[] = [{ text: pyStrip(rest), at: first.start + restAt + lstripIndex(rest) }]
      for (let k = g.l0 + 1; k <= g.l1; k++) segs.push(lineSeg(lines[k]))
      const j = joinSegs(segs, tr)
      return { type: 'bullet', level: m[1].length >= 2 ? 2 : 1, text: inlineAt(j.text, tr ? j.offs : null, 0, fields, 'text') }
    }
    case 'figure': {
      const m = FIGURE.exec(s) as RegExpExecArray & { indices: [number, number][] }
      const at = first.start + first.sOff
      const caption = captionOf(m[1], at + m.indices[1][0], FIGURE_NUMBER, track)
      return { type: 'figure', path: m[2], width: m[3] !== undefined ? pyInt(m[3]) : 100, caption }
    }
    case 'table': {
      const widths = g.widths !== undefined ? widthsOf(lines[g.widths].s) : null
      const rows: Inline[][] = []
      const [r0, r1] = g.rows!
      for (let k = r0; k <= r1; k++) {
        const line = lines[k]
        let a = 0
        let b = line.s.length
        while (a < b && line.s[a] === '|') a++
        while (b > a && line.s[b - 1] === '|') b--
        const pieces = line.s.slice(a, b).split('|')
        if (pieces.every((c) => SEPARATOR_CELL.test(pyStrip(c)))) continue
        const row: Inline[] = []
        let at = line.start + line.sOff + a
        pieces.forEach((piece, c) => {
          const text = pyStrip(piece)
          const r = parseInlineTracked(text)
          if (fields) {
            const o = at + lstripIndex(piece)
            fields.set(`${rows.length}:${c}`, r.plainOffs.map((x) => o + x))
          }
          row.push(r.runs)
          at += piece.length + 1
        })
        rows.push(row)
      }
      let caption: Caption | null = null
      if (g.caption !== undefined) {
        const cl = lines[g.caption]
        const t = afterPrefix(cl.s, 7)
        caption = captionOf(t.text, cl.start + cl.sOff + t.at, TABLE_NUMBER, track)
      }
      return { type: 'table', widths, rows, caption }
    }
    case 'pagebreak':
      return { type: 'pagebreak' }
    case 'comment': {
      let t = s.slice(4)
      if (t.endsWith('-->')) t = t.slice(0, -3)
      return { type: 'comment', text: pyStrip(t) }
    }
    default: {
      const parts: string[] = []
      for (let k = g.l0; k <= g.l1; k++) parts.push(lines[k].text)
      return { type: 'raw', text: parts.join('\n') }
    }
  }
}

// ---------------------------------------------------------------- documents

/** Derived numbers of each block as parsed, so the serializer can skip re-reading unchanged blocks. */
export const parsedDerived = new WeakMap<Block, string>()
const lineMaps = new WeakMap<PressDoc, Map<string, number>>()

/** The 1-based source line of each block of a document returned by parseTg (undefined for other documents). */
export function sourceLines(doc: PressDoc): ReadonlyMap<string, number> | undefined {
  return lineMaps.get(doc)
}

function parseMeta(lines: Line[]): { meta: MetaEntry[]; close: number } | null {
  if (!lines.length || lines[0].s !== '---') return null
  let close = -1
  for (let j = 1; j < lines.length; j++) {
    if (lines[j].text === '---') {
      close = j
      break
    }
  }
  if (close < 0) return null
  const meta: MetaEntry[] = []
  for (let j = 1; j < close; j++) {
    const raw = lines[j].text
    if (!lines[j].s || lines[j].s.startsWith('#')) continue
    const c = raw.indexOf(':')
    const key = c < 0 ? raw : raw.slice(0, c)
    const value = c < 0 ? '' : raw.slice(c + 1)
    meta.push({ key: pyStrip(key), value: pyStrip(value) })
  }
  return { meta, close }
}

export function metaKeyOf(meta: MetaEntry[]): string {
  return JSON.stringify(meta.map((e) => [e.key, e.value]))
}

/** Parse a TG Markdown file. Nothing is renumbered: the numbers are kept as written (see numbering.ts). */
export function parseTg(src: string, path: string | null = null): PressDoc {
  const bom = src.charCodeAt(0) === 0xfeff
  const body = bom ? src.slice(1) : src
  const lines = splitLines(body)
  const nl = body.indexOf('\n')
  const eol: '\n' | '\r\n' = nl > 0 && body.charCodeAt(nl - 1) === 13 ? '\r\n' : '\n'
  const fm = parseMeta(lines)
  const from = fm ? fm.close + 1 : 0
  const afterMeta = fm ? lines[fm.close].end : 0
  const groups = group(scan(lines, from, lines.length), lines)

  const blocks: Block[] = []
  const lineMap = new Map<string, number>()
  groups.forEach((g, n) => {
    const built = build(g, lines, null)
    const block = { id: newId('b_'), ...built } as Block
    block.src = body.slice(lines[g.l0].start, lines[g.l1].end)
    block.srcKey = contentKey(block)
    const nx = groups[n + 1]
    if (nx) {
      block.gapAfter = nx.l0 - g.l1 - 1
      block.gapSrc = body.slice(lines[g.l1].end, lines[nx.l0].start)
    } else {
      block.gapAfter = lines.length - g.l1 - 1
    }
    parsedDerived.set(block, derivedKey(block))
    lineMap.set(block.id, g.l0 + 1)
    blocks.push(block)
  })

  const doc: PressDoc = {
    version: 1,
    path,
    eol,
    bom,
    finalNewline: body.endsWith('\n'),
    meta: fm ? fm.meta : [],
    metaSrc: fm ? body.slice(lines[0].start, lines[fm.close].end) : null,
    blocks
  }
  if (fm) doc.metaKey = metaKeyOf(fm.meta)
  if (groups.length) {
    doc.lead = body.slice(afterMeta, lines[groups[0].l0].start)
    doc.tail = body.slice(lines[groups[groups.length - 1].l1].end)
  } else {
    doc.lead = body.slice(afterMeta)
    doc.tail = ''
  }
  lineMaps.set(doc, lineMap)
  return doc
}

/**
 * Parse TG Markdown blocks (no front matter), for ops and pasting. The blocks are new: fresh ids, no source,
 * derived numbers as written (ops reset them before renumbering).
 */
export function parseBlocks(markdown: string): Block[] {
  const body = markdown.charCodeAt(0) === 0xfeff ? markdown.slice(1) : markdown
  const lines = splitLines(body)
  return group(scan(lines, 0, lines.length), lines).map((g) => ({ id: newId('b_'), ...build(g, lines, null) }) as Block)
}

/**
 * Parse one block's `src` again with offsets tracked. Null when `src` is not exactly one block.
 */
export function analyzeSrc(src: string): { block: Block; tracking: Tracking } | null {
  const lines = splitLines(src)
  const groups = group(scan(lines, 0, lines.length), lines)
  if (groups.length !== 1 || groups[0].l0 !== 0 || lines[groups[0].l1].end !== src.length) return null
  const tracking: Tracking = { derived: [], fields: new Map() }
  const built = build(groups[0], lines, tracking)
  return { block: { id: '', ...built } as Block, tracking }
}

function groupCount(text: string): number {
  const lines = splitLines(text)
  return group(scan(lines, 0, lines.length), lines).length
}

/**
 * True when block text `b`, written on the line right after block text `a` with no blank line between, would
 * run into it (a paragraph absorbing the next paragraph's lines, a note the next note, a bullet an indented line,
 * a table the next table).
 */
export function runsTogether(a: string, b: string): boolean {
  return groupCount(`${a}\n${b}`) < groupCount(a) + groupCount(b)
}
