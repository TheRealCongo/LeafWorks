// PressDoc to the HTML a style receives (docs/spec/files.md, "The HTML a style receives").
//
// The output is one <article class="doc">. Block ids are the PressDoc's own, so they are stable for as long as the
// document is open, and links between blocks (`#id`) keep working while the user edits.
//
// A paragraph label is `<span class="label">1-1.</span> ` and one ordinary space. Never a non-breaking space:
// Chromium keeps U+00A0 in the PDF text as it is, and check_guide.py's label pattern wants a plain space. The
// style adds the wider gap in CSS (a margin on `.label`).
//
// cover.html is a template. `{{name}}` is replaced in one pass (what a value contains is never expanded again):
//   {{contents}}         the contents list: <a class="toc" href="#id" data-num="01">Title</a>, one per front part
//                        and part (data-num: 01, 02... for chapters, A, B... for appendixes, empty for front parts)
//   {{cover_title}}      cover_title split on "|": <span class="line">USER GUIDE</span><span class="line">...
//   {{cover_title_text}} cover_title with each "|" turned into two spaces, as the running footer shows it
//   {{authority}}        the authority text with TG inline markup (**bold**, *italic*, links)
//   {{logo}}             <img class="logo" src="..." alt=""> from cover_logo, or nothing without one
//   {{<key>}}            any other front-matter key, escaped (title, cover_subtitle, date, author...)
// A key the document does not have becomes nothing.
//
// A style that sets `publication` (the two publication styles) gets, in place of that default cover, the template in
// PUBLICATION_COVERS, and a running header element first in the article; the placeholders it adds are
//   {{contents_ident}}   the contents rows named by part (Preface, Chapter 1, Appendix A) instead of by title
//   {{memo_contents}}    the memorandum's CONTENTS label and rows (numbered headings and appendixes); nothing for `contents: no`
//   {{unit}}             the `unit` key: the unit name on the training guide cover

import type { Block, Inline, PressDoc } from './model'
import { getMeta } from './model'
import { parseInline, plainText } from './inline'
import { findRefs } from './refs'
import { docUrl } from '../docUrl'
import { releaseOf } from '../styles/manifest'
import type { StyleManifest } from '../styles/manifest'

export interface HtmlOptions {
  /**
   * The style's cover.html. Left out, a style with `structure.cover` gets a plain built-in cover; `null` or an
   * empty string means no cover at all.
   */
  cover?: string | null
  /**
   * Turns a figure path, as written in the document, into the URL of its image. By default a document that has
   * a path gets `press-doc://` URLs (main serves the folder beside the document); a document without one keeps
   * the path as written.
   */
  imageUrl?: (path: string) => string
  /**
   * Alt text for the figures, by the figure's path as written in the document (the sidecar keeps these). A figure
   * with none gets `alt=""`.
   */
  alt?: Readonly<Record<string, string>>
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** A span of an inline's plain text that links to another block. */
export interface RefLink { start: number; end: number; id: string }

function runHtml(text: string, marks: readonly string[] | undefined, href: string | undefined): string {
  let s = escapeHtml(text)
  if (marks?.includes('italic')) s = `<em>${s}</em>`
  if (marks?.includes('bold')) s = `<strong>${s}</strong>`
  if (href && /^https?:\/\//.test(href)) s = `<a href="${escapeHtml(href)}">${s}</a>`
  return s
}

/**
 * Runs to HTML: <strong>, <em> and <a href> (http and https only). `links` turn spans of the plain text into
 * `<a class="ref" href="#id">`; a span that touches an outside link is left alone, since anchors cannot nest.
 */
export function inlineHtml(i: Inline, links: readonly RefLink[] = []): string {
  if (!links.length) {
    let out = ''
    for (const r of i) out += runHtml(r.text, r.marks, r.href)
    return out
  }
  const starts = new Map<number, RefLink>()
  const ends = new Set<number>()
  const cuts = new Set<number>()
  for (const l of links) {
    starts.set(l.start, l)
    ends.add(l.end)
    cuts.add(l.start).add(l.end)
  }
  let out = ''
  let pos = 0
  for (const r of i) {
    const runEnd = pos + r.text.length
    let from = pos
    const stops = [...cuts].filter((c) => c > pos && c < runEnd).sort((a, b) => a - b)
    for (const to of [...stops, runEnd]) {
      if (to === from) continue
      const open = starts.get(from)
      if (open) out += `<a class="ref" href="#${escapeHtml(open.id)}">`
      out += runHtml(r.text.slice(from - pos, to - pos), r.marks, r.href)
      if (ends.has(to)) out += '</a>'
      from = to
    }
    pos = runEnd
  }
  return out
}

// ---------------------------------------------------------------- references as links

/** Where in a block a link span sits. */
function fieldKey(field: 'text' | 'caption' | { row: number; col: number }): string {
  return typeof field === 'string' ? field : `r${field.row}c${field.col}`
}

/**
 * The link spans for every reference that names a block, by `<block id>|<field>`. A reference with one label
 * ("paragraph 1-1", "Chapter 10") links its whole phrase. A list ("paragraphs 1-21 and 1-22", "Chapters 2
 * through 9") links each label to its own block. A reference that names nothing, or that preflight reports as
 * dangling, is plain text.
 */
function refLinks(doc: PressDoc): Map<string, RefLink[]> {
  const byId = new Map(doc.blocks.map((b) => [b.id, b]))
  const groups = new Map<string, ReturnType<typeof findRefs>>()
  for (const r of findRefs(doc)) {
    const k = `${r.id}|${fieldKey(r.field)}|${r.phrase.start}`
    const g = groups.get(k)
    if (g) g.push(r)
    else groups.set(k, [r])
  }
  const out = new Map<string, RefLink[]>()
  for (const g of groups.values()) {
    const live = g.filter((r) => r.target !== null && !byId.get(r.id)?.danglingRefs?.includes(r.key))
    if (!live.length) continue
    const spans: RefLink[] =
      g.length === 1
        ? [{ start: g[0].phrase.start, end: g[0].phrase.end, id: live[0].target! }]
        : live.map((r) => ({ start: r.start, end: r.end, id: r.target! }))
    const key = `${g[0].id}|${fieldKey(g[0].field)}`
    const list = out.get(key)
    if (list) list.push(...spans)
    else out.set(key, spans)
  }
  for (const list of out.values()) list.sort((a, b) => a.start - b.start)
  return out
}

/** Spans that fall inside an outside link are dropped: an <a> inside an <a> is not valid HTML. */
function usable(i: Inline, spans: RefLink[] | undefined): RefLink[] {
  if (!spans?.length) return []
  const bounds: { from: number; to: number }[] = []
  let pos = 0
  for (const r of i) {
    if (r.href) bounds.push({ from: pos, to: pos + r.text.length })
    pos += r.text.length
  }
  return spans.filter((s) => !bounds.some((b) => s.start < b.to && s.end > b.from))
}

// ---------------------------------------------------------------- blocks

interface Ctx {
  links: Map<string, RefLink[]>
  image: (path: string) => string
  alt: (path: string) => string
}

function text(ctx: Ctx, b: Block, field: 'text' | 'caption' | { row: number; col: number }, i: Inline): string {
  return inlineHtml(i, usable(i, ctx.links.get(`${b.id}|${fieldKey(field)}`)))
}

/** `1/3` of 100 as "33.3333": at most four decimals, none when whole. */
function percent(n: number): string {
  return String(Math.round(n * 10000) / 10000)
}

function tableHtml(ctx: Ctx, b: Extract<Block, { type: 'table' }>): string {
  if (!b.rows.length) return ''
  const cols = b.rows[0].length
  const widths = b.widths && b.widths.length === cols && b.widths.every((w) => w > 0) ? b.widths : Array<number>(cols).fill(1)
  const total = widths.reduce((x, y) => x + y, 0)
  const colgroup = cols ? `<colgroup>${widths.map((w) => `<col style="width:${percent((100 * w) / total)}%">`).join('')}</colgroup>` : ''
  const cell = (tag: 'th' | 'td', c: Inline, row: number, col: number): string => `<${tag}>${text(ctx, b, { row, col }, c)}</${tag}>`
  const head = `<thead><tr>${b.rows[0].map((c, k) => cell('th', c, 0, k)).join('')}</tr></thead>`
  const body = `<tbody>${b.rows.slice(1).map((r, n) => `<tr>${r.map((c, k) => cell('td', c, n + 1, k)).join('')}</tr>`).join('')}</tbody>`
  const number = b.caption?.number
  const cap = b.caption ? `<figcaption>${number ? `Table ${escapeHtml(number)}. ` : ''}${text(ctx, b, 'caption', b.caption.text)}</figcaption>` : ''
  return `<figure class="table" id="${escapeHtml(b.id)}"${number ? ` data-number="${escapeHtml(number)}"` : ''}><table>${colgroup}${head}${body}</table>${cap}</figure>`
}

function blockHtml(ctx: Ctx, b: Block, prev: Block | undefined, next: Block | undefined, deck: boolean): string {
  const id = escapeHtml(b.id)
  switch (b.type) {
    case 'band':
      return b.section
        ? `<h2 class="band" id="${id}" data-numeral="${escapeHtml(b.numeral ?? '')}">Section ${escapeHtml(b.numeral ?? '')} - ${inlineHtml(b.title)}</h2>`
        : `<h2 class="band" id="${id}">${inlineHtml(b.title)}</h2>`
    case 'subhead':
      return `<h3 class="subhead" id="${id}">${inlineHtml(b.text)}</h3>`
    case 'para': {
      const body = text(ctx, b, 'text', b.text)
      const leadIn = plainText(b.text).trim().endsWith(':')
      if (b.numbered && b.label) {
        return `<p class="${leadIn ? 'para lead-in' : 'para'}" id="${id}" data-label="${escapeHtml(b.label)}"><span class="label">${escapeHtml(b.label)}.</span> ${body}</p>`
      }
      return `<p class="${deck ? 'deck' : leadIn ? 'para lead-in' : 'para'}" id="${id}">${body}</p>`
    }
    case 'note':
      return `<aside class="note" id="${id}">${text(ctx, b, 'text', b.text)}</aside>`
    case 'bullet': {
      const li = `<li class="l${b.level}" id="${id}">${text(ctx, b, 'text', b.text)}</li>`
      return `${prev?.type === 'bullet' ? '' : '<ul class="bullets">'}${li}${next?.type === 'bullet' ? '' : '</ul>'}`
    }
    case 'table':
      return tableHtml(ctx, b)
    case 'figure': {
      const number = b.caption.number
      const cap = `${number ? `Figure ${escapeHtml(number)}. ` : ''}${text(ctx, b, 'caption', b.caption.text)}`
      return `<figure class="figure" id="${id}"${number ? ` data-number="${escapeHtml(number)}"` : ''} style="--w:${b.width}%"><img src="${escapeHtml(ctx.image(b.path))}" alt="${escapeHtml(ctx.alt(b.path))}"><figcaption>${cap}</figcaption></figure>`
    }
    case 'pagebreak':
      return '<div class="pagebreak"></div>'
    default:
      return '' // comments and raw blocks are never output
  }
}

// ---------------------------------------------------------------- cover

/** What a style with a cover gets when it supplies no cover.html. */
export const DEFAULT_COVER = [
  '{{logo}}',
  '<h1 class="cover-title">{{cover_title}}</h1>',
  '<p class="cover-subtitle">{{cover_subtitle}}</p>',
  '<h2 class="cover-band">Content</h2>',
  '<nav class="contents">{{contents}}</nav>',
  '<h2 class="cover-band">Status</h2>',
  '<p class="authority">{{authority}}</p>'
].join('\n')

/** The contents list: one link per front part and part, in order. */
export function contentsHtml(doc: PressDoc): string {
  let out = ''
  for (const b of doc.blocks) {
    if (b.type === 'front') {
      out += `<a class="toc" href="#${escapeHtml(b.id)}" data-num="">${escapeHtml(b.which)}</a>`
    } else if (b.type === 'part') {
      const num = /^\d+$/.test(b.num) ? b.num.padStart(2, '0') : b.num
      out += `<a class="toc" href="#${escapeHtml(b.id)}" data-num="${escapeHtml(num)}">${escapeHtml(b.title)}</a>`
    }
  }
  return out
}

/** The training guide's contents: each row is the part's own name (Preface, Chapter 1, Appendix A), not its title. */
function contentsIdentHtml(doc: PressDoc): string {
  let out = ''
  for (const b of doc.blocks) {
    if (b.type === 'front') out += `<a class="toc" href="#${escapeHtml(b.id)}" data-num="">${escapeHtml(b.which)}</a>`
    else if (b.type === 'part') out += `<a class="toc" href="#${escapeHtml(b.id)}" data-num="${escapeHtml(b.num)}">${b.kind === 'chapter' ? 'Chapter' : 'Appendix'} ${escapeHtml(b.num)}</a>`
  }
  return out
}

/**
 * The memorandum's contents: the CONTENTS label and one row per numbered paragraph heading (`## 1. Purpose`, as
 * written) and per part (`Appendix A - Title`). Nothing when the document says `contents: no` or has no heading.
 */
function memoContentsHtml(doc: PressDoc): string {
  if ((getMeta(doc, 'contents') ?? '').trim().toLowerCase() === 'no') return ''
  let rows = ''
  for (const b of doc.blocks) {
    if (b.type === 'band' && !b.section) rows += `<a class="toc" href="#${escapeHtml(b.id)}" data-num="">${escapeHtml(plainText(b.title))}</a>`
    else if (b.type === 'part') rows += `<a class="toc" href="#${escapeHtml(b.id)}" data-num="${escapeHtml(b.num)}">${b.kind === 'chapter' ? 'Chapter' : 'Appendix'} ${escapeHtml(b.num)} - ${escapeHtml(b.title)}</a>`
  }
  return rows ? `<p class="memo-contents-head">CONTENTS</p><nav class="contents">${rows}</nav>` : ''
}

/** The last header line of every unit publication; the lines above it come from the front matter. */
export const PUBLICATION_DISCLAIMER = 'This is not an official Department of the Army publication.'

/**
 * The publication page header as one element the style's print.css turns into a running element: `[Unclassified]` and the
 * document's `distribution_1` and `distribution_2` lines, then the fixed disclaimer. It prints in the top margin of
 * every page, first page included.
 */
function pubHeadHtml(doc: PressDoc): string {
  const lines = [getMeta(doc, 'distribution_1'), getMeta(doc, 'distribution_2'), PUBLICATION_DISCLAIMER]
    .map((s) => (s ?? '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  return `<div class="pub-head"><div class="pub-class">[Unclassified]</div>${lines.map((s) => `<div class="pub-dist">${escapeHtml(s)}</div>`).join('')}</div>`
}

/** The memorandum's `signature` key (`NAME | RANK, UNIT | Title`) as the lines of a signature block; nothing without one. */
function signatureHtml(doc: PressDoc): string {
  const lines = (getMeta(doc, 'signature') ?? '').split('|').map((s) => s.trim()).filter(Boolean)
  return lines.length ? `<div class="memo-signature">${lines.map((s) => `<p>${escapeHtml(s)}</p>`).join('')}</div>` : ''
}

/**
 * What a style that sets `publication` gets in place of DEFAULT_COVER: the training guide's cover, or the
 * memorandum's first-page block (office symbol and date, MEMORANDUM FOR RECORD, SUBJECT, CONTENTS).
 */
export const PUBLICATION_COVERS: Readonly<Record<NonNullable<StyleManifest['publication']>, string>> = {
  'training-guide': [
    '<p class="cover-unit">{{unit}}</p>',
    '<h1 class="cover-title">{{cover_title}}</h1>',
    '<p class="cover-subtitle">{{cover_subtitle}}</p>',
    '<h2 class="cover-head">Content</h2>',
    '<nav class="contents">{{contents_ident}}</nav>',
    '<h2 class="cover-head">Authority and status</h2>',
    '<p class="authority">{{authority}}</p>'
  ].join('\n'),
  'memo': [
    '<div class="memo-office"><span class="office-symbol">{{office_symbol}}</span><span class="memo-date">{{date}}</span></div>',
    '<p class="memo-for">MEMORANDUM FOR RECORD</p>',
    '<p class="memo-subject">SUBJECT: {{subject}}</p>',
    '{{memo_contents}}'
  ].join('\n')
}

function coverHtml(doc: PressDoc, template: string, image: (path: string) => string): string {
  const meta = (key: string): string => getMeta(doc, key) ?? ''
  const values: Record<string, () => string> = {
    contents: () => contentsHtml(doc),
    contents_ident: () => contentsIdentHtml(doc),
    memo_contents: () => memoContentsHtml(doc),
    cover_title: () =>
      meta('cover_title')
        .split('|')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => `<span class="line">${escapeHtml(s)}</span>`)
        .join(''),
    cover_title_text: () =>
      escapeHtml(
        meta('cover_title')
          .split('|')
          .map((s) => s.trim())
          .join('  ')
      ),
    authority: () => inlineHtml(parseInline(meta('authority'))),
    logo: () => {
      const logo = meta('cover_logo').trim()
      return logo ? `<img class="logo" src="${escapeHtml(image(logo))}" alt="">` : ''
    }
  }
  return template.replace(/\{\{\s*([A-Za-z0-9_-]+)\s*\}\}/g, (_m, name: string) => (values[name] ? values[name]() : escapeHtml(meta(name))))
}

// ---------------------------------------------------------------- document

/** The document as the HTML a style receives. */
export function toHtml(doc: PressDoc, style: StyleManifest, opts: HtmlOptions = {}): string {
  const docPath = doc.path
  const image = opts.imageUrl ?? ((p: string): string => (docPath ? docUrl(docPath, p) : p))
  const alts = opts.alt
  const alt = (p: string): string => (alts && Object.prototype.hasOwnProperty.call(alts, p) && typeof alts[p] === 'string' ? alts[p] : '')
  const ctx: Ctx = { links: refLinks(doc), image, alt }
  let out = `<article class="doc" data-style="${escapeHtml(style.id)}" data-release="${releaseOf(doc)}">`
  const pub = style.publication
  if (pub) out += pubHeadHtml(doc)
  const template = opts.cover === undefined ? (pub ? PUBLICATION_COVERS[pub] : style.structure.cover ? DEFAULT_COVER : null) : opts.cover
  if (template) out += `<header class="cover">${coverHtml(doc, template, image)}</header>`
  let open = false
  let deck = false
  let signed = pub !== 'memo' || !signatureHtml(doc)
  const blocks = doc.blocks.filter((b) => b.type !== 'comment' && b.type !== 'raw')
  blocks.forEach((b, k) => {
    if (b.type === 'front' || b.type === 'part') {
      // A memorandum's signature block sits after its last numbered paragraph, before the first appendix.
      if (!signed && b.type === 'part' && b.kind === 'appendix') {
        if (open) out += '</section>'
        open = false
        out += signatureHtml(doc)
        signed = true
      }
      if (open) out += '</section>'
      open = true
      const id = escapeHtml(b.id)
      if (b.type === 'front') {
        out += `<section class="front" id="${id}" data-front="${b.which}"><h1>${b.which}</h1>`
        deck = false
      } else {
        const ident = `${b.kind === 'chapter' ? 'Chapter' : 'Appendix'} ${escapeHtml(b.num)}`
        out += `<section class="part" id="${id}" data-kind="${b.kind}" data-num="${escapeHtml(b.num)}"><div class="part-header">${escapeHtml(b.header)}</div><h1 class="band band-part"><span class="part-id">${ident}</span> <span class="part-title">${escapeHtml(b.title)}</span></h1>`
        deck = true
      }
      return
    }
    out += blockHtml(ctx, b, blocks[k - 1], blocks[k + 1], deck && b.type === 'para' && !b.numbered)
    deck = false
  })
  if (open) out += '</section>'
  if (!signed) out += signatureHtml(doc)
  return out + '</article>'
}
