/**
 * A Word document's table of contents: a TOC field (`TOC \o "1-3"`) whose result is one paragraph per heading, styled
 * TOC1, TOC2 and so on, with a right tab and dot leader before its page number (a PAGEREF field to a `_Toc` bookmark on
 * the heading), as Word writes it. Insert makes one at the cursor; Update rebuilds its entries from the headings as
 * they are now, with the page numbers from the page layout, keeping the field's own codes so Word can update it too.
 */
import type { Editor } from '@tiptap/core'
import type { Node as PmNode, Schema } from '@tiptap/pm/model'
import { keepXml, keptElement, type WordStyles } from './docx'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

/** What a field-code node holds: a field's begin, separator or end, or (part of) its instruction. */
function fieldPart(n: PmNode): { kind: 'begin' | 'separate' | 'end' | 'instr'; text: string } | null {
  if (n.type.name !== 'wRawInline' || n.attrs.kind !== 'fieldcode') return null
  const r = keptElement(n.attrs.ref as string | null)
  const c = r?.getElementsByTagNameNS(W, 'fldChar')[0]
  if (c) {
    const t = c.getAttributeNS(W, 'fldCharType') ?? c.getAttribute('w:fldCharType')
    return t === 'begin' || t === 'separate' || t === 'end' ? { kind: t, text: '' } : null
  }
  const i = r?.getElementsByTagNameNS(W, 'instrText')[0]
  return i ? { kind: 'instr', text: i.textContent ?? '' } : null
}

export interface TocField {
  /** The positions of its begin and end field codes. */
  begin: number
  end: number
  instr: string
  /** The kept codes that open the field (begin, instruction, separator) and the one that closes it. */
  head: PmNode[]
  tail: PmNode
}

/** The document's first table of contents, or null. */
export function findToc(doc: PmNode): TocField | null {
  const stack: { begin: number; instr: string; head: PmNode[] }[] = []
  let found: TocField | null = null
  doc.descendants((n, pos) => {
    if (found) return false
    const f = fieldPart(n)
    if (!f) return !n.isInline
    const top = stack[stack.length - 1]
    if (f.kind === 'begin') stack.push({ begin: pos, instr: '', head: [n] })
    else if (f.kind === 'instr' && top) {
      top.instr += f.text
      top.head.push(n)
    } else if (f.kind === 'separate' && top) top.head.push(n)
    else if (f.kind === 'end' && top) {
      stack.pop()
      if (/^\s*TOC\b/i.test(top.instr)) found = { begin: top.begin, end: pos, instr: top.instr.trim(), head: top.head, tail: n }
    }
    return false
  })
  return found
}

/** The heading levels a TOC field takes, from its \o switch ("1-3" by default). */
export function tocLevels(instr: string): [number, number] {
  const m = /\\o\s+"?(\d)\s*-\s*(\d)"?/.exec(instr)
  return m ? [Number(m[1]), Number(m[2])] : [1, 3]
}

/**
 * A paragraph's outline level (1-9): its own outlineLvl, else its style's (Heading1 to Heading9 by id or by the name
 * "heading 1" to "heading 9", or the style's outlineLvl, following basedOn), or 0 for body text.
 */
export function outlineLevel(p: PmNode, styles: WordStyles): number {
  const own = keptElement(p.attrs.pPr as string | null)?.getElementsByTagNameNS(W, 'outlineLvl')[0]
  const val = (e: Element | undefined): number | null => {
    const v = e?.getAttributeNS(W, 'val') ?? e?.getAttribute('w:val')
    return v != null && /^\d$/.test(v) && Number(v) < 9 ? Number(v) + 1 : null
  }
  const ownLevel = val(own)
  if (ownLevel) return ownLevel
  for (let id = p.attrs.style as string | null, n = 0; id && n < 10; n++) {
    const s = styles.byId.get(id)
    const m = /^Heading([1-9])$/i.exec(id) ?? /^heading ([1-9])$/i.exec(s?.name ?? '')
    if (m) return Number(m[1])
    const lvl = val(s?.pPr?.getElementsByTagNameNS(W, 'outlineLvl')[0])
    if (lvl) return lvl
    id = s?.basedOn ?? null
  }
  return 0
}

export interface TocHeading {
  pos: number
  node: PmNode
  level: number
  text: string
  /** The heading's `_Toc` bookmark, when it has one. */
  bookmark: string | null
}

/** The headings a TOC lists (levels `from` to `to`), in order, leaving out the TOC's own entries. */
export function tocHeadings(doc: PmNode, styles: WordStyles, [lo, hi]: [number, number], skip?: { from: number; to: number }): TocHeading[] {
  const out: TocHeading[] = []
  doc.descendants((n, pos) => {
    if (n.type.name !== 'wParagraph') return true
    if (skip && pos >= skip.from && pos < skip.to) return false
    const level = outlineLevel(n, styles)
    const text = n.textContent.trim()
    if (level >= lo && level <= hi && text) {
      let bookmark: string | null = null
      n.forEach((c) => {
        const k = c.type.name === 'wRawInline' ? keptElement(c.attrs.ref as string | null) : null
        const name = k?.localName === 'bookmarkStart' ? (k.getAttributeNS(W, 'name') ?? k.getAttribute('w:name')) : null
        if (!bookmark && name?.startsWith('_Toc')) bookmark = name
      })
      out.push({ pos, node: n, level, text, bookmark })
    }
    return false
  })
  return out
}

/**
 * Every heading of the document (levels 1-9), in order: the Outline pane's rows and get_outline's headings. Headings
 * inside tables and content controls count; the table of contents' own entries do not.
 */
export function wordHeadings(doc: PmNode, styles: WordStyles): TocHeading[] {
  const toc = findToc(doc)
  if (!toc) return tocHeadings(doc, styles, [1, 9])
  const $b = doc.resolve(toc.begin)
  const $e = doc.resolve(toc.end)
  return tocHeadings(doc, styles, [1, 9], { from: $b.before($b.depth), to: $e.after($e.depth) })
}

const raw = (schema: Schema, xml: string, kind = 'fieldcode', note: string | null = null): PmNode => schema.nodes.wRawInline.create({ ref: keepXml(xml), kind, text: '', note })
const run = (inner: string): string => `<w:r>${inner}</w:r>`

/** The paragraphs of a table of contents: `head` opens the field in the first, `tail` closes it in the last. */
export function tocEntries(schema: Schema, headings: TocHeading[], names: string[], pages: number[], head: PmNode[], tail: PmNode, textWidth: number): PmNode[] {
  const para = (level: number, content: PmNode[]): PmNode =>
    schema.nodes.wParagraph.create(
      { pPr: keepXml(`<w:pPr><w:pStyle w:val="TOC${level}"/><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="${textWidth}"/></w:tabs></w:pPr>`), style: `TOC${level}` },
      content
    )
  if (!headings.length) return [para(1, [...head, schema.text('No table of contents entries found.'), tail])]
  return headings.map((h, i) => {
    const content: PmNode[] = [...(i === 0 ? head : [])]
    content.push(schema.text(h.text), schema.nodes.wTab.create())
    content.push(
      raw(schema, run('<w:fldChar w:fldCharType="begin"/>')),
      raw(schema, run(`<w:instrText xml:space="preserve"> PAGEREF ${names[i]} \\h </w:instrText>`)),
      raw(schema, run('<w:fldChar w:fldCharType="separate"/>')),
      schema.text(String(pages[i] ?? 1)),
      raw(schema, run('<w:fldChar w:fldCharType="end"/>'))
    )
    if (i === headings.length - 1) content.push(tail)
    return para(Math.min(9, Math.max(1, h.level)), content)
  })
}

/** A new `_Toc` bookmark name and id that the document doesn't use yet. */
function bookmarkMaker(doc: PmNode): () => { id: string; name: string } {
  const names = new Set<string>()
  let max = 0
  doc.descendants((n) => {
    const k = n.type.name === 'wRawInline' ? keptElement(n.attrs.ref as string | null) : null
    if (k?.localName === 'bookmarkStart' || k?.localName === 'bookmarkEnd') {
      max = Math.max(max, Number(k.getAttributeNS(W, 'id') ?? k.getAttribute('w:id')) || 0)
      const name = k.getAttributeNS(W, 'name') ?? k.getAttribute('w:name')
      if (name) names.add(name)
    }
    return true
  })
  return () => {
    let name = ''
    do name = `_Toc${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`
    while (names.has(name))
    names.add(name)
    return { id: String(++max + 1000), name }
  }
}

/**
 * Builds the table of contents: replaces an existing one's entries, or inserts one before the paragraph at the cursor.
 * Headings without a `_Toc` bookmark get one. `pageOf` gives a heading's page (by its position). One undo step.
 */
export function buildToc(editor: Editor, styles: WordStyles, textWidth: number, pageOf: (pos: number) => number): 'updated' | 'inserted' {
  const { state } = editor
  const schema = state.schema
  const toc = findToc(state.doc)
  const instr = toc?.instr ?? 'TOC \\o "1-3" \\h \\z \\u'
  // The paragraphs the field spans.
  const $b = toc ? state.doc.resolve(toc.begin) : null
  const $e = toc ? state.doc.resolve(toc.end) : null
  const span = toc && $b && $e ? { from: $b.before($b.depth), to: $e.after($e.depth) } : null
  const headings = tocHeadings(state.doc, styles, tocLevels(instr), span ?? undefined)
  const pages = headings.map((h) => pageOf(h.pos))
  const tr = state.tr
  // Bookmarks for headings that have none, from the last heading up so earlier positions hold.
  const make = bookmarkMaker(state.doc)
  const names = headings.map((h) => h.bookmark ?? '')
  for (let i = headings.length - 1; i >= 0; i--) {
    if (names[i]) continue
    const b = make()
    names[i] = b.name
    const h = headings[i]
    tr.insert(h.pos + h.node.nodeSize - 1, raw(schema, `<w:bookmarkEnd w:id="${b.id}"/>`, 'hidden'))
    tr.insert(h.pos + 1, raw(schema, `<w:bookmarkStart w:id="${b.id}" w:name="${b.name}"/>`, 'hidden'))
  }
  const head = toc?.head ?? [raw(schema, run('<w:fldChar w:fldCharType="begin"/>')), raw(schema, run(`<w:instrText xml:space="preserve"> ${instr} </w:instrText>`)), raw(schema, run('<w:fldChar w:fldCharType="separate"/>'))]
  const tail = toc?.tail ?? raw(schema, run('<w:fldChar w:fldCharType="end"/>'))
  const entries = tocEntries(schema, headings, names, pages, head, tail, textWidth)
  if (span && $b && $e) {
    // What shares the first or last paragraph with the field (before its begin, after its end) stays, in its own paragraph.
    const first = $b.parent
    const last = $e.parent
    const before = first.content.cut(0, toc!.begin - $b.start())
    const after = last.content.cut(toc!.end + 1 - $e.start())
    const keep: PmNode[] = []
    if (before.size) keep.push(first.type.create(first.attrs, before))
    const out = [...keep, ...entries]
    if (after.size) out.push(last.type.create(last.attrs, after))
    tr.replaceWith(tr.mapping.map(span.from), tr.mapping.map(span.to), out)
    editor.view.dispatch(tr.scrollIntoView())
    return 'updated'
  }
  const $at = tr.doc.resolve(tr.mapping.map(state.selection.from))
  let depth = $at.depth
  while (depth > 0 && $at.node(depth).type.name !== 'wParagraph') depth--
  tr.insert(depth > 0 ? $at.before(depth) : $at.pos, entries)
  editor.view.dispatch(tr.scrollIntoView())
  return 'inserted'
}
