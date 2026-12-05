/**
 * AI agents' tools on a Word document (the MCP tools of src/shared/agent/tools.ts, given a .docx). They run on a Word
 * session: the open document's, so an edit is undoable and a read sees unsaved changes, or a detached one for a file
 * that isn't open (store/words.ts openDetachedWord), which the caller writes back.
 *
 * The document is read and written as Markdown (word/markdown.ts). Blocks are named by position (w1 is the first) or
 * by a heading, a quote or "start"/"end". In Suggest mode an edit is made as Word tracked changes by the agent, which
 * the user accepts or rejects in the Word bar, as Word itself does it.
 */
import type { Mark, Node as PmNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { changeRanges, decideChanges } from './changes'
import { commentQuote, commentRanges, commentThreads } from './comments'
import { keepXml, withParaMarkChange, wordDate } from './docx'
import { blockId, blockIndex, docMarkdown, headingLevel, MarkdownError, parseInline, parseMarkdown, tableJson, type MdContext } from './markdown'
import { addCommentTo, keepPicture, listFor, pictureUrl, replyTo, setDone, type WordSession } from '../store/words'
import { wordHeadings } from './toc'

export class WordToolError extends Error {}

export interface WordToolCall {
  tool: string
  args: Record<string, unknown>
  /** 'run' applies an edit; 'suggest' records it as tracked changes (the Agents switch, src/shared/agent/gate.ts). */
  gate: 'run' | 'suggest'
  /** The agent's name, as its comments and tracked changes show it. */
  author: string
  /** insert_figure's picture, read by main. */
  image?: { bytes: Uint8Array; ext: string; name: string }
}

export interface WordToolOutcome {
  result: unknown
  /** The document changed (a detached one is then written back). */
  changed: boolean
}

type Anchor = { id?: string; heading?: string; quote?: string; occurrence?: number; label?: string } | 'start' | 'end'

const READS = new Set(['get_outline', 'read_document', 'find', 'get_comments'])
/** Tools that only make sense for TG documents. */
const TG_ONLY: Record<string, string> = {
  preflight: 'preflight checks TG documents. For a Word document, read it with read_document and render_page.',
  renumber: 'renumber is for TG documents; Word numbers its own lists and headings.',
  set_meta: "set_meta sets a TG document's front matter. A Word document has none."
}
const NO_TRACK = "Suggest mode records edits as tracked changes, and LeafWorks can't track adding a table or a picture. Ask the user to switch Agents to Edit, or leave a comment with add_comment."

const xml = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string)

export const isWordRead = (tool: string): boolean => READS.has(tool)

// ---------------------------------------------------------------- places

function ctxOf(s: WordSession): MdContext {
  return { styles: s.styles, numbering: s.numbering }
}

/** Where top-level block `i` starts (doc.content.size for one past the last). */
function posOf(doc: PmNode, i: number): number {
  let p = 0
  for (let j = 0; j < i && j < doc.childCount; j++) p += doc.child(j).nodeSize
  return p
}

const unescape = (s: string): string => s.replace(/\\([\\*[\]<{~])/g, '$1')

interface TextHit {
  /** The top-level block it is in. */
  block: number
  from: number
  to: number
}

/** Every place `test` matches in the document's paragraphs (a match never runs across two paragraphs). */
function textHits(doc: PmNode, test: (text: string) => { index: number; length: number }[], only?: number): TextHit[] {
  const hits: TextHit[] = []
  doc.forEach((top, offset, index) => {
    if (only !== undefined && index !== only) return
    const visit = (n: PmNode, pos: number): void => {
      if (n.isTextblock) {
        let text = ''
        const at: number[] = []
        n.forEach((c, o) => {
          if (c.isText) {
            for (let k = 0; k < c.text!.length; k++) at.push(pos + 1 + o + k)
            text += c.text
          } else {
            at.push(pos + 1 + o)
            text += '￼'
          }
        })
        for (const m of test(text)) if (m.length) hits.push({ block: index, from: at[m.index], to: at[m.index + m.length - 1] + 1 })
        return
      }
      n.forEach((c, o) => visit(c, pos + 1 + o))
    }
    visit(top, offset)
  })
  return hits
}

const exact = (q: string) => (text: string): { index: number; length: number }[] => {
  const out: { index: number; length: number }[] = []
  for (let i = text.indexOf(q); q && i >= 0; i = text.indexOf(q, i + q.length)) out.push({ index: i, length: q.length })
  return out
}

function quoteHit(doc: PmNode, quote: string, occurrence = 1, only?: number): TextHit {
  let hits = textHits(doc, exact(quote), only)
  if (!hits.length && quote !== unescape(quote)) hits = textHits(doc, exact(unescape(quote)), only)
  if (!hits.length) throw new WordToolError(`"${quote.slice(0, 80)}" isn't in the document. Copy the exact words from read_document or find.`)
  const hit = hits[occurrence - 1]
  if (!hit) throw new WordToolError(`"${quote.slice(0, 80)}" is in the document ${hits.length} time${hits.length === 1 ? '' : 's'}, so there is no occurrence ${occurrence}.`)
  return hit
}

/** The top-level block an anchor names. */
function blockAt(s: WordSession, a: Anchor | undefined, dflt: 'start' | 'end'): number {
  const doc = s.editor.state.doc
  const anchor = a ?? dflt
  if (anchor === 'start') return 0
  if (anchor === 'end') return doc.childCount - 1
  if (anchor.label) throw new WordToolError('Labels name places in TG documents. In a Word document, use an id from read_document with_ids, a heading or a quote.')
  if (anchor.id) {
    const i = blockIndex(anchor.id)
    if (i === null || i >= doc.childCount) throw new WordToolError(`There is no block ${anchor.id}; the document has ${doc.childCount} (w1 to w${doc.childCount}). Ids change when blocks are added or removed: read again after an edit.`)
    return i
  }
  if (anchor.heading) {
    const want = anchor.heading.trim()
    for (let i = 0; i < doc.childCount; i++) {
      const b = doc.child(i)
      if (b.type.name === 'wParagraph' && headingLevel(b.attrs.style as string | null, s.styles) && b.textContent.trim() === want) return i
    }
    throw new WordToolError(`There is no heading "${want}". get_outline lists the headings.`)
  }
  if (anchor.quote) return quoteHit(doc, anchor.quote, anchor.occurrence).block
  throw new WordToolError('Name a place: {id}, {heading}, {quote}, "start" or "end".')
}

/** From..to as block indexes, in order. */
function rangeOf(s: WordSession, from: Anchor, to?: Anchor): [number, number] {
  const a = blockAt(s, from, 'start')
  const b = to === undefined ? a : blockAt(s, to, 'end')
  return a <= b ? [a, b] : [b, a]
}

/** Where to insert next to an anchor: before or after its block ("start" and "end" are the document's ends). */
function insertPos(s: WordSession, at: Anchor, where: unknown): number {
  const doc = s.editor.state.doc
  if (at === 'start') return 0
  if (at === 'end') return doc.content.size
  const i = blockAt(s, at, 'end')
  return posOf(doc, where === 'before' ? i : i + 1)
}

/** The words of a block to put a comment on: its first paragraph's text. */
function wordsOf(doc: PmNode, i: number): { from: number; to: number } {
  let found: { from: number; to: number } | null = null
  const start = posOf(doc, i)
  doc.child(i).descendants((n, pos) => {
    if (found) return false
    if (n.isTextblock && n.content.size) {
      found = { from: start + 1 + pos + 1, to: start + 1 + pos + 1 + n.content.size }
      return false
    }
    return true
  })
  if (doc.child(i).isTextblock && doc.child(i).content.size) found = { from: start + 1, to: start + 1 + doc.child(i).content.size }
  if (!found) throw new WordToolError(`Block ${blockId(i)} has no words to comment on. Name a quote instead.`)
  return found
}

// ---------------------------------------------------------------- tracked changes

function changeXml(s: WordSession, kind: 'wIns' | 'wDel', author: string, date: string): string {
  return `<w:${kind === 'wIns' ? 'ins' : 'del'} w:id="${s.nextChangeId()}" w:author="${xml(author)}" w:date="${date}"/>`
}

function changeMark(s: WordSession, kind: 'wIns' | 'wDel', author: string): Mark {
  const date = wordDate(new Date())
  return s.editor.schema.marks[kind].create({ ref: keepXml(changeXml(s, kind, author, date)), author, date })
}

const isChange = (m: Mark): boolean => m.type.name === 'wIns' || m.type.name === 'wDel'

/** New blocks as tracked insertions: each paragraph's words and its paragraph mark, one change per paragraph. */
function asInserted(s: WordSession, nodes: PmNode[], author: string): PmNode[] {
  return nodes.map((n) => {
    if (n.type.name !== 'wParagraph') throw new WordToolError(NO_TRACK)
    const ins = changeMark(s, 'wIns', author)
    const content: PmNode[] = []
    n.forEach((c) => content.push(c.mark(ins.addToSet(c.marks.filter((m) => !isChange(m))))))
    const date = String(ins.attrs.date)
    return n.type.create({ ...n.attrs, pPr: withParaMarkChange(n.attrs.pPr as string | null, changeXml(s, 'wIns', author, date)) }, content)
  })
}

/** Marks from..to (inside one paragraph) deleted; the agent's own tracked insertions there go outright. */
function markDeleted(tr: Transaction, s: WordSession, from: number, to: number, author: string): void {
  const del = changeMark(s, 'wDel', author)
  const own: { from: number; to: number }[] = []
  tr.doc.nodesBetween(from, to, (n, pos) => {
    if (!n.isInline) return true
    const a = Math.max(from, pos)
    const b = Math.min(to, pos + n.nodeSize)
    const ins = n.marks.find((m) => m.type.name === 'wIns')
    if (ins && ins.attrs.author === author) own.push({ from: a, to: b })
    else if (!n.marks.some((m) => m.type.name === 'wDel')) tr.addMark(a, b, del)
    return false
  })
  for (const r of own.reverse()) tr.delete(r.from, r.to)
}

/** Blocks a..b as tracked deletions: their words and their paragraph marks. Tables and kept blocks can't be. */
function deleteTracked(tr: Transaction, s: WordSession, a: number, b: number, author: string): void {
  for (let i = b; i >= a; i--) {
    const node = tr.doc.child(i)
    if (node.type.name !== 'wParagraph') throw new WordToolError(`Block ${blockId(i)} is a ${node.type.name === 'wTable' ? 'table' : 'part kept as it is'}, and Suggest mode can't track deleting it. Ask the user to switch Agents to Edit, or leave a comment.`)
    const pos = posOf(tr.doc, i)
    const date = wordDate(new Date())
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, pPr: withParaMarkChange(node.attrs.pPr as string | null, changeXml(s, 'wDel', author, date)) })
    if (node.content.size) markDeleted(tr, s, pos + 1, pos + 1 + node.content.size, author)
  }
}

// ---------------------------------------------------------------- the tools

function parseBlocks(s: WordSession, markdown: unknown): PmNode[] {
  const headings = new Map<number, string>()
  for (const st of s.styles.byId.values()) {
    const lvl = st.type === 'paragraph' ? headingLevel(st.id, s.styles) : null
    if (lvl && !headings.has(lvl)) headings.set(lvl, st.id)
  }
  const byName = (name: string): string | null => {
    const want = name.trim().toLowerCase()
    for (const st of s.styles.byId.values()) if (st.type === 'paragraph' && (st.id.toLowerCase() === want || st.name.toLowerCase() === want)) return st.id
    return null
  }
  try {
    const json = parseMarkdown(String(markdown ?? ''), {
      // A level the document has no style for takes the nearest level it has.
      headingStyle: (level) => {
        const have = [...headings.keys()].sort((x, y) => Math.abs(x - level) - Math.abs(y - level))
        return have.length ? headings.get(have[0])! : null
      },
      styleNamed: byName,
      listId: (kind) => listFor(s, kind)
    })
    return json.map((j) => s.editor.schema.nodeFromJSON(j))
  } catch (e) {
    if (e instanceof MarkdownError) throw new WordToolError(e.message)
    throw e
  }
}

const idsAt = (from: number, count: number): string[] => Array.from({ length: count }, (_, k) => blockId(from + k))

/** The index of the top-level block that starts at `pos`. */
function indexAt(doc: PmNode, pos: number): number {
  let p = 0
  for (let i = 0; i < doc.childCount; i++) {
    if (p >= pos) return i
    p += doc.child(i).nodeSize
  }
  return doc.childCount
}

function outline(s: WordSession): unknown {
  const doc = s.editor.state.doc
  // The Outline pane's rule (word/toc.ts): outline levels too, and headings inside tables and content controls, which
  // are named by the top-level block that holds them.
  const headings = wordHeadings(doc, s.styles).map((h) => ({ id: blockId(doc.resolve(h.pos).index(0)), level: h.level, text: h.text }))
  let tables = 0
  let pictures = 0
  doc.forEach((b) => {
    if (b.type.name === 'wTable') tables++
  })
  doc.descendants((n) => {
    if (n.type.name === 'wImage') pictures++
    return true
  })
  const threads = commentThreads(s.comments)
  return {
    kind: 'word',
    blocks: doc.childCount,
    words: doc.textBetween(0, doc.content.size, ' ', ' ').split(/\s+/).filter(Boolean).length,
    headings,
    tables,
    pictures,
    comments: { open: threads.filter((t) => !t.first.done).length, resolved: threads.filter((t) => t.first.done).length },
    trackedChanges: changeRanges(doc).length
  }
}

function comments(s: WordSession, openOnly: boolean): unknown {
  const doc = s.editor.state.doc
  const ranges = commentRanges(doc)
  const threads = commentThreads(s.comments)
    .filter((t) => !openOnly || !t.first.done)
    .map((t) => ({
      thread: t.first.id,
      author: t.first.author,
      date: t.first.date,
      text: t.first.text,
      resolved: t.first.done,
      quote: commentQuote(doc, t.first.id),
      ...(ranges.has(t.first.id) ? {} : { detached: true }),
      replies: t.replies.map((r) => ({ id: r.id, author: r.author, date: r.date, text: r.text }))
    }))
  const changes = changeRanges(doc).map((r) => ({ kind: r.kind === 'wIns' ? 'inserted' : 'deleted', author: r.author, text: doc.textBetween(r.from, r.to, ' ', ' ').slice(0, 200) }))
  return { kind: 'word', threads, trackedChanges: changes }
}

export async function runWordTool(s: WordSession, call: WordToolCall): Promise<WordToolOutcome> {
  const a = call.args
  const tracked = call.gate === 'suggest'
  const view = s.editor.view
  const doc = (): PmNode => s.editor.state.doc
  if (TG_ONLY[call.tool]) throw new WordToolError(TG_ONLY[call.tool])
  const done = (result: unknown, changed = true): WordToolOutcome => ({ result, changed })
  const note = tracked ? { tracked: true, note: `Recorded as tracked changes by ${call.author}. The user accepts or rejects them in the Word bar.` } : {}

  switch (call.tool) {
    case 'get_outline':
      return done(outline(s), false)
    case 'read_document': {
      const from = a.from === undefined ? 0 : blockAt(s, a.from as Anchor, 'start')
      const to = a.to === undefined ? doc().childCount - 1 : blockAt(s, a.to as Anchor, 'end')
      return done(docMarkdown(doc(), ctxOf(s), { from, to, withIds: a.with_ids === true }), false)
    }
    case 'find': {
      const q = String(a.query ?? '')
      let test = exact(q)
      if (a.regex === true) {
        let re: RegExp
        try {
          re = new RegExp(q, 'g')
        } catch (e) {
          throw new WordToolError(`That regular expression doesn't work: ${(e as Error).message}`)
        }
        test = (text) => [...text.matchAll(re)].map((m) => ({ index: m.index, length: m[0].length }))
      }
      const limit = typeof a.limit === 'number' ? a.limit : 50
      const hits = textHits(doc(), test).slice(0, limit)
      return done(
        hits.map((h) => {
          const text = doc().textBetween(h.from, h.to, ' ', ' ')
          const around = doc().textBetween(Math.max(posOf(doc(), h.block) + 1, h.from - 40), Math.min(posOf(doc(), h.block + 1) - 1, h.to + 40), ' ', ' ')
          return { id: blockId(h.block), quote: text, snippet: around }
        }),
        false
      )
    }
    case 'get_comments':
      return done(comments(s, a.open_only === true), false)

    case 'insert_markdown': {
      const pos = insertPos(s, a.at as Anchor, a.where)
      let nodes = parseBlocks(s, a.markdown)
      if (tracked) nodes = asInserted(s, nodes, call.author)
      view.dispatch(view.state.tr.insert(pos, nodes))
      return done({ ok: true, ids: idsAt(indexAt(doc(), pos), nodes.length), ...note })
    }
    case 'replace_blocks': {
      const [x, y] = rangeOf(s, a.from as Anchor, a.to as Anchor | undefined)
      let nodes = parseBlocks(s, a.markdown)
      const tr = view.state.tr
      if (tracked) {
        deleteTracked(tr, s, x, y, call.author)
        nodes = asInserted(s, nodes, call.author)
        tr.insert(posOf(tr.doc, y + 1), nodes)
      } else tr.replaceWith(posOf(tr.doc, x), posOf(tr.doc, y + 1), nodes)
      view.dispatch(tr)
      return done({ ok: true, ids: idsAt(tracked ? y + 1 : x, nodes.length), ...note })
    }
    case 'delete_blocks': {
      const [x, y] = rangeOf(s, a.from as Anchor, a.to as Anchor | undefined)
      const tr = view.state.tr
      if (tracked) deleteTracked(tr, s, x, y, call.author)
      else {
        tr.delete(posOf(tr.doc, x), posOf(tr.doc, y + 1))
        // A document always has a paragraph.
        if (!tr.doc.childCount) tr.insert(0, s.editor.schema.nodes.wParagraph.create())
      }
      view.dispatch(tr)
      return done({ ok: true, deleted: y - x + 1, ...note })
    }
    case 'move_blocks': {
      const [x, y] = rangeOf(s, a.from as Anchor, a.to as Anchor | undefined)
      const t = blockAt(s, a.target as Anchor, 'end')
      if (t >= x && t <= y) throw new WordToolError('The target is inside the blocks being moved. Name a block outside them.')
      const d = doc()
      const at = posOf(d, a.where === 'before' ? t : t + 1)
      const tr = view.state.tr
      if (tracked) {
        const copies: PmNode[] = []
        for (let i = x; i <= y; i++) copies.push(d.child(i))
        const moved = asInserted(s, copies, call.author)
        deleteTracked(tr, s, x, y, call.author)
        tr.insert(tr.mapping.map(at), moved)
      } else {
        const slice = d.slice(posOf(d, x), posOf(d, y + 1))
        tr.delete(posOf(d, x), posOf(d, y + 1))
        tr.insert(tr.mapping.map(at), slice.content)
      }
      view.dispatch(tr)
      return done({ ok: true, moved: y - x + 1, ...note })
    }
    case 'replace_text': {
      const find = String(a.find ?? '')
      if (!find) throw new WordToolError('find is empty.')
      const only = a.within !== undefined ? blockAt(s, a.within as Anchor, 'start') : undefined
      let hits = textHits(doc(), exact(find), only)
      if (!hits.length && find !== unescape(find)) hits = textHits(doc(), exact(unescape(find)), only)
      if (!hits.length) throw new WordToolError(`"${find.slice(0, 80)}" isn't in the ${only !== undefined ? 'block' : 'document'}. Copy the exact words from read_document or find.`)
      if (hits.length > 1 && a.all !== true) throw new WordToolError(`"${find.slice(0, 80)}" is in the document ${hits.length} times. Give within, a longer find, or all: true.`)
      const replace = String(a.replace ?? '')
      const tr = view.state.tr
      for (const h of [...hits].reverse()) {
        if (tracked) {
          const marks = (tr.doc.nodeAt(h.from)?.marks ?? []).filter((m) => !isChange(m))
          const steps = tr.mapping.maps.length
          markDeleted(tr, s, h.from, h.to, call.author)
          if (replace) {
            // Only this match's steps move its position: the matches after it in the text were done first.
            const end = tr.mapping.slice(steps).map(h.to)
            tr.insert(end, s.editor.schema.text(replace, [...marks, changeMark(s, 'wIns', call.author)]))
          }
        } else if (replace) tr.insertText(replace, h.from, h.to)
        else tr.delete(h.from, h.to)
      }
      view.dispatch(tr)
      return done({ ok: true, replaced: hits.length, ...note })
    }
    case 'insert_table': {
      if (tracked) throw new WordToolError(NO_TRACK)
      const rows = (a.rows as unknown[][]).map((r) => r.map((c) => String(c ?? '')))
      const width = rows[0]?.length ?? 0
      if (!width || rows.some((r) => r.length !== width)) throw new WordToolError('Every row needs as many cells as the header.')
      const pos = insertPos(s, a.at as Anchor, a.where)
      const nodes: PmNode[] = [s.editor.schema.nodeFromJSON(tableJson(rows, {}))]
      if (typeof a.caption === 'string' && a.caption.trim()) nodes.push(captionNode(s, a.caption.trim()))
      view.dispatch(view.state.tr.insert(pos, nodes))
      return done({ ok: true, ids: idsAt(indexAt(doc(), pos), nodes.length) })
    }
    case 'insert_figure': {
      if (tracked) throw new WordToolError(NO_TRACK)
      const img = call.image
      if (!img) throw new WordToolError('The picture could not be read.')
      let size: { w: number; h: number }
      try {
        const bmp = await createImageBitmap(new Blob([img.bytes as BlobPart]))
        size = { w: bmp.width, h: bmp.height }
        bmp.close()
      } catch {
        throw new WordToolError(`${img.name} isn't a picture LeafWorks can read (PNG, JPEG, GIF or BMP).`)
      }
      // The text width in pixels (15 twips to a pixel); a figure is that wide at 100 %, and never wider than it is.
      const textWidth = Math.max(100, (s.page.width - s.page.left - s.page.right) / 15)
      const pct = typeof a.width === 'number' ? a.width : null
      const w = Math.round(pct ? (textWidth * pct) / 100 : Math.min(size.w, textWidth))
      const h = Math.round((w * size.h) / size.w)
      const caption = String(a.caption ?? '').trim()
      const pos = insertPos(s, a.at as Anchor, a.where)
      const image = s.editor.schema.nodes.wImage.create({ ref: null, media: keepPicture(s, img.bytes, img.ext), src: pictureUrl(s, img.bytes, img.ext), width: w, height: h, alt: caption || img.name })
      const nodes = [s.editor.schema.nodes.wParagraph.create({}, image), ...(caption ? [captionNode(s, caption)] : [])]
      view.dispatch(view.state.tr.insert(pos, nodes))
      return done({ ok: true, ids: idsAt(indexAt(doc(), pos), nodes.length), width: w, height: h })
    }

    case 'add_comment': {
      const anchor = a.at as Anchor
      const range = typeof anchor === 'object' && anchor.quote ? quoteHit(doc(), anchor.quote, anchor.occurrence) : wordsOf(doc(), blockAt(s, anchor, 'start'))
      const c = addCommentTo(s, String(a.text ?? ''), range, call.author)
      if (!c) throw new WordToolError('The comment is empty, or there are no words there to put it on.')
      return done({ ok: true, thread: c.id })
    }
    case 'reply': {
      const thread = String(a.thread ?? '')
      if (!s.comments.some((c) => c.id === thread)) throw new WordToolError(`There is no comment ${thread}. get_comments lists the threads.`)
      const c = replyTo(s, thread, String(a.text ?? ''), call.author)
      if (!c) throw new WordToolError("The reply is empty, or the words that thread is about are gone, so it can't be answered.")
      return done({ ok: true, id: c.id })
    }
    case 'resolve_thread': {
      const thread = String(a.thread ?? '')
      if (!s.comments.some((c) => c.id === thread)) throw new WordToolError(`There is no comment ${thread}. get_comments lists the threads.`)
      setDone(s, thread, true)
      return done({ ok: true })
    }
    case 'suggest_edit': {
      // Always a tracked change, in Suggest and Edit mode alike: the user decides.
      const anchor = a.at as Anchor
      const kind = String(a.kind)
      const tr = view.state.tr
      let range: { from: number; to: number } | null = null
      if (kind === 'text') {
        if (typeof anchor !== 'object' || !anchor.quote) throw new WordToolError('A text suggestion needs a quote anchor: the words to change.')
        const h = quoteHit(doc(), anchor.quote, anchor.occurrence)
        const marks = (tr.doc.nodeAt(h.from)?.marks ?? []).filter((m) => !isChange(m))
        markDeleted(tr, s, h.from, h.to, call.author)
        const end = tr.mapping.map(h.to)
        const ins = changeMark(s, 'wIns', call.author)
        const content = parseInline(String(a.markdown ?? '')).map((j) => s.editor.schema.nodeFromJSON(j))
        const nodes = content.map((n) => n.mark(ins.addToSet([...marks.filter((m) => !n.marks.some((x) => x.type === m.type)), ...n.marks])))
        tr.insert(end, nodes)
        range = { from: tr.mapping.map(h.from, -1), to: end + nodes.reduce((sum, n) => sum + n.nodeSize, 0) }
      } else {
        const i = blockAt(s, anchor, 'end')
        if (kind === 'delete' || kind === 'replace') deleteTracked(tr, s, i, i, call.author)
        if (kind === 'insert' || kind === 'replace') {
          const nodes = asInserted(s, parseBlocks(s, a.markdown), call.author)
          const at = posOf(tr.doc, i + 1)
          tr.insert(at, nodes)
          range = { from: at + 1, to: at + 1 + nodes[0].content.size }
        } else range = wordsOf(tr.doc, i)
      }
      view.dispatch(tr)
      let thread: string | null = null
      if (typeof a.note === 'string' && a.note.trim() && range && range.to > range.from) thread = addCommentTo(s, a.note, range, call.author)?.id ?? null
      return done({ ok: true, tracked: true, ...(thread ? { thread } : {}), note: `Recorded as a tracked change by ${call.author}. The user accepts or rejects it in the Word bar.` })
    }
    case 'decide_changes': {
      if (tracked) throw new WordToolError('In Suggest mode the user decides on tracked changes.')
      const before = changeRanges(doc()).length
      if (!before) return done({ ok: true, decided: 0 }, false)
      const n = decideChanges(s.editor, a.accept === true, true)
      return done({ ok: true, decided: n })
    }
    default:
      throw new WordToolError(`${call.tool} doesn't work on a Word document.`)
  }
}

/** A caption under a table or picture: the document's Caption style, else italic text. */
function captionNode(s: WordSession, text: string): PmNode {
  const style = [...s.styles.byId.values()].find((st) => st.type === 'paragraph' && /^caption$/i.test(st.name))?.id ?? null
  const marks = style ? [] : [s.editor.schema.marks.italic.create()]
  return s.editor.schema.nodes.wParagraph.create({ style }, s.editor.schema.text(text, marks))
}
