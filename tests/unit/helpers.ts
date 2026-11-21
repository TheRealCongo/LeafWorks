// Shared test helpers: fixture paths, the spec's parity mapping, and doc comparison.

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Block, Inline, PressDoc, Run } from '@shared/tg/model'
import { normalizeInline, serializeInline } from '@shared/tg/inline'

export const FIXTURES = join(__dirname, '../fixtures')
export const TG = join(FIXTURES, 'tg')
export const GUIDE_DIR = join(FIXTURES, 'studio-guide')
export const GUIDE_PATH = join(GUIDE_DIR, 'ClipWorks User Guide.md')

/** The file as a string, BOM and CR kept. */
export function read(path: string): string {
  return readFileSync(path, 'utf8')
}

export const guideText = (): string => read(GUIDE_PATH)

export function tgFixtures(): string[] {
  return readdirSync(TG).filter((f) => f.endsWith('.md')).sort()
}

// ---------------------------------------------------------------- parity mapping (tg-markdown.md, Parity test)

export type ParityBlock = [string, unknown]
export interface Parity { meta: Record<string, string>; blocks: ParityBlock[] }

function caption(number: string | null, text: Inline, word: string): string {
  const t = serializeInline(text)
  if (number === null) return t
  return t ? `${word} ${number}. ${t}` : `${word} ${number}.`
}

/** Press's blocks in build_guide.py's shape, as the spec's Parity test table maps them. */
export function toParity(doc: PressDoc): Parity {
  const meta: Record<string, string> = {}
  for (const e of doc.meta) meta[e.key] = e.value
  const blocks: ParityBlock[] = []
  for (const b of doc.blocks) {
    switch (b.type) {
      case 'para': {
        const t = serializeInline(b.text)
        blocks.push(['para', b.numbered ? `${b.label}. ${t}` : t])
        break
      }
      case 'front': blocks.push(['front', b.which]); break
      case 'part': {
        const ident = `${b.kind === 'chapter' ? 'CHAPTER' : 'APPENDIX'} ${b.num}`
        blocks.push(['part', b.header ? [ident, b.title, b.header] : [ident, b.title]])
        break
      }
      case 'band': blocks.push(['band', b.section ? `Section ${b.numeral} - ${serializeInline(b.title)}` : serializeInline(b.title)]); break
      case 'subhead': blocks.push(['subhead', serializeInline(b.text)]); break
      case 'note': blocks.push(['note', serializeInline(b.text)]); break
      case 'bullet': blocks.push(['bullet', [b.level, serializeInline(b.text)]]); break
      case 'figure': blocks.push(['figure', [caption(b.caption.number, b.caption.text, 'Figure'), b.path, b.width]]); break
      case 'table':
        if (b.widths) blocks.push(['widths', b.widths])
        blocks.push(['table', b.rows.map((r) => r.map(serializeInline))])
        if (b.caption) blocks.push(['caption', caption(b.caption.number, b.caption.text, 'Table')])
        break
      case 'pagebreak': blocks.push(['pagebreak', null]); break
      case 'comment':
      case 'raw':
        break
    }
  }
  return { meta, blocks }
}

// ---------------------------------------------------------------- comparing docs

/** A block without its identity, source and spacing, for "equal ignoring src, srcKey, gapAfter and ids". */
export function bare(b: Block): Record<string, unknown> {
  const { id: _i, src: _s, srcKey: _k, gapAfter: _g, gapSrc: _gs, danglingRefs: _d, ...rest } = b
  const out: Record<string, unknown> = { ...rest }
  for (const [k, v] of Object.entries(out)) {
    if (k === 'text' || k === 'title') out[k] = Array.isArray(v) ? normalizeInline(v as Inline) : v
  }
  if (b.type === 'table') out.rows = b.rows.map((r) => r.map(normalizeInline))
  if (b.type === 'table' && b.caption) out.caption = { ...b.caption, text: normalizeInline(b.caption.text) }
  if (b.type === 'figure') out.caption = { ...b.caption, text: normalizeInline(b.caption.text) }
  return out
}

export function bareDoc(d: PressDoc): Record<string, unknown> {
  return { eol: d.eol, bom: d.bom, finalNewline: d.finalNewline, meta: d.meta, blocks: d.blocks.map(bare) }
}

// ---------------------------------------------------------------- reading build_guide.py's inline() output

/** Runs from the reportlab markup inline() produces (<b>, <i>, <a href>, &amp; &lt; &gt;). */
export function runsFromReportlab(html: string): Inline {
  const runs: Run[] = []
  let bold = 0
  let italic = 0
  const hrefs: string[] = []
  let i = 0
  const push = (ch: string): void => {
    const marks = bold && italic ? ['bold', 'italic'] : bold ? ['bold'] : italic ? ['italic'] : undefined
    const r: Run = { text: ch }
    if (marks) r.marks = marks as Run['marks']
    if (hrefs.length) r.href = hrefs[hrefs.length - 1]
    runs.push(r)
  }
  while (i < html.length) {
    const rest = html.slice(i)
    let m: RegExpExecArray | null
    if ((m = /^<a href="([^"]*)" color="#1f4e9c">/.exec(rest))) { hrefs.push(m[1]); i += m[0].length; continue }
    if (rest.startsWith('</a>')) { hrefs.pop(); i += 4; continue }
    if (rest.startsWith('<b>')) { bold++; i += 3; continue }
    if (rest.startsWith('</b>')) { bold = Math.max(0, bold - 1); i += 4; continue }
    if (rest.startsWith('<i>')) { italic++; i += 3; continue }
    if (rest.startsWith('</i>')) { italic = Math.max(0, italic - 1); i += 4; continue }
    if (rest.startsWith('&amp;')) { push('&'); i += 5; continue }
    if (rest.startsWith('&lt;')) { push('<'); i += 4; continue }
    if (rest.startsWith('&gt;')) { push('>'); i += 4; continue }
    push(html[i])
    i++
  }
  return normalizeInline(runs)
}

/** Deep-freeze, to prove ops never change their input. */
export function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o)
    for (const v of Object.values(o as Record<string, unknown>)) deepFreeze(v)
  }
  return o
}

/**
 * A line diff: the 1-based numbers of lines only in `a` (removed) and only in `b` (added), from a longest common
 * subsequence. A line edited in place shows as one removed and one added line.
 */
export function lineDiff(a: string, b: string): { removed: number[]; added: number[] } {
  const x = a.split('\n')
  const y = b.split('\n')
  const n = x.length
  const m = y.length
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const removed: number[] = []
  const added: number[] = []
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) { i++; j++ }
    else if (j < m && (i === n || dp[i][j + 1] >= dp[i + 1][j])) added.push(++j)
    else removed.push(++i)
  }
  return { removed, added }
}
