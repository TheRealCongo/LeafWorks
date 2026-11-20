/**
 * Raw blocks are kept exactly as written, so the spell checker leaves them alone: each one gets spellcheck="false".
 * (Labels are drawn by the style, not typed, so there is nothing to check in them.) The plugin is added to each
 * document's editor when the document opens.
 */
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Node as PmNode } from '@tiptap/pm/model'
import { NODE } from '../editor/schema'
import { session, useDocs } from './documents'

const found = new WeakMap<PmNode, DecorationSet>()

const noSpellcheck = new Plugin({
  key: new PluginKey('noSpellcheck'),
  props: {
    decorations(state) {
      let set = found.get(state.doc)
      if (!set) {
        const marks: Decoration[] = []
        state.doc.forEach((node, pos) => {
          if (node.type.name === NODE.raw) marks.push(Decoration.node(pos, pos + node.nodeSize, { spellcheck: 'false' }))
        })
        set = DecorationSet.create(state.doc, marks)
        found.set(state.doc, set)
      }
      return set
    }
  }
})

/** Adds the plugin to every open document's editor, now and as documents open. Call once. */
export function installNoSpellcheck(): void {
  const done = new WeakSet<object>()
  const sync = (): void => {
    for (const d of useDocs.getState().docs) {
      const s = session(d.id)
      if (!s || done.has(s.editor)) continue
      done.add(s.editor)
      s.editor.registerPlugin(noSpellcheck)
    }
  }
  useDocs.subscribe(sync)
  sync()
}
