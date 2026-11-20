// A headless editor for the editor's unit tests: the real schema, the document plugin, the keys, find. It needs a
// DOM, so the tests that use it start with `// @vitest-environment jsdom`.
import { Editor, getSchema } from '@tiptap/core'
import type { Extension } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import type { PressDoc } from '@shared/tg/model'
import { docToPm, rememberSources } from '@renderer/editor/pm'
import { TgDoc, TgKeys, type TgSessionLink } from '@renderer/editor/extensions'
import { editorDoc } from '@renderer/editor/docState'
import { TgFind } from '@renderer/editor/find'
import { tgExtensions } from '@renderer/editor/schema'

// jsdom has no layout. ProseMirror asks ranges for rectangles when it scrolls to the caret.
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  const none = { length: 0, item: () => null, [Symbol.iterator]: function* () {} }
  Range.prototype.getClientRects = () => none as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) })
}

export const CHAPTER = [
  '# Preface', '', 'P-1. **Intro.** Before.', '',
  '# Chapter 1 - One', '<!-- header: One -->', '',
  '1-1. First.', '',
  '1-2. Second.', '',
  '1-3. Third, see paragraph 1-2.', ''
].join('\n')

export function makeEditor(src: string = CHAPTER, extra: (Extension)[] = []): Editor {
  const doc = parseTg(src, null)
  const link: TgSessionLink = { keep: rememberSources(doc), initialDoc: doc, numbering: () => 'tg' }
  const extensions = tgExtensions({ docPath: null }, [TgDoc.configure({ link }), TgKeys, TgFind, ...extra])
  const schema = getSchema(extensions)
  return new Editor({ element: document.createElement('div'), extensions, content: docToPm(doc, schema).toJSON(), injectCSS: false })
}

export const docOf = (e: Editor): PressDoc => editorDoc(e.state)
/** What Save would write. */
export const textOf = (e: Editor): string => serializeTg(editorDoc(e.state))

/** Puts the caret at the end of the block with this label (or the text it contains). */
export function caretIn(e: Editor, find: string, at: 'start' | 'end' = 'end'): number {
  let pos = -1
  e.state.doc.forEach((node, p) => {
    if (pos < 0 && (node.attrs.label === find || node.textContent.includes(find))) pos = at === 'end' ? p + node.nodeSize - 1 : p + 1
  })
  if (pos < 0) throw new Error(`No block with ${find}`)
  e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, pos)))
  return pos
}

/** Types text one character at a time, as the browser reports it, so the input rules see each one. */
export function typeText(e: Editor, text: string): void {
  for (const ch of text) {
    const { view } = e
    const { from, to } = view.state.selection
    if (!view.someProp('handleTextInput', (f) => f(view, from, to, ch, () => view.state.tr.insertText(ch, from, to)))) view.dispatch(view.state.tr.insertText(ch, from, to))
  }
}

/** A key press as the editor's keymaps see it. Returns whether one of them handled it. */
export function press(e: Editor, key: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}): boolean {
  const ev = new KeyboardEvent('keydown', { key, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, altKey: !!mods.alt, bubbles: true, cancelable: true })
  return !!e.view.someProp('handleKeyDown', (f) => f(e.view, ev))
}
