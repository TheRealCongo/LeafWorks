// Inline text: a port of build_guide.py's inline().
//
//   text = re.sub(r"\[(.+?)\]\((https?://[^)\s]+)\)", '<a href="\2" ...>\1</a>', text)
//   text = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", text)
//   text = re.sub(r"(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])", r"<i>\1</i>", text)
//
// The three substitutions run in that order on one string, so a later one can match across the tags an earlier
// one inserted. To reproduce that exactly, each tag is replaced by one sentinel character that, like the `>` and
// `<` that end and start a real tag, is neither a word character, a `*`, nor whitespace. The result is then
// walked tag by tag into runs. (The HTML escaping inline() does first changes no match: it only turns one
// non-word character into several.) One known difference: inline() can also match a `*` inside a link's URL,
// because the URL is copied into the tag; that produces markup reportlab rejects, so no file build_guide.py
// accepts has it.

import type { Inline, Mark, Run } from './model'
import { PY_WORD, PY_WS } from './pytext'

const LINK_RE = new RegExp(`\\[([^\\n]+?)\\]\\((https?://[^)${PY_WS}]+)\\)`, 'g')
const BOLD_RE = /\*\*([^\n]+?)\*\*/g
const ITALIC_RE = new RegExp(`(?<![${PY_WORD}*])\\*(?![${PY_WS}])([^\\n]+?)(?<![${PY_WS}])\\*(?![${PY_WORD}*])`, 'gu')

// Private-use sentinels. A sentinel is told apart from a private-use character in the text by its offset (-1).
const B_OPEN = '\uf8f0'
const B_CLOSE = '\uf8f1'
const I_OPEN = '\uf8f2'
const I_CLOSE = '\uf8f3'
const A_CLOSE = '\uf8f4'
const A_BASE = 0xe000 // link k opens with U+E000 + k

interface Tracked { s: string; offs: number[] }

function substitute(t: Tracked, re: RegExp, kind: 'link' | 'bold' | 'italic', urls: string[]): Tracked {
  re.lastIndex = 0
  let out = ''
  const offs: number[] = []
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(t.s)) !== null) {
    const start = m.index
    const end = start + m[0].length
    out += t.s.slice(last, start)
    for (let k = last; k < start; k++) offs.push(t.offs[k])
    let g1s: number, g1e: number, open: string, close: string
    if (kind === 'link') {
      g1s = start + 1
      g1e = g1s + m[1].length
      open = String.fromCharCode(A_BASE + urls.length)
      close = A_CLOSE
      urls.push(m[2])
    } else if (kind === 'bold') {
      g1s = start + 2
      g1e = end - 2
      open = B_OPEN
      close = B_CLOSE
    } else {
      g1s = start + 1
      g1e = end - 1
      open = I_OPEN
      close = I_CLOSE
    }
    out += open
    offs.push(-1)
    out += t.s.slice(g1s, g1e)
    for (let k = g1s; k < g1e; k++) offs.push(t.offs[k])
    out += close
    offs.push(-1)
    last = end
  }
  if (last === 0) return t
  out += t.s.slice(last)
  for (let k = last; k < t.s.length; k++) offs.push(t.offs[k])
  return { s: out, offs }
}

function marksOf(bold: boolean, italic: boolean): Mark[] | undefined {
  if (bold && italic) return ['bold', 'italic']
  if (bold) return ['bold']
  if (italic) return ['italic']
  return undefined
}

function makeRun(text: string, marks: Mark[] | undefined, href: string | undefined): Run {
  const r: Run = { text }
  if (marks) r.marks = marks
  if (href !== undefined) r.href = href
  return r
}

/** Inline parse that also returns, for each character of the plain text, its offset in `s`. */
export function parseInlineTracked(s: string): { runs: Inline; plainOffs: number[] } {
  if (s.indexOf('*') < 0 && s.indexOf('[') < 0) {
    const plainOffs = new Array<number>(s.length)
    for (let i = 0; i < s.length; i++) plainOffs[i] = i
    return { runs: s ? [{ text: s }] : [], plainOffs }
  }
  const offs0 = new Array<number>(s.length)
  for (let i = 0; i < s.length; i++) offs0[i] = i
  const urls: string[] = []
  let t: Tracked = { s, offs: offs0 }
  t = substitute(t, LINK_RE, 'link', urls)
  t = substitute(t, BOLD_RE, 'bold', urls)
  t = substitute(t, ITALIC_RE, 'italic', urls)

  const runs: Run[] = []
  const plainOffs: number[] = []
  let bold = 0
  let italic = 0
  const hrefs: string[] = []
  let cur = ''
  let curKey = ''
  let curMarks: Mark[] | undefined
  let curHref: string | undefined
  const flush = (): void => {
    if (cur) runs.push(makeRun(cur, curMarks, curHref))
    cur = ''
  }
  for (let i = 0; i < t.s.length; i++) {
    if (t.offs[i] === -1) {
      const ch = t.s[i]
      if (ch === B_OPEN) bold++
      else if (ch === B_CLOSE) bold = Math.max(0, bold - 1)
      else if (ch === I_OPEN) italic++
      else if (ch === I_CLOSE) italic = Math.max(0, italic - 1)
      else if (ch === A_CLOSE) hrefs.pop()
      else hrefs.push(urls[t.s.charCodeAt(i) - A_BASE])
      continue
    }
    const href = hrefs.length ? hrefs[hrefs.length - 1] : undefined
    const key = `${bold > 0 ? 1 : 0}${italic > 0 ? 1 : 0}${href ?? '\u0000'}`
    if (key !== curKey) {
      flush()
      curKey = key
      curMarks = marksOf(bold > 0, italic > 0)
      curHref = href
    }
    cur += t.s[i]
    plainOffs.push(t.offs[i])
  }
  flush()
  return { runs, plainOffs }
}

/** TG inline markup to runs: `**bold**`, `*italic*` and `[text](https://...)`; everything else is literal. */
export function parseInline(s: string): Inline {
  return parseInlineTracked(s).runs
}

/** The text without marks. */
export function plainText(i: Inline): string {
  let s = ''
  for (const r of i) s += r.text
  return s
}

function hasMark(r: Run, m: Mark): boolean {
  return !!r.marks && r.marks.includes(m)
}

function sameStyle(a: Run, b: Run): boolean {
  return hasMark(a, 'bold') === hasMark(b, 'bold') && hasMark(a, 'italic') === hasMark(b, 'italic') && a.href === b.href
}

/** Merge neighbouring runs with the same marks and link, drop empty runs, and put marks in canonical order. */
export function normalizeInline(i: Inline): Inline {
  const out: Run[] = []
  for (const r of i) {
    if (!r.text) continue
    const run = makeRun(r.text, marksOf(hasMark(r, 'bold'), hasMark(r, 'italic')), r.href)
    const prev = out[out.length - 1]
    if (prev && sameStyle(prev, run)) out[out.length - 1] = makeRun(prev.text + run.text, prev.marks, prev.href)
    else out.push(run)
  }
  return out
}

type Prop = 'link' | 'bold' | 'italic'

function has(r: Run, p: Prop, href: string | undefined): boolean {
  if (p === 'link') return r.href !== undefined && r.href === href
  return hasMark(r, p)
}

/**
 * Write runs[from, to) with the marks in `open` already applied by an enclosing wrapper. At each run the mark
 * that spans the most runs becomes the outer wrapper, so `**see [the site](url)**` is written back as it was
 * read, not as `**see **[**the site**](url)`.
 */
function writeRuns(runs: Run[], from: number, to: number, open: ReadonlySet<Prop>): string {
  let s = ''
  let i = from
  while (i < to) {
    const r = runs[i]
    let best: Prop | null = null
    let bestEnd = i
    for (const p of ['link', 'bold', 'italic'] as const) {
      if (open.has(p) || !has(r, p, r.href)) continue
      let j = i
      while (j < to && has(runs[j], p, r.href)) j++
      if (j > bestEnd) {
        best = p
        bestEnd = j
      }
    }
    if (!best) {
      s += r.text
      i++
      continue
    }
    const inner = writeRuns(runs, i, bestEnd, new Set([...open, best]))
    s += best === 'link' ? `[${inner}](${r.href})` : best === 'bold' ? `**${inner}**` : `*${inner}*`
    i = bestEnd
  }
  return s
}

/**
 * Runs to TG inline markup. TG has no escapes, so a few run lists cannot be written in a form that reads back the
 * same (italic touching a letter, a literal `**` in plain text...). `inlineRoundTrips` tells them apart.
 */
export function serializeInline(i: Inline): string {
  const runs = normalizeInline(i)
  return writeRuns(runs, 0, runs.length, new Set())
}

export function inlineEquals(a: Inline, b: Inline): boolean {
  const x = normalizeInline(a)
  const y = normalizeInline(b)
  if (x.length !== y.length) return false
  for (let k = 0; k < x.length; k++) if (x[k].text !== y[k].text || !sameStyle(x[k], y[k])) return false
  return true
}

/** True when serializeInline(i) reads back as the same runs. */
export function inlineRoundTrips(i: Inline): boolean {
  return inlineEquals(parseInline(serializeInline(i)), i)
}
