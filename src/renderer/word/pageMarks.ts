/**
 * Page starts in a Word document's editor: where each page after the first starts, as the hidden layout found it
 * (store/words.ts runs it a moment after typing stops). In the continuous view each is a zero-width widget at that
 * character, drawn as a dashed line across the page with "Page N" (word.css), so it moves no text. In Print Layout
 * each is a spacer that moves the page's text onto its sheet (printLayout.ts). Between layouts the starts follow the
 * edits; the next layout puts them where the pages now start. Neither holds any text: positionIn and the page map
 * count characters.
 */
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { WordPageStart } from '@shared/api'

const key = new PluginKey<DecorationSet>('wordPageMarks')

export const WordPageMarks = Extension.create({
  name: 'wordPageMarks',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: () => DecorationSet.empty,
          apply: (tr, set) => (tr.getMeta(key) as DecorationSet | undefined) ?? set.map(tr.mapping, tr.doc)
        },
        props: { decorations: (state) => key.getState(state) }
      })
    ]
  }
})

/** The editor position of the character `offset` into a paragraph's text (its DOM, as the layout counted it). */
function positionIn(view: EditorView, para: HTMLElement, offset: number): number | null {
  try {
    if (offset <= 0) return view.posAtDOM(para, 0)
    const walk = document.createTreeWalker(para, NodeFilter.SHOW_TEXT)
    let left = offset
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const len = n.textContent?.length ?? 0
      if (left < len) return view.posAtDOM(n, left)
      left -= len
    }
    return view.posAtDOM(para, para.childNodes.length)
  } catch {
    return null
  }
}

/**
 * Where a page starts in Print Layout (printLayout.ts sizes it): a paragraph that starts the page gets a margin above
 * it (a node decoration, so a list's number moves with it); a table row whose first cell starts the page gets
 * padding; a paragraph split across two pages gets an empty block where the second page's text starts.
 */
function sheetStart(view: EditorView, para: HTMLElement, offset: number, page: number): Decoration | null {
  const pos = positionIn(view, para, offset)
  if (pos === null || pos < 0 || pos > view.state.doc.content.size) return null
  const attrs = { class: 'lw-wsheet-start', 'data-sheet': String(page) }
  if (offset <= 0) {
    const $p = view.state.doc.resolve(pos)
    if (!$p.parent.isTextblock) return null
    const cell = $p.depth >= 3 && $p.node($p.depth - 1).type.name === 'wCell' && $p.index($p.depth - 1) === 0 ? $p.depth - 1 : -1
    if (cell > 0) {
      const at = $p.before(cell - 1)
      return Decoration.node(at, at + $p.node(cell - 1).nodeSize, attrs)
    }
    const at = $p.before()
    return Decoration.node(at, at + $p.parent.nodeSize, attrs)
  }
  return Decoration.widget(
    pos,
    () => {
      const el = document.createElement('span')
      el.className = 'lw-wsheet-gap'
      el.dataset.sheet = String(page)
      el.contentEditable = 'false'
      return el
    },
    { side: -1, key: `sheet-${page}-${pos}`, ignoreSelection: true }
  )
}

/** The table row `index` of the document (rows counted in document order, nested tables' rows too) as a node decoration. */
function rowStart(view: EditorView, index: number, page: number): Decoration | null {
  let k = 0
  let found = null as Decoration | null
  view.state.doc.descendants((n, pos) => {
    if (found) return false
    if (n.type.name === 'wRow' && k++ === index) {
      found = Decoration.node(pos, pos + n.nodeSize, { class: 'lw-wsheet-start', 'data-sheet': String(page) }, { sheetRow: true })
      return false
    }
    return true
  })
  return found
}

/** Where the table rows that start a sheet in Print Layout are (tableGrid.ts ends a merge down's drawing above them). */
export function sheetRows(state: EditorState): Set<number> {
  const set = key.getState(state)
  return new Set((set?.find(undefined, undefined, (spec) => spec.sheetRow === true) ?? []).map((d) => d.from))
}

/**
 * Puts the page starts where the layout says the pages start (`wpi`: the paragraph's index among `.lw-wp`; `row`:
 * the table row's index, when the page starts with a whole row): page lines in the continuous view, the starts of
 * sheets in Print Layout.
 */
export function setPageMarks(view: EditorView, starts: WordPageStart[], layout: 'print' | 'continuous'): void {
  const paras = Array.from(view.dom.querySelectorAll<HTMLElement>('.lw-wp'))
  const decos: Decoration[] = []
  for (const s of starts) {
    const para = paras[s.wpi]
    if (layout === 'print') {
      const d = s.row !== undefined ? rowStart(view, s.row, s.page) : para ? sheetStart(view, para, s.offset, s.page) : null
      if (d) decos.push(d)
      continue
    }
    const pos = para ? positionIn(view, para, s.offset) : null
    if (pos === null || pos < 0 || pos > view.state.doc.content.size) continue
    const page = s.page
    decos.push(
      Decoration.widget(
        pos,
        () => {
          const el = document.createElement('span')
          el.className = 'lw-wpage-mark'
          el.dataset.page = String(page)
          el.contentEditable = 'false'
          return el
        },
        { side: -1, key: `page-${page}-${pos}`, ignoreSelection: true }
      )
    )
  }
  view.dispatch(view.state.tr.setMeta(key, DecorationSet.create(view.state.doc, decos)).setMeta('addToHistory', false))
}
