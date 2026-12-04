/**
 * Page lines in a Word document's editor: where each page after the first starts, as the hidden layout found it
 * (store/words.ts runs it a moment after typing stops). Each is a zero-width widget at that character, drawn as a
 * dashed line across the page with "Page N" (word.css), so it moves no text. Between layouts the lines follow the
 * edits; the next layout puts them where the pages now start.
 */
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'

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

/** Puts the page lines where the layout says the pages start (`wpi`: the paragraph's index among `.lw-wp`). */
export function setPageMarks(view: EditorView, starts: { page: number; wpi: number; offset: number }[]): void {
  const paras = Array.from(view.dom.querySelectorAll<HTMLElement>('.lw-wp'))
  const decos: Decoration[] = []
  for (const s of starts) {
    const para = paras[s.wpi]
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
