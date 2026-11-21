// Checks on a finished PDF, from the text and shapes pdf.js reads out of it. Ported from ClipWorks
// docs/user-guide/tools/check_guide.py (8c67469), whose positions and sizes it keeps, so what the original passes,
// this passes.
//
// Ported checks: the page number in the footer of every page after the cover; prohibited wording; a title band or
// an opening header stranded at a page bottom; the cover's contents against the pages where each part opens; the
// chapter and appendix sequence; every paragraph series (P-, I-, 1-, A-); references to paragraphs, chapters,
// appendixes and figures.
//
// This runs on any PDF, so it only reports what it can be sure of:
//   - The structure checks (footer numbers, bands and headers at a page bottom, contents, order, series,
//     references) need the Guide's shape: a cover with a CONTENT list. A PDF without one gets none of
//     them. `structure: 'guide'`, or a style with a cover, says a cover is expected and reports a missing one.
//   - Prohibited wording needs a word list, so it runs only when a style is given.
//
// Three more checks do not depend on the guide's shape, and run when they are asked for:
//   - `comment-leaked`: the text of an editorial comment or raw block of the source is in the PDF (`unpublished`).
//   - `pdf-untagged`, `pdf-no-language`, `pdf-no-title`: the PDF is not tagged, has no document language, or has no
//     title (`tagged`, when Tagged PDF was on for the export).

import type { Issue } from './rules'
import type { PressDoc } from '../tg/model'
import type { StyleManifest, WordRule } from '../styles/manifest'

// ---------------------------------------------------------------- input

/** One run of text as pdf.js reads it. Positions are in points from the top left of the page. */
export interface PdfTextItem {
  str: string
  /** Left edge of the run. */
  x: number
  /**
   * Distance from the top of the page to the top of the run's em box: the baseline less the font size times
   * (1 + descent). pdfplumber puts a character's top there too, within a point, and check_guide.py's numbers are
   * in its tops.
   */
  top: number
  /** Font size in points. */
  size: number
  /** 1-based. */
  page: number
  /** Advance width of the run. Without it, half the font size for each character is assumed. */
  width?: number
}

/** A filled rectangle, in the same coordinates as the text. `fill` is RGB, 0 to 1. */
export interface PdfRect {
  page: number
  x: number
  top: number
  width: number
  height: number
  fill: [number, number, number] | null
}

export interface PdfPageSize { width: number; height: number }

/** What the PDF says about itself, for the tagging checks. */
export interface PdfDocInfo {
  /** The PDF has a structure tree, or its MarkInfo says it is marked. */
  tagged: boolean
  /** The catalog's /Lang, or null. */
  language: string | null
  /** The title in the info dictionary, else the XMP packet's dc:title; null when neither has one. */
  title: string | null
  /** ViewerPreferences/DisplayDocTitle: true to show the title (not the file name) in the window; null when unstated. */
  displayDocTitle: boolean | null
}

export interface PdfContent {
  /** Every page, including those without text. */
  pages: PdfPageSize[]
  items: PdfTextItem[]
  /** Filled rectangles, when they could be read. Without them the band check can't see bands. */
  rects?: PdfRect[]
  /** The PDF's own statements about tagging, language and title, when they could be read. */
  info?: PdfDocInfo
}

export interface PdfCheckOptions {
  /** The style the document was exported with: its word lists, left margin and amber. */
  style?: StyleManifest
  /** Which word list. Default 'public'. */
  release?: 'public' | 'unit'
  /**
   * 'auto' (default): run the structure checks when the cover lists contents, or when the style has a cover.
   * 'guide': always run them. 'none': never.
   */
  structure?: 'auto' | 'guide' | 'none'
  /**
   * The text of every editorial comment and raw block of the source (see `unpublishedTexts`). Any of it found in
   * the PDF is a `comment-leaked` error.
   */
  unpublished?: readonly string[]
  /** Tagged PDF was on for this export: warn when the PDF is not tagged, or has no language or no title. */
  tagged?: boolean
}

// ---------------------------------------------------------------- output

export type PdfIssueCode =
  | 'page-number' | 'prohibited-word' | 'band-at-bottom' | 'header-at-bottom'
  | 'contents-missing' | 'contents-count' | 'contents-page'
  | 'chapter-order' | 'appendix-order' | 'label-sequence' | 'orphan-series' | 'broken-reference'
  | 'comment-leaked' | 'pdf-untagged' | 'pdf-no-language' | 'pdf-no-title'

/**
 * The source preflight's issue, for a page. `at.id` is `page-<n>` and `at.page` is n, so the Preflight pane can
 * take the reader to the page the way it takes them to a block for a source issue.
 */
export interface PdfIssue extends Omit<Issue, 'code' | 'at'> {
  code: PdfIssueCode
  at: Issue['at'] & { page: number }
}

export interface PdfSummary {
  pages: number
  chapters: number
  appendixes: number
  /** Labeled paragraphs found. */
  paragraphs: number
  /** Cross-references found (outside citations left out). */
  references: number
  /** True when the structure checks ran. */
  guide: boolean
}

export interface PdfCheckResult { errors: number; warnings: number; issues: PdfIssue[]; summary: PdfSummary }

// ---------------------------------------------------------------- constants (check_guide.py)

const DEFAULT_LEFT = 69.4 // left edge of the text block
const FOOTER_BAND = 42 // the footer sits within this many points of the bottom (check_guide.py: top >= 750 on Letter)
const BODY_TOP = 85 // lines above this are the running head
const LINE_PITCH = 14.2 // body leading; a larger gap above a line starts a paragraph
const HEADER_SIZE = 30 // opening headers of chapters and appendixes are larger than this
const FRONT_TITLE_SIZE = 19.5 // Preface and Introduction titles
const AMBER: [number, number, number] = [0.851, 0.537, 0.169] // the amber edge of every title band
const EXTERNAL = /\b(ATP|TC|FM|ADP|AR|GTA)\s?\d/ // citation of outside doctrine
const LABEL_AT_START = /^([PI]|\d+|[A-Z])-(\d+)\. /
const CONTENT_ROW = /^(?:(\d{2}|[A-Z]) )?(.+?) (\d+)$/

// ---------------------------------------------------------------- lines

export interface PdfLine { text: string; x: number; top: number; size: number }

const round1 = (n: number): number => Math.round(n * 10) / 10
const isBlank = (s: string): boolean => s.trim() === ''

/**
 * The text lines of one page, top to bottom: check_guide.py's `lines()`. Runs whose tops are within 1 pt share a
 * line (the monospaced page numbers sit a fraction of a point off the text beside them). A space is put between
 * runs that are more than 1.5 pt apart. A line's x and size are those of its leftmost run.
 */
export function pdfLines(items: readonly PdfTextItem[]): PdfLine[] {
  const ink = items.filter((it) => !isBlank(it.str)).sort((a, b) => a.top - b.top)
  const rows: { top: number; items: PdfTextItem[] }[] = []
  for (const it of ink) {
    const row = rows[rows.length - 1]
    if (row && it.top - row.top <= 1.0) row.items.push(it)
    else rows.push({ top: it.top, items: [it] })
  }
  // Runs of spaces (pdf.js writes the gap between two words as one) go to the line they sit on.
  for (const it of items) {
    if (it.str === '' || !isBlank(it.str)) continue
    let best: (typeof rows)[number] | null = null
    for (const row of rows) if (Math.abs(row.top - it.top) <= 1.0 && (!best || Math.abs(row.top - it.top) < Math.abs(best.top - it.top))) best = row
    best?.items.push(it)
  }
  return rows.map((row) => {
    const sorted = row.items.map((it, k) => ({ it, k })).sort((a, b) => a.it.x - b.it.x || a.k - b.k).map((e) => e.it)
    let text = ''
    let end = Number.NEGATIVE_INFINITY
    for (const it of sorted) {
      // A blank run is a word gap. pdf.js can give one a width far past the next word (a space inside a run whose
      // next glyph sits across the page, as in a contents row), so it counts as one space and at most one em.
      if (isBlank(it.str)) {
        if (text && !/\s$/.test(text)) text += ' '
        end = Math.max(end, it.x + Math.min(it.width ?? it.size, it.size))
        continue
      }
      if (end !== Number.NEGATIVE_INFINITY && it.x - end > 1.5 && !/\s$/.test(text) && !/^\s/.test(it.str)) text += ' '
      text += it.str
      end = Math.max(end, it.x + (it.width ?? it.str.length * it.size * 0.5))
    }
    const first = sorted.find((it) => !isBlank(it.str))!
    return { text: text.replace(/\s+/g, ' ').trim(), x: first.x, top: row.top, size: round1(first.size) }
  })
}

// ---------------------------------------------------------------- helpers

function hexToRgb(hex: string | undefined): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex ?? '')
  if (!m) return null
  const n = parseInt(m[1], 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

function isAmber(fill: PdfRect['fill'], amber: [number, number, number]): boolean {
  return !!fill && fill.every((c, k) => Math.abs(c - amber[k]) < 0.02)
}

function compile(r: WordRule): RegExp | null {
  try {
    return new RegExp(r.pattern, r.caseSensitive ? 'g' : 'gi')
  } catch {
    return null
  }
}

function pageIssue(code: PdfIssueCode, page: number, message: string, label?: string, severity: PdfIssue['severity'] = 'error'): PdfIssue {
  const at: PdfIssue['at'] = { id: `page-${page}`, page }
  if (label !== undefined) at.label = label
  return { code, severity, message, at }
}

const quote = (s: string): string => `"${s}"`
const list = (xs: readonly (string | number)[]): string => xs.join(', ')

function isRun(xs: readonly number[]): boolean {
  return xs.every((x, k) => x === k + 1)
}

const collapse = (s: string): string => s.replace(/\s+/g, ' ').trim()
/** A string shorter than this would turn up in any text by chance, so it can't show that a comment leaked. */
const MIN_LEAK = 5

/** The text of every editorial comment and raw block of a document: what must never be in its PDF. */
export function unpublishedTexts(doc: PressDoc): string[] {
  const out: string[] = []
  for (const b of doc.blocks) if ((b.type === 'comment' || b.type === 'raw') && collapse(b.text)) out.push(b.text)
  return out
}

/** Each text of `texts` that the pages contain, once, at the page where it first appears. */
function leaks(pages: PdfLine[][], texts: readonly string[]): PdfIssue[] {
  const pageText = pages.map((p) => collapse(p.map((l) => l.text).join(' ')))
  const full = pageText.join(' ')
  const starts: number[] = []
  let at = 0
  for (const t of pageText) {
    starts.push(at)
    at += t.length + 1
  }
  const out: PdfIssue[] = []
  const found = new Set<string>()
  /** True when `needle` is in the PDF text (and is reported, the first time). */
  const look = (needle: string): boolean => {
    if (needle.length < MIN_LEAK) return false
    if (found.has(needle)) return true
    const i = full.indexOf(needle)
    if (i < 0) return false
    found.add(needle)
    const page = starts.reduce((p, s, k) => (s <= i ? k + 1 : p), 1)
    const shown = needle.length > 60 ? `${needle.slice(0, 57)}...` : needle
    out.push(pageIssue('comment-leaked', page, `Page ${page}: the text of an editorial comment or raw block (${quote(shown)}) is in the PDF. These are never published; take the text out of the layout and export again.`, shown))
    return true
  }
  for (const raw of texts) {
    // A raw block may span several lines; if the whole of it isn't there, one of its lines may be.
    if (!look(collapse(raw)) && raw.includes('\n')) for (const line of raw.split('\n')) look(collapse(line))
  }
  return out
}

// ---------------------------------------------------------------- the checks

/** Run every check that applies to this PDF. See the header for which those are. */
export function preflightPdf(content: PdfContent, opts: PdfCheckOptions = {}): PdfCheckResult {
  let pageCount = content.pages.length
  for (const it of content.items) if (it.page > pageCount) pageCount = it.page
  const byPage: PdfTextItem[][] = Array.from({ length: pageCount }, () => [])
  for (const it of content.items) if (it.page >= 1 && it.page <= pageCount) byPage[it.page - 1].push(it)
  const pages = byPage.map(pdfLines)
  const issues: PdfIssue[] = []

  const style = opts.style
  const release = opts.release ?? 'public'
  const rules = (style?.words[release] ?? []).map((r) => ({ r, re: compile(r) })).filter((x): x is { r: WordRule; re: RegExp } => x.re !== null)
  const left = style?.page.margin.left ?? DEFAULT_LEFT
  const amber = hexToRgb(style?.colors.amber) ?? AMBER

  // Contents on the cover: rows between "CONTENT" and "STATUS", each [number] title page.
  const contents: { num: string; title: string; page: number }[] = []
  const cover = (pages[0] ?? []).map((l) => l.text)
  const start = cover.indexOf('CONTENT')
  if (start >= 0) {
    for (const t of cover.slice(start + 1)) {
      if (t === 'STATUS') break
      const m = CONTENT_ROW.exec(t)
      if (m) contents.push({ num: m[1] ?? '', title: m[2], page: parseInt(m[3], 10) })
    }
  }
  // The publication styles are not checked for structure: this port of check_guide.py would look for a CONTENT list
  // and an amber title band that those publications do not draw.
  const mode = style?.publication ? 'none' : (opts.structure ?? 'auto')
  const expected = mode === 'guide' || (mode === 'auto' && !!style?.structure.cover)
  const guide = mode !== 'none' && (contents.length > 0 || expected)

  const rectsByPage = new Map<number, PdfRect[]>()
  for (const r of content.rects ?? []) {
    const l = rectsByPage.get(r.page)
    if (l) l.push(r)
    else rectsByPage.set(r.page, [r])
  }

  // ---- page by page: footer number, wording, a band or header at the bottom
  pages.forEach((page, k) => {
    const n = k + 1
    const height = content.pages[k]?.height ?? content.pages[0]?.height ?? 792
    const footerTop = height - FOOTER_BAND
    if (guide && n > 1) {
      const footer = page.filter((l) => l.top >= footerTop).map((l) => l.text)
      if (!footer.some((t) => t === String(n) || t.endsWith(` ${n}`))) {
        issues.push(pageIssue('page-number', n, `Page ${n}: the page number in the footer is wrong or missing (the footer reads ${footer.length ? quote(footer.join(' / ')) : 'nothing'}). It should end with ${n}, counting the cover as page 1. Export again.`))
      }
    }
    if (rules.length) {
      const full = page.map((l) => l.text).join(' ')
      for (const { r, re } of rules) {
        re.lastIndex = 0
        let m: RegExpExecArray | null
        while ((m = re.exec(full)) !== null) {
          if (!m[0]) { re.lastIndex++; continue }
          issues.push(pageIssue('prohibited-word', n, `Page ${n}: ${quote(m[0])} is on the ${release} word list${r.why ? ` (${r.why.charAt(0).toLowerCase()}${r.why.slice(1)})` : ''}; reword it.`, m[0]))
        }
      }
    }
    // Nothing but the footer may follow a title band or an opening header.
    if (guide) {
      const body = page.filter((l) => BODY_TOP < l.top && l.top < footerTop)
      if (body.length && n < pageCount) {
        const last = body[body.length - 1]
        const band = (rectsByPage.get(n) ?? []).some((r) => isAmber(r.fill, amber) && r.width <= 4 && r.height >= 18 && r.top >= last.top - 25)
        if (band) {
          issues.push(pageIssue('band-at-bottom', n, `Page ${n}: a title band (${quote(last.text)}) is the last thing on the page. Move it to the next page, or keep it with the text after it.`, last.text))
        }
        if (last.size >= HEADER_SIZE) {
          issues.push(pageIssue('header-at-bottom', n, `Page ${n}: an opening header (${quote(last.text)}) is the last thing on the page. Move it to the next page, or keep it with the first paragraph after it.`, last.text))
        }
      }
    }
  })

  const summary: PdfSummary = { pages: pageCount, chapters: 0, appendixes: 0, paragraphs: 0, references: 0, guide }
  /** The checks that don't depend on the guide's shape, after the others. */
  const finish = (): PdfCheckResult => {
    if (opts.unpublished?.length) issues.push(...leaks(pages, opts.unpublished))
    if (opts.tagged && content.info) issues.push(...taggingIssues(content.info))
    return result(issues, summary)
  }
  if (!guide) return finish()

  // ---- parts, paragraph series and references, page by page
  const parts: { name: string; page: number }[] = []
  const series = new Map<string, { n: number[]; page: number }>()
  const refs: { page: number; kind: string; ref: string }[] = []
  pages.forEach((page, k) => {
    const n = k + 1
    let prevTop = 0
    for (const { text, x, top, size } of page) {
      if (n > 1 && size >= FRONT_TITLE_SIZE && (text.toUpperCase() === 'PREFACE' || text.toUpperCase() === 'INTRODUCTION')) {
        parts.push({ name: text.charAt(0).toUpperCase() + text.slice(1).toLowerCase(), page: n })
      } else if (n > 1 && size >= HEADER_SIZE) {
        parts.push({ name: text, page: n })
      } else if (Math.abs(x - left) < 1 && top - prevTop > LINE_PITCH + 0.5) {
        const m = LABEL_AT_START.exec(text)
        if (m) {
          const s = series.get(m[1])
          if (s) s.n.push(parseInt(m[2], 10))
          else series.set(m[1], { n: [parseInt(m[2], 10)], page: n })
        }
      }
      prevTop = top
    }
    const text = page.map((l) => l.text).join(' ').replace(/\s+/g, ' ')
    const re = /(paragraphs?|Chapters?|Appendix|Figure) ([A-Z0-9]+(?:-\d+)?)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      const sentence = text.slice(0, m.index).split(/\.\s/).pop() ?? ''
      if (!EXTERNAL.test(sentence)) refs.push({ page: n, kind: m[1].replace(/s+$/, '').toLowerCase(), ref: m[2] })
    }
  })

  const chapters = contents.filter((c) => /^\d+$/.test(c.num)).map((c) => parseInt(c.num, 10))
  const appendixes = contents.filter((c) => /^[A-Z]$/.test(c.num)).map((c) => c.num)
  summary.chapters = chapters.length
  summary.appendixes = appendixes.length
  summary.paragraphs = [...series.values()].reduce((n, s) => n + s.n.length, 0)
  summary.references = refs.length

  if (!isRun(chapters)) {
    issues.push(pageIssue('chapter-order', 1, `The contents list the chapters as ${list(chapters)}; they must run 1 to ${chapters.length} in order.`))
  }
  if (appendixes.some((a, k) => a !== String.fromCharCode(65 + k))) {
    issues.push(pageIssue('appendix-order', 1, `The contents list the appendixes as ${list(appendixes)}; they must run A, B, C... in order.`))
  }
  for (const [prefix, s] of series) {
    if (!isRun(s.n)) {
      issues.push(pageIssue('label-sequence', s.page, `Paragraph series ${prefix}- is not consecutive: ${list(s.n)}. Labels run ${prefix}-1, ${prefix}-2... with no gaps; renumber the document and export again.`, `${prefix}-`))
    }
    if (!contents.length) continue // without the contents list, which series have a part is not known
    if (/^\d+$/.test(prefix) && !chapters.includes(parseInt(prefix, 10))) {
      issues.push(pageIssue('orphan-series', s.page, `Paragraphs ${prefix}-x have no Chapter ${prefix}. Check that the contents list it.`, `${prefix}-`))
    }
    if (/^[A-Z]$/.test(prefix) && !('PI' + appendixes.join('')).includes(prefix)) {
      issues.push(pageIssue('orphan-series', s.page, `Paragraphs ${prefix}-x have no Appendix ${prefix}. Check that the contents list it.`, `${prefix}-`))
    }
  }

  const figures = new Set<string>()
  for (const page of pages) {
    for (const l of page) {
      const m = /^Figure ([A-Z0-9]+-\d+)\. /.exec(l.text)
      if (m) figures.add(m[1])
    }
  }
  for (const { page, kind, ref } of refs) {
    const pm = kind === 'paragraph' ? /^([PI]|\d+|[A-Z])-(\d+)$/.exec(ref) : null
    if (pm) {
      if (!(series.get(pm[1])?.n ?? []).includes(parseInt(pm[2], 10))) {
        issues.push(pageIssue('broken-reference', page, `Page ${page}: the reference to paragraph ${ref} points at nothing. Correct the reference or restore the paragraph.`, ref))
      }
    } else if (!contents.length) {
      continue // chapters and appendixes can't be told from the contents list
    } else if (kind === 'chapter' && /^\d+$/.test(ref)) {
      if (!chapters.includes(parseInt(ref, 10))) issues.push(pageIssue('broken-reference', page, `Page ${page}: the reference to Chapter ${ref} points at nothing. Correct the reference or restore the chapter.`, ref))
    } else if (kind === 'appendix' && ref.length === 1) {
      if (!appendixes.includes(ref)) issues.push(pageIssue('broken-reference', page, `Page ${page}: the reference to Appendix ${ref} points at nothing. Correct the reference or restore the appendix.`, ref))
    } else if (kind === 'figure' && ref.includes('-')) {
      if (!figures.has(ref)) issues.push(pageIssue('broken-reference', page, `Page ${page}: the reference to Figure ${ref} points at nothing. Correct the reference or restore the figure.`, ref))
    }
  }

  // ---- the contents against where each part opens
  if (contents.length) {
    if (contents.length !== parts.length) {
      issues.push(pageIssue('contents-count', 1, `The cover lists ${contents.length} parts but ${parts.length} open in the document (${list(parts.map((p) => p.name))}). Check that each part's heading and header words are in place.`))
    }
    contents.slice(0, parts.length).forEach((c, k) => {
      const opened = parts[k]
      if (c.page !== opened.page) {
        issues.push(pageIssue('contents-page', 1, `Contents: ${c.num ? `${c.num} ` : ''}${quote(c.title)} is listed on page ${c.page}, but ${quote(opened.name)} opens on page ${opened.page}. Export again so the contents are rebuilt.`, c.title))
      }
    })
  } else {
    const what = style ? `The ${style.name} style puts one on the cover` : 'A guide has one on the cover'
    issues.push(pageIssue('contents-missing', 1, `The cover has no contents list (no CONTENT heading with rows under it). ${what}; check the cover and export again.`))
  }
  return finish()
}

/** The warnings for a PDF that should be tagged, and has a language and a title. */
function taggingIssues(info: PdfDocInfo): PdfIssue[] {
  const out: PdfIssue[] = []
  if (!info.tagged) {
    out.push(pageIssue('pdf-untagged', 1, 'The PDF is not tagged, so a screen reader has no structure to follow. Turn on Tagged PDF in the Export pane and export again.', undefined, 'warning'))
  }
  if (!info.language) {
    out.push(pageIssue('pdf-no-language', 1, 'The PDF does not say what language it is in, so a screen reader may read it in the wrong one. Export again with Tagged PDF on; if the PDF still has none, set the language in the document properties.', undefined, 'warning'))
  }
  if (!info.title?.trim()) {
    out.push(pageIssue('pdf-no-title', 1, 'The PDF has no title, so a reader shows its file name. Give the document a title in its front matter and export again.', undefined, 'warning'))
  } else if (info.displayDocTitle === false) {
    out.push(pageIssue('pdf-no-title', 1, 'The PDF has a title but is set to show its file name instead. Export again so the title shows in the window.', undefined, 'warning'))
  }
  return out
}

function result(issues: PdfIssue[], summary: PdfSummary): PdfCheckResult {
  return {
    errors: issues.filter((i) => i.severity === 'error').length,
    warnings: issues.filter((i) => i.severity === 'warning').length,
    issues,
    summary
  }
}
