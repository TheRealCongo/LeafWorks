/**
 * The cover's place in the Draft: one widget at the top of the document, drawn on the page before the first block. The
 * widget is the session's own element (the Editor pane draws the cover into it, pages/write/Cover.tsx); ProseMirror
 * keeps it where it is and leaves alone what happens inside it (typing, the caret, clicks), since the cover's lines are
 * fields of the document, not its text. Its changes come back as front-matter steps (store/documents.ts).
 */
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

const coverKey = new PluginKey('tgCover')

export const TgCover = Extension.create<{ el: HTMLElement | null }>({
  name: 'tgCover',
  addOptions: () => ({ el: null }),
  addProseMirrorPlugins() {
    const el = this.options.el
    if (!el) return []
    const widget = Decoration.widget(0, () => el, { side: -1, key: 'tg-cover', ignoreSelection: true, stopEvent: () => true })
    return [
      new Plugin({
        key: coverKey,
        props: { decorations: (state) => DecorationSet.create(state.doc, [widget]) }
      })
    ]
  }
})
