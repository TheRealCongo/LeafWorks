/**
 * The editor's document plugin and keyboard.
 *
 * TgDoc keeps the PressDoc that matches the ProseMirror document (plugin state). On every edit it converts the
 * changed top-level nodes (pmToDoc, cached per node). When the shape of the document changes (a block added,
 * removed or moved, a paragraph numbered or not), it renumbers and rewrites references, and pushes the new
 * labels, numerals, caption numbers and references back in an appended transaction: the same undo step as the
 * edit. Typing inside a block can't change a number, so it skips that work and stays fast.
 *
 * Ops from elsewhere (Outline, Inspector, agents) arrive as a whole PressDoc through `applyDocToEditor`.
 */
import { Extension } from '@tiptap/core'
import type { Editor } from '@tiptap/core'
import { Plugin, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import type { Node as PmNode } from '@tiptap/pm/model'
import { closeHistory } from '@tiptap/pm/history'
import type { Block, PressDoc } from '@shared/tg/model'
import { renumber } from '@shared/tg/numbering'
import { rewriteRefs } from '@shared/tg/refs'
import { contentKey, derivedKey } from '@shared/tg/keys'
import { newId } from '@shared/ids'
import { blockToPm, metaOf, pmToBlock, pmToDoc, rememberSources, sameMeta, structureKey, type KeepMap } from './pm'
import { NODE } from './schema'
import { editorDoc, tgDocKey } from './docState'
import { TgInputRules } from './inputRules'
import { TgPaste } from './paste'
import { TgRefs } from './refs'
import { hexBefore } from './symbols'

/** A transaction carrying this meta brings its own PressDoc (an op's result, or the renumbered document). */
export const DOC_META = 'tgDoc'

export interface TgSessionLink {
  keep: KeepMap
  initialDoc: PressDoc
  numbering: () => 'tg' | 'none'
}

export { tgDocKey, editorDoc }

/**
 * Tells the editor's document where its file is: a new document gets a path at its first Save as, and everything built
 * from the document afterwards (the PDF export, the page preview) reads it there. It changes no text and adds no undo step.
 */
export function setDocPath(editor: Editor, path: string | null): void {
  const cur = editorDoc(editor.state)
  if (cur.path === path) return
  editor.view.dispatch(editor.state.tr.setMeta(DOC_META, { ...cur, path }).setMeta('addToHistory', false))
}

/** Positions of the top-level nodes by block id. */
function positions(doc: PmNode): Map<string, { pos: number; node: PmNode }> {
  const m = new Map<string, { pos: number; node: PmNode }>()
  doc.forEach((node, pos) => {
    const id = node.attrs.id as string | null
    if (id && !m.has(id)) m.set(id, { pos, node })
  })
  return m
}

const sameBlock = (a: Block, b: Block): boolean => a.type === b.type && contentKey(a) === contentKey(b) && derivedKey(a) === derivedKey(b)

/**
 * Brings `tr` in line with `next`: blocks whose text is unchanged only get their attributes set (so the cursor
 * stays where it is); the rest are replaced.
 */
function patchBlocks(tr: Transaction, next: PressDoc, ids: Iterable<string>): void {
  const schema = tr.doc.type.schema
  const want = new Map(next.blocks.map((b) => [b.id, b]))
  const at = positions(tr.doc)
  const todo = [...new Set(ids)].map((id) => ({ id, p: at.get(id) })).filter((x) => x.p && want.has(x.id)).sort((a, b) => b.p!.pos - a.p!.pos)
  for (const { id, p } of todo) {
    const fresh = blockToPm(schema, want.get(id)!)
    const { pos, node } = p!
    if (node.content.eq(fresh.content)) {
      if (JSON.stringify(node.attrs) !== JSON.stringify(fresh.attrs)) tr.setNodeMarkup(pos, null, fresh.attrs)
    } else if (node.type === fresh.type && node.childCount === fresh.childCount && (node.type.name === NODE.table || node.type.name === NODE.figure)) {
      // Caption number only: set it on the caption node, keep the rest.
      tr.setNodeMarkup(pos, null, fresh.attrs)
      const offs: number[] = []
      let off = pos + 1
      for (let k = 0; k < node.childCount; k++) {
        offs.push(off)
        off += node.child(k).nodeSize
      }
      // Last child first, so earlier positions stay valid.
      for (let k = node.childCount - 1; k >= 0; k--) {
        const a = node.child(k)
        const b = fresh.child(k)
        if (!a.content.eq(b.content)) tr.replaceWith(offs[k], offs[k] + a.nodeSize, b)
        else if (JSON.stringify(a.attrs) !== JSON.stringify(b.attrs)) tr.setNodeMarkup(offs[k], null, b.attrs)
      }
    } else {
      tr.replaceWith(pos, pos + node.nodeSize, fresh)
    }
  }
}

function derive(link: TgSessionLink, trs: readonly Transaction[], oldState: EditorState, newState: EditorState): Transaction | null {
  if (!trs.some((t) => t.docChanged)) return null
  if (trs.some((t) => t.getMeta(DOC_META))) return null
  const before = editorDoc(oldState)
  let doc = editorDoc(newState)
  const tr = newState.tr
  // Split and paste copy a block's id; give copies (and anything without one) a new id.
  const seen = new Set<string>()
  const fix: number[] = []
  newState.doc.forEach((node, pos) => {
    const id = node.attrs.id as string | null
    if (!id || seen.has(id)) fix.push(pos)
    else seen.add(id)
  })
  for (const pos of fix) tr.setNodeAttribute(pos, 'id', newId('b_'))
  if (fix.length) doc = pmToDoc(tr.doc, doc, link.keep)
  if (!fix.length && structureKey(doc) === structureKey(before)) return null
  const r = renumber(doc, { numbering: link.numbering() })
  const w = rewriteRefs(r.doc, r.map)
  patchBlocks(tr, w.doc, [...r.changed, ...w.changed])
  tr.setMeta(DOC_META, w.doc)
  return tr
}

export const TgDoc = Extension.create<{ link: TgSessionLink }>({
  name: 'tgDocState',
  addOptions: () => ({ link: { keep: new Map(), initialDoc: null as unknown as PressDoc, numbering: () => 'tg' as const } }),
  addProseMirrorPlugins() {
    const link = this.options.link
    return [
      new Plugin<PressDoc>({
        key: tgDocKey,
        state: {
          init: () => link.initialDoc,
          apply: (tr, prev, _old, state) => {
            const given = tr.getMeta(DOC_META) as PressDoc | undefined
            if (given) return given
            return tr.docChanged ? pmToDoc(state.doc, prev, link.keep) : prev
          }
        },
        appendTransaction: (trs, oldState, newState) => derive(link, trs, oldState, newState)
      })
    ]
  }
})

/**
 * Puts an op's result in the editor: only the range of top-level nodes that differ is replaced, in one
 * transaction. With `merge`, the change joins the previous undo step (an agent run, a group of applies);
 * otherwise it starts a new one.
 */
export function applyDocToEditor(editor: Editor, next: PressDoc, link: TgSessionLink, opts: { merge?: Transaction | null } = {}): Transaction {
  const { state } = editor
  const cur = state.doc
  const schema = state.schema
  rememberSources(next, link.keep)
  const old = editorDoc(state).blocks
  let tr = state.tr
  // An op on the front matter alone (a cover field, set_meta) gives back the same blocks: nothing to compare.
  if (old !== next.blocks) {
    let i = 0
    while (i < old.length && i < next.blocks.length && old[i].id === next.blocks[i].id && sameBlock(old[i], next.blocks[i])) i++
    let j = 0
    while (
      j < old.length - i && j < next.blocks.length - i &&
      old[old.length - 1 - j].id === next.blocks[next.blocks.length - 1 - j].id &&
      sameBlock(old[old.length - 1 - j], next.blocks[next.blocks.length - 1 - j])
    ) j++
    let from = 0
    for (let k = 0; k < i; k++) from += cur.child(k).nodeSize
    let to = from
    for (let k = i; k < cur.childCount - j; k++) to += cur.child(k).nodeSize
    const nodes = next.blocks.slice(i, next.blocks.length - j).map((b) => blockToPm(schema, b))
    if (nodes.length || to > from) {
      if (!nodes.length && cur.childCount - j - i === cur.childCount) nodes.push(blockToPm(schema, { id: newId('b_'), type: 'para', numbered: false, label: null, text: [] }))
      tr.replaceWith(from, to, nodes)
    }
  }
  // The front matter is the document's attribute: a change to it is a step, so it undoes and counts as a change.
  if (!sameMeta(metaOf(cur), next.meta)) tr.setDocAttribute('meta', next.meta)
  tr.setMeta(DOC_META, next)
  if (opts.merge) tr.setMeta('appendedTransaction', opts.merge)
  else tr = closeHistory(tr)
  editor.view.dispatch(tr)
  return tr
}

// ---------------------------------------------------------------- keyboard

/** The top-level node the selection starts in, with its position and index. */
export function topLevel(state: EditorState): { node: PmNode; pos: number; index: number } | null {
  const $from = state.selection.$from
  if ($from.depth < 1) {
    const node = state.doc.nodeAt($from.pos)
    return node ? { node, pos: $from.pos, index: $from.index(0) } : null
  }
  const index = $from.index(0)
  return { node: $from.node(1), pos: $from.before(1), index }
}

function insertAfter(editor: Editor, node: PmNode): boolean {
  const { state } = editor
  const top = topLevel(state)
  if (!top) return false
  const at = top.pos + top.node.nodeSize
  const tr = state.tr.insert(at, node)
  tr.setSelection(TextSelection.near(tr.doc.resolve(at + 1)))
  editor.view.dispatch(tr.scrollIntoView())
  return true
}

/** An empty paragraph, numbered or not, with a new id. */
export function newPara(editor: Editor, numbered: boolean): PmNode {
  return editor.schema.nodes[NODE.para].create({ id: newId('b_'), numbered, label: null })
}

/** Ctrl+Enter: a new numbered paragraph after the block the caret is in. */
export function newParagraphAfter(editor: Editor): boolean {
  return insertAfter(editor, newPara(editor, true))
}

function inside(state: EditorState, name: string): number {
  const $from = state.selection.$from
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === name) return d
  return -1
}

/** Tab in a table: the next cell, or a new row after the last one. */
function moveCell(editor: Editor, dir: 1 | -1): boolean {
  const { state } = editor
  const dc = inside(state, 'tgCell')
  if (dc < 0) return false
  const $from = state.selection.$from
  const cells: number[] = []
  const table = $from.node(dc - 2)
  const tablePos = $from.before(dc - 2)
  table.forEach((row, rowOff) => {
    if (row.type.name !== 'tgRow') return
    row.forEach((_cell, cellOff) => cells.push(tablePos + 1 + rowOff + 1 + cellOff))
  })
  const here = cells.indexOf($from.before(dc))
  const target = here + dir
  if (target >= 0 && target < cells.length) {
    const pos = cells[target]
    const cell = state.doc.nodeAt(pos)!
    const tr = state.tr.setSelection(TextSelection.create(state.doc, pos + 1, pos + 1 + cell.content.size))
    editor.view.dispatch(tr.scrollIntoView())
    return true
  }
  if (dir === 1) {
    // After the last cell: a new row, as wide as the header.
    const cols = table.firstChild?.childCount ?? 1
    let rowEnd = tablePos + 1
    table.forEach((child) => {
      if (child.type.name === 'tgRow') rowEnd += child.nodeSize
    })
    const row = editor.schema.nodes.tgRow.create(null, Array.from({ length: cols }, () => editor.schema.nodes.tgCell.create()))
    const tr = state.tr.insert(rowEnd, row)
    tr.setSelection(TextSelection.create(tr.doc, rowEnd + 2))
    editor.view.dispatch(tr.scrollIntoView())
    return true
  }
  return true
}

/** Whether a part (or front part) comes before `pos`: paragraphs there are numbered. */
export function numberedHere(doc: PmNode, pos: number): boolean {
  let found = false
  doc.forEach((n, offset) => {
    if (offset < pos && (n.type.name === NODE.part || n.type.name === NODE.front)) found = true
  })
  return found
}

export const TEXT_BLOCKS: ReadonlySet<string> = new Set([NODE.para, NODE.bullet, NODE.note, NODE.subhead, NODE.band])

/** Ctrl+Shift+Enter: a page break after this block (in place of it when it is an empty text block), then room to write. */
export function insertPageBreak(editor: Editor): boolean {
  const { state, schema } = editor
  const top = topLevel(state)
  if (!top) return false
  const brk = schema.nodes[NODE.pagebreak].create({ id: newId('b_') })
  const end = top.pos + top.node.nodeSize
  const blank = TEXT_BLOCKS.has(top.node.type.name) && top.node.content.size === 0
  const tr = state.tr
  if (blank) tr.replaceWith(top.pos, end, brk)
  else tr.insert(end, brk)
  const after = (blank ? top.pos : end) + 1
  const next = tr.doc.nodeAt(after)
  if (!next || !next.isTextblock) tr.insert(after, newPara(editor, numberedHere(tr.doc, after)))
  tr.setSelection(TextSelection.create(tr.doc, after + 1))
  editor.view.dispatch(tr.scrollIntoView())
  return true
}

/** Alt+X: the hex code before the caret ("00B0" or "U+00B0") becomes its character. */
export function hexToChar(editor: Editor): boolean {
  const { state } = editor
  const { selection } = state
  const $from = selection.$from
  if (!selection.empty || !$from.parent.isTextblock) return false
  const hit = hexBefore($from.parent.textBetween(0, $from.parentOffset))
  if (!hit) return true
  // The character takes the marks of the code it replaces (not stored marks left over from a rule that just ran).
  const from = $from.pos - hit.length
  editor.view.dispatch(state.tr.replaceWith(from, $from.pos, editor.schema.text(hit.char, state.doc.resolve(from + 1).marks())))
  return true
}

function setBulletLevel(editor: Editor, level: 1 | 2): boolean {
  const top = topLevel(editor.state)
  if (!top || top.node.type.name !== NODE.bullet) return false
  if (top.node.attrs.level === level) return true
  editor.view.dispatch(editor.state.tr.setNodeMarkup(top.pos, null, { ...top.node.attrs, level }))
  return true
}

export const TgKeys = Extension.create({
  name: 'tgKeys',
  priority: 1000,
  // Typed syntax, paste and the drawing of references belong with the keys: one extension for how the editor is written in.
  addExtensions: () => [TgInputRules, TgPaste, TgRefs],
  addKeyboardShortcuts() {
    const editor = this.editor
    return {
      // Ctrl+Enter: a new numbered paragraph after this block.
      'Mod-Enter': () => newParagraphAfter(editor),
      'Mod-Shift-Enter': () => insertPageBreak(editor),
      'Alt-x': () => hexToChar(editor),
      // TG has no line break, so Shift+Enter does what Enter does.
      'Shift-Enter': () => {
        const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
        editor.view.someProp('handleKeyDown', (f) => f(editor.view, enter))
        return true
      },
      Tab: () => moveCell(editor, 1) || setBulletLevel(editor, 2) || true,
      'Shift-Tab': () => moveCell(editor, -1) || setBulletLevel(editor, 1) || true,
      Enter: () => {
        const top = topLevel(editor.state)
        if (!top) return false
        const t = top.node.type.name
        const empty = top.node.content.size === 0
        if (t === NODE.bullet && empty) {
          // Enter on an empty bullet ends the list.
          editor.view.dispatch(editor.state.tr.setNodeMarkup(top.pos, editor.schema.nodes[NODE.para], { id: top.node.attrs.id, numbered: false, label: null }))
          return true
        }
        const { selection } = editor.state
        const atEnd = selection.empty && selection.$from.parentOffset === top.node.content.size && selection.$from.depth === 1
        // At the end of a block, Enter starts the next one. (Left to ProseMirror it would pick the first text block type
        // the document allows, which is a chapter heading.) In the middle of the text it splits the block as usual.
        if (atEnd && t === NODE.para) return insertAfter(editor, newPara(editor, !!top.node.attrs.numbered))
        if (atEnd && t === NODE.bullet) return insertAfter(editor, editor.schema.nodes[NODE.bullet].create({ id: newId('b_'), level: top.node.attrs.level }))
        if (atEnd && t === NODE.note) return insertAfter(editor, newPara(editor, numberedHere(editor.state.doc, top.pos)))
        if (t === NODE.part) return insertAfter(editor, newPara(editor, false))
        if (t === NODE.band || t === NODE.subhead) return insertAfter(editor, newPara(editor, true))
        if (t === NODE.front || t === NODE.pagebreak || t === NODE.comment) return insertAfter(editor, newPara(editor, false))
        if (inside(editor.state, 'tgCell') >= 0) return moveCell(editor, 1)
        if (inside(editor.state, 'tgTableCaption') >= 0 || inside(editor.state, 'tgFigCaption') >= 0) return insertAfter(editor, newPara(editor, true))
        return false
      }
    }
  }
})
