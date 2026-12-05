/**
 * Find and replace in the editor: matches are found in each text block's text and drawn as decorations.
 * Match case, whole word and regular expression; "In" limits the search to the selection or to one block type.
 * Labels, numerals and caption numbers are attributes, not text, so they are never found and Replace never touches
 * them. Replace all is one transaction, so one undo step.
 */
import { Extension } from '@tiptap/core'
import type { Editor } from '@tiptap/core'
import type { Node as PmNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { NODE } from './schema'
import { trackedReplaceMany } from '../word/track'

/** Where to look: the whole document, the selection as it was when chosen, or the text of one kind of block. */
export type FindScope = 'doc' | 'selection' | 'para' | 'bullet' | 'note' | 'subhead' | 'band' | 'table' | 'figure'

export const SCOPE_NODE: Record<Exclude<FindScope, 'doc' | 'selection'>, string> = {
  para: NODE.para,
  bullet: NODE.bullet,
  note: NODE.note,
  subhead: NODE.subhead,
  band: NODE.band,
  table: NODE.table,
  figure: NODE.figure
}

export interface FindOptions {
  query: string
  matchCase: boolean
  wholeWord: boolean
  regex: boolean
  scope: FindScope
  /** For the 'selection' scope: the range to look in. It follows the text as it changes. */
  range: { from: number; to: number } | null
}

export interface Match {
  from: number
  to: number
  /** The matched text, and the regular expression's groups ($1 to $9). */
  text: string
  groups: (string | undefined)[]
}

interface FindState {
  opts: FindOptions
  matches: Match[]
  current: number
  /** Set when the regular expression doesn't compile. */
  error: string | null
  decos: DecorationSet
}

export const findKey = new PluginKey<FindState>('tgFind')

export const EMPTY_FIND: FindOptions = { query: '', matchCase: false, wholeWord: false, regex: false, scope: 'doc', range: null }

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function findRegex(o: FindOptions): RegExp | string {
  if (!o.query) return ''
  let src = o.regex ? o.query : escapeRe(o.query)
  if (o.wholeWord) src = `(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])`
  try {
    return new RegExp(src, `gu${o.matchCase ? '' : 'i'}`)
  } catch (e) {
    return `That regular expression doesn't work: ${e instanceof Error ? e.message : String(e)}`
  }
}

/** Every match in the document, in order. Matches never cross a block boundary or a node that isn't text. */
export function findMatches(doc: PmNode, o: FindOptions): { matches: Match[]; error: string | null } {
  const re = findRegex(o)
  if (typeof re === 'string') return { matches: [], error: re || null }
  const matches: Match[] = []
  const range = o.scope === 'selection' ? o.range : null
  if (o.scope === 'selection' && !range) return { matches, error: null }
  const only = o.scope === 'doc' || o.scope === 'selection' ? null : SCOPE_NODE[o.scope]
  const search = (node: PmNode, pos: number): void => {
    if (range && (pos + node.nodeSize <= range.from || pos >= range.to)) return
    let text = ''
    const map: number[] = []
    node.forEach((child, off) => {
      if (child.isText && child.text) {
        for (let k = 0; k < child.text.length; k++) map.push(pos + 1 + off + k)
        // Words marked deleted (Word's Track changes) are not found: they are going.
        text += child.marks.some((m) => m.type.name === 'wDel') ? '￼'.repeat(child.text.length) : child.text
      } else {
        text += '\uFFFC'
        map.push(pos + 1 + off)
      }
    })
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(text))) {
      if (m[0].length === 0) {
        re.lastIndex++
        continue
      }
      const from = map[m.index]
      const to = map[m.index + m[0].length - 1] + 1
      if (range && (from < range.from || to > range.to)) continue
      matches.push({ from, to, text: m[0], groups: m.slice(1) })
    }
  }
  doc.forEach((top, offset) => {
    if (only && top.type.name !== only) return
    if (top.isTextblock) search(top, offset)
    else
      top.descendants((node, pos) => {
        if (!node.isTextblock) return true
        search(node, offset + 1 + pos)
        return false
      })
  })
  return { matches, error: null }
}

/** The selection scope's range, carried along with the text through a change. */
function followRange(o: FindOptions, tr: Transaction): FindOptions {
  if (!o.range || !tr.docChanged) return o
  return { ...o, range: { from: tr.mapping.map(o.range.from, 1), to: tr.mapping.map(o.range.to, -1) } }
}

function build(doc: PmNode, opts: FindOptions, current: number): FindState {
  const { matches, error } = findMatches(doc, opts)
  const cur = matches.length ? Math.min(Math.max(current, 0), matches.length - 1) : -1
  const decos = DecorationSet.create(doc, matches.map((m, k) => Decoration.inline(m.from, m.to, { class: k === cur ? 'find-hit current' : 'find-hit' })))
  return { opts, matches, current: cur, error, decos }
}

export const TgFind = Extension.create({
  name: 'tgFind',
  addProseMirrorPlugins() {
    return [
      new Plugin<FindState>({
        key: findKey,
        state: {
          init: () => ({ opts: EMPTY_FIND, matches: [], current: -1, error: null, decos: DecorationSet.empty }),
          apply: (tr, prev) => {
            const meta = tr.getMeta(findKey) as { opts?: FindOptions; current?: number } | undefined
            if (meta) return build(tr.doc, meta.opts ?? followRange(prev.opts, tr), meta.current ?? prev.current)
            if (tr.docChanged && prev.opts.query) return build(tr.doc, followRange(prev.opts, tr), prev.current)
            return prev
          }
        },
        props: { decorations: (state) => findKey.getState(state)?.decos }
      })
    ]
  }
})

export function findState(state: EditorState): FindState | undefined {
  return findKey.getState(state)
}

/**
 * Sets what to look for. For the selection scope, `range` is the range to look in; leave it out to keep the range the
 * search already follows.
 */
export function setFind(editor: Editor, opts: Omit<FindOptions, 'range'> & { range?: FindOptions['range'] }): void {
  const prev = findState(editor.state)
  const range = opts.scope === 'selection' ? (opts.range !== undefined ? opts.range : (prev?.opts.range ?? null)) : null
  const full: FindOptions = { ...opts, range }
  // Start from the first match after the cursor.
  const { matches } = findMatches(editor.state.doc, full)
  const after = matches.findIndex((m) => m.from >= editor.state.selection.from)
  editor.view.dispatch(editor.state.tr.setMeta(findKey, { opts: full, current: after < 0 ? 0 : after }).setMeta('addToHistory', false))
}

/** Selects match current+dir and scrolls to it. */
export function stepFind(editor: Editor, dir: 1 | -1): void {
  const st = findState(editor.state)
  if (!st || !st.matches.length) return
  const next = (st.current + dir + st.matches.length) % st.matches.length
  const m = st.matches[next]
  const tr = editor.state.tr.setMeta(findKey, { current: next }).setSelection(TextSelection.create(editor.state.doc, m.from, m.to)).scrollIntoView()
  editor.view.dispatch(tr)
}

/**
 * The text a match is replaced with. In regular-expression mode `$1` to `$9` stand for the groups, `$&` for the whole
 * match and `$$` for a dollar sign; a group the pattern doesn't have stays as typed, one that didn't take part is
 * empty. Without the option the replacement is used exactly as typed.
 */
export function expandReplacement(template: string, m: Pick<Match, 'text' | 'groups'>): string {
  return template.replace(/\$([$&1-9])/g, (all, c: string) => {
    if (c === '$') return '$'
    if (c === '&') return m.text
    const n = Number(c)
    return n > m.groups.length ? all : (m.groups[n - 1] ?? '')
  })
}

const replacement = (o: FindOptions, m: Match, replace: string): string => (o.regex ? expandReplacement(replace, m) : replace)

export function replaceCurrent(editor: Editor, replace: string): void {
  const st = findState(editor.state)
  if (!st || st.current < 0) return
  const m = st.matches[st.current]
  const text = replacement(st.opts, m, replace)
  editor.view.dispatch(trackedReplaceMany(editor.state, [{ from: m.from, to: m.to, text }]) ?? editor.state.tr.insertText(text, m.from, m.to))
  stepFind(editor, 1)
}

/**
 * Replaces every match in one transaction (one undo step). Returns how many. In a Word document with Track changes on,
 * each match is marked deleted and its replacement inserted.
 */
export function replaceAll(editor: Editor, replace: string): number {
  const st = findState(editor.state)
  if (!st || !st.matches.length) return 0
  const edits = st.matches.map((m) => ({ from: m.from, to: m.to, text: replacement(st.opts, m, replace) }))
  const tracked = trackedReplaceMany(editor.state, edits)
  if (tracked) editor.view.dispatch(tracked)
  else {
    const tr = editor.state.tr
    for (const e of [...edits].reverse()) tr.insertText(e.text, e.from, e.to)
    editor.view.dispatch(tr)
  }
  return st.matches.length
}

/** How many matches each top-level block holds, by block id: for the Outline's per-part counts. Empty without a query. */
export function matchCounts(state: EditorState): Map<string, number> {
  const out = new Map<string, number>()
  const st = findState(state)
  if (!st || !st.opts.query || !st.matches.length) return out
  let k = 0
  state.doc.forEach((node, offset) => {
    const end = offset + node.nodeSize
    let n = 0
    while (k < st.matches.length && st.matches[k].from < end) {
      n++
      k++
    }
    if (n && node.attrs.id) out.set(node.attrs.id as string, n)
  })
  return out
}
