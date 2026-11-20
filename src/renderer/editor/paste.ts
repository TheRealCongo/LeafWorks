/**
 * Paste. Pasted HTML is reduced to TG: `h2` is a band, `h3` a subhead, `li` a
 * bullet, `table` a table, `b`/`strong`, `i`/`em` and `a` with an http or https address are the three marks, and
 * everything else is a plain paragraph. Colors, fonts and sizes are dropped.
 *
 * Ctrl+Shift+V pastes plain text. After a rich paste a notice offers "Plain text instead", and after a paste of
 * tab-separated text one offers "Paste as table"; both swap the paste in the same undo step, so one Ctrl+Z still
 * undoes the whole paste. Copying inside Press keeps its own blocks as they are.
 */
import { Extension } from '@tiptap/core'
import { Fragment, Slice, type Schema } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import type { Block, Inline, Mark, Run } from '@shared/tg/model'
import { normalizeInline } from '@shared/tg/inline'
import { newId } from '@shared/ids'
import { notify } from '../store/notices'
import { blockToPm, inChapter, inlineToPm } from './pm'
import { NODE } from './schema'

// ---------------------------------------------------------------- HTML to TG blocks

interface Style {
  bold: boolean
  italic: boolean
  href?: string
}

const PLAIN: Style = { bold: false, italic: false }
const HEAVY = /^(?:bold|bolder|[6-9]\d\d)$/

/** Tags that start and end a block. Everything else is read as text inside a block. */
const BLOCKS = new Set([
  'address', 'article', 'aside', 'blockquote', 'body', 'caption', 'center', 'dd', 'details', 'div', 'dl', 'dt', 'fieldset', 'figcaption',
  'figure', 'footer', 'form', 'h1', 'h4', 'h5', 'h6', 'header', 'hgroup', 'html', 'main', 'nav', 'p', 'pre', 'section', 'summary', 'td',
  'th', 'tr', 'thead', 'tbody', 'tfoot', 'li', 'ul', 'ol', 'table', 'hr', 'h2', 'h3'
])
const SKIPPED = new Set([
  'script', 'style', 'head', 'meta', 'link', 'title', 'template', 'noscript', 'svg', 'canvas', 'img', 'video', 'audio', 'iframe', 'object',
  'embed', 'button', 'input', 'select', 'textarea', 'colgroup', 'col', 'map', 'xml'
])

/** What an element adds to the style of the text inside it: only bold, italic and a link survive. */
function styleOf(el: HTMLElement, tag: string, parent: Style): Style {
  const s: Style = { ...parent }
  if (tag === 'b' || tag === 'strong') s.bold = true
  if (tag === 'i' || tag === 'em') s.italic = true
  // An explicit weight or style wins: Google Docs wraps a whole copy in <b style="font-weight:normal">.
  const weight = el.style?.fontWeight
  const slant = el.style?.fontStyle
  if (weight) s.bold = HEAVY.test(weight)
  if (slant) s.italic = slant === 'italic' || slant === 'oblique'
  if (tag === 'a') {
    const href = (el.getAttribute('href') ?? '').trim()
    s.href = /^https?:\/\//i.test(href) ? href : undefined
  }
  return s
}

const cleanText = (raw: string): string => raw.replace(/[\u200b\u2060\ufeff]/g, '').replace(/[ \t\r\n\f\u00a0]+/g, ' ')

/** Runs of text being collected into one block. */
class Runs {
  private items: Run[] = []

  add(text: string, st: Style): void {
    const t = cleanText(text)
    if (!t) return
    const run: Run = { text: t }
    const marks: Mark[] = []
    if (st.bold) marks.push('bold')
    if (st.italic) marks.push('italic')
    if (marks.length) run.marks = marks
    if (st.href) run.href = st.href
    this.items.push(run)
  }

  /** The text with single spaces and none at either end (a phrase pasted into a line keeps its edge spaces: `ends`). */
  done(ends = false): Inline {
    const out: Run[] = []
    for (const r of this.items) {
      const spaced = out.length && out[out.length - 1].text.endsWith(' ') && r.text.startsWith(' ')
      const text = spaced ? r.text.slice(1) : r.text
      if (text) out.push({ ...r, text })
    }
    if (out.length && !ends) {
      out[0] = { ...out[0], text: out[0].text.replace(/^ +/, '') }
      const last = out.length - 1
      out[last] = { ...out[last], text: out[last].text.replace(/ +$/, '') }
    }
    return normalizeInline(out.filter((r) => r.text))
  }
}

/** The text of one node, block boundaries read as spaces: for headings, list items and table cells. */
function gatherNode(child: Node, st: Style, into: Runs): void {
  if (child.nodeType === 3) {
    into.add(child.nodeValue ?? '', st)
    return
  }
  if (child.nodeType !== 1) return
  const el = child as HTMLElement
  const tag = el.tagName.toLowerCase()
  if (SKIPPED.has(tag) || el.hidden || el.style?.display === 'none') return
  if (tag === 'br') {
    into.add(' ', st)
    return
  }
  gather(el, styleOf(el, tag, st), into)
  if (BLOCKS.has(tag)) into.add(' ', st)
}

function gather(node: Node, st: Style, into: Runs): void {
  for (const child of Array.from(node.childNodes)) gatherNode(child, st, into)
}

const para = (text: Inline): Block => ({ id: newId('b_'), type: 'para', numbered: false, label: null, text })

/** A table cell is one line without "|", which TG's table syntax can't hold. */
const cellText = (i: Inline): Inline => i.map((r) => ({ ...r, text: r.text.replace(/\|/g, '/') }))

function padRows(rows: Inline[][]): Inline[][] {
  const cols = Math.max(...rows.map((r) => r.length))
  return rows.map((r) => (r.length < cols ? [...r, ...Array.from({ length: cols - r.length }, () => [] as Inline)] : r))
}

const emptyCaption = (text: Inline = []): { number: null; text: Inline } => ({ number: null, text })

function tableOf(el: HTMLTableElement, st: Style): Block | null {
  const rows: Inline[][] = []
  for (const tr of Array.from(el.rows)) {
    const row: Inline[] = []
    for (const cell of Array.from(tr.cells)) {
      const runs = new Runs()
      gather(cell, st, runs)
      row.push(cellText(runs.done()))
      for (let k = 1; k < Math.min(Number(cell.getAttribute('colspan')) || 1, 20); k++) row.push([])
    }
    if (row.length) rows.push(row)
  }
  if (!rows.length || rows.every((r) => r.every((c) => !c.length))) return null
  const caption = new Runs()
  if (el.caption) gather(el.caption, st, caption)
  return { id: newId('b_'), type: 'table', widths: null, rows: padRows(rows), caption: emptyCaption(caption.done()) }
}

/** The TG blocks for pasted HTML. Empty when the HTML has no text in it (a picture, say). */
export function htmlToBlocks(html: string): Block[] {
  const body = new DOMParser().parseFromString(html, 'text/html').body
  const blocks: Block[] = []
  let cur = new Runs()
  // With no block element in it at all, the HTML is a phrase copied from inside a line.
  let sawBlock = false
  const flush = (ends = false): void => {
    const text = cur.done(ends)
    cur = new Runs()
    if (text.length) blocks.push(para(text))
  }
  const inlineOf = (el: Element, st: Style): Inline => {
    const runs = new Runs()
    gather(el, st, runs)
    return runs.done()
  }

  const visit = (node: Node, st: Style, depth: number): void => {
    if (node.nodeType === 3) {
      cur.add(node.nodeValue ?? '', st)
      return
    }
    if (node.nodeType !== 1) return
    const el = node as HTMLElement
    const tag = el.tagName.toLowerCase()
    if (SKIPPED.has(tag) || el.hidden || el.style?.display === 'none') return
    const next = styleOf(el, tag, st)
    if (tag === 'body' || tag === 'html') {
      for (const child of Array.from(el.childNodes)) visit(child, next, depth)
      return
    }
    if (BLOCKS.has(tag)) sawBlock = true
    switch (tag) {
      case 'h2':
      case 'h3': {
        flush()
        const text = inlineOf(el, next)
        if (!text.length) return
        blocks.push(tag === 'h2' ? { id: newId('b_'), type: 'band', section: false, numeral: null, title: text } : { id: newId('b_'), type: 'subhead', text })
        return
      }
      case 'ul':
      case 'ol':
        flush()
        for (const child of Array.from(el.children)) visit(child, next, depth + 1)
        return
      case 'li': {
        flush()
        let own = new Runs()
        const emit = (): void => {
          const text = own.done()
          own = new Runs()
          if (text.length) blocks.push({ id: newId('b_'), type: 'bullet', level: depth >= 2 ? 2 : 1, text })
        }
        for (const child of Array.from(el.childNodes)) {
          const sub = child.nodeType === 1 ? (child as HTMLElement).tagName.toLowerCase() : ''
          if (sub === 'ul' || sub === 'ol') {
            emit()
            visit(child, next, depth)
          } else {
            gatherNode(child, next, own)
          }
        }
        emit()
        return
      }
      case 'table': {
        flush()
        const t = tableOf(el as HTMLTableElement, next)
        if (t) blocks.push(t)
        return
      }
      case 'pre':
        flush()
        for (const line of (el.textContent ?? '').split(/\r?\n/)) if (line.trim()) blocks.push(para([{ text: line.trim().replace(/\s+/g, ' ') }]))
        return
      case 'br':
        cur.add(' ', next)
        return
      case 'hr':
        flush()
        return
    }
    if (BLOCKS.has(tag)) {
      flush()
      for (const child of Array.from(el.childNodes)) visit(child, next, depth)
      flush()
      return
    }
    for (const child of Array.from(el.childNodes)) visit(child, next, depth)
  }

  visit(body, PLAIN, 0)
  flush(!sawBlock)
  return blocks
}

// ---------------------------------------------------------------- plain text

/** One paragraph for each line of pasted text. Only the text is kept. */
export function textToBlocks(text: string): Block[] {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => para([{ text: l }]))
}

/** The rows of tab-separated text (what a spreadsheet copies), or null when it isn't a table: it needs two lines with tabs. */
export function tsvRows(text: string): string[][] | null {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim() !== '')
  if (lines.length < 2 || !lines.every((l) => l.includes('\t'))) return null
  const rows = lines.map((l) => l.split('\t').map((c) => c.trim()))
  const cols = Math.max(...rows.map((r) => r.length))
  if (cols < 2) return null
  return rows.map((r) => [...r, ...Array.from({ length: cols - r.length }, () => '')])
}

/** A table block from rows of text; the first row is the header. */
export function tableFromRows(rows: string[][]): Block {
  const cells = rows.map((r) => r.map((c) => (c ? [{ text: c.replace(/\|/g, '/') }] : []) as Inline))
  return { id: newId('b_'), type: 'table', widths: null, rows: cells, caption: emptyCaption() }
}

// ---------------------------------------------------------------- into the editor

/** Where the paste lands, as far as it changes what is built. `flat`: inside a cell or caption (inline) or in a text-only block. */
export interface PasteCtx {
  numbered: boolean
  chapter: boolean
  flat: 'inline' | 'text' | null
}

export function pasteContext(state: EditorState): PasteCtx {
  const { $from } = state.selection
  const top = $from.depth >= 1 ? $from.node(1) : null
  const parent = $from.parent
  const flat = parent.type.spec.code || parent.type.name === NODE.part ? 'text' : $from.depth > 1 ? 'inline' : null
  return {
    numbered: top?.type.name === NODE.para && !!top.attrs.numbered,
    chapter: top ? inChapter(state.doc, $from.before(1)) : false,
    flat
  }
}

function flatInline(blocks: Block[]): Inline {
  const out: Run[] = []
  const space = (): void => {
    if (out.length) out.push({ text: ' ' })
  }
  for (const b of blocks) {
    if (b.type === 'table') for (const row of b.rows) for (const c of row) (space(), out.push(...c))
    else if (b.type === 'band') (space(), out.push(...b.title))
    else if (b.type === 'para' || b.type === 'bullet' || b.type === 'note' || b.type === 'subhead') (space(), out.push(...b.text))
  }
  return normalizeInline(out)
}

/** The slice a paste puts in. A paragraph at either end joins the text around the caret; the rest are whole blocks. */
export function sliceOf(schema: Schema, blocks: Block[], ctx: PasteCtx): Slice {
  if (ctx.flat) {
    const text = flatInline(blocks)
    const nodes = ctx.flat === 'text' ? (text.length ? [schema.text(text.map((r) => r.text).join(''))] : []) : inlineToPm(schema, text)
    return nodes.length ? new Slice(Fragment.from(nodes), 0, 0) : Slice.empty
  }
  const nodes = blocks.map((b) => blockToPm(schema, b.type === 'para' ? { ...b, numbered: ctx.numbered } : b.type === 'band' ? { ...b, section: ctx.chapter } : b))
  return new Slice(Fragment.from(nodes), blocks[0].type === 'para' ? 1 : 0, blocks[blocks.length - 1].type === 'para' ? 1 : 0)
}

/** Whether the rich paste differs from what pasting its text would have made. */
function isFormatted(blocks: Block[], plain: Block[]): boolean {
  if (blocks.length !== plain.length) return true
  return blocks.some((b) => b.type !== 'para' || b.text.some((r) => r.marks?.length || r.href))
}

interface Pasted {
  /** The paste's own transaction: a swap joins its undo step. */
  tr: Transaction
  from: number
  to: number
  ctx: PasteCtx
  plain: Block[] | null
  table: Block | null
}

export const pasteKey = new PluginKey<Pasted | null>('tgPaste')

/**
 * Pastes clipboard content. Returns false when the editor's own paste should handle it (Press to Press, files).
 * `plain` is Ctrl+Shift+V.
 */
export function pasteInto(view: EditorView, clip: { html: string; text: string }, opts: { plain?: boolean } = {}): boolean {
  const { state } = view
  if (clip.html && !opts.plain && /data-pm-slice/.test(clip.html)) return false
  const plainBlocks = textToBlocks(clip.text)
  let blocks = clip.html && !opts.plain ? htmlToBlocks(clip.html) : []
  const rich = blocks.length > 0
  if (!rich) blocks = plainBlocks
  if (!blocks.length) return false
  const ctx = pasteContext(state)
  const { from: f0, to: t0 } = state.selection
  const tr = state.tr.replaceSelection(sliceOf(state.schema, blocks, ctx))
  const rows = rich ? null : tsvRows(clip.text)
  const keep: Pasted = {
    tr,
    from: tr.mapping.map(f0, -1),
    to: tr.mapping.map(t0, 1),
    ctx,
    plain: rich && plainBlocks.length ? plainBlocks : null,
    table: rows ? tableFromRows(rows) : null
  }
  tr.setMeta(pasteKey, keep).setMeta('paste', true)
  view.dispatch(tr.scrollIntoView())
  if (rich && keep.plain && isFormatted(blocks, plainBlocks)) {
    notify('info', 'Pasted. Fonts, colors and sizes were dropped.', { label: 'Plain text instead', run: () => void swapPaste(view, 'plain') })
  } else if (keep.table) {
    notify('info', 'Pasted as text. It looks like a table.', { label: 'Paste as table', run: () => void swapPaste(view, 'table') })
  }
  return true
}

/** Replaces the last paste with its plain text or as a table, in the same undo step. False when the paste has changed since. */
export function swapPaste(view: EditorView, which: 'plain' | 'table'): boolean {
  const st = pasteKey.getState(view.state)
  const blocks = !st ? null : which === 'plain' ? st.plain : st.table ? [st.table] : null
  if (!st || !blocks?.length) {
    notify('warn', "That paste has changed since, so it can't be switched. Undo it with Ctrl+Z and paste again; Ctrl+Shift+V pastes plain text.")
    return false
  }
  const tr = view.state.tr.replaceRange(st.from, st.to, sliceOf(view.state.schema, blocks, st.ctx))
  tr.setMeta('appendedTransaction', st.tr).setMeta(pasteKey, null)
  view.dispatch(tr.scrollIntoView())
  return true
}

export const TgPaste = Extension.create({
  name: 'tgPaste',
  addProseMirrorPlugins() {
    let plainUntil = 0
    return [
      new Plugin<Pasted | null>({
        key: pasteKey,
        state: {
          init: () => null,
          apply: (tr, prev) => {
            const set = tr.getMeta(pasteKey) as Pasted | null | undefined
            if (set !== undefined) return set
            if (!prev || !tr.docChanged) return prev
            // Numbering that follows the paste is part of it; any other edit ends the offer.
            if (tr.getMeta('appendedTransaction') === prev.tr) return { ...prev, from: tr.mapping.map(prev.from, -1), to: tr.mapping.map(prev.to, 1) }
            return null
          }
        },
        props: {
          // Ctrl+Shift+V asks for plain text; the paste event follows the key.
          handleKeyDown: (_view, e) => {
            if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'v') plainUntil = Date.now() + 1500
            return false
          },
          handlePaste: (view, event) => {
            const cd = (event as ClipboardEvent).clipboardData
            if (!cd) return false
            return pasteInto(view, { html: cd.getData('text/html'), text: cd.getData('text/plain') }, { plain: Date.now() < plainUntil })
          }
        }
      })
    ]
  }
})
