/**
 * Typed TG syntax becomes blocks and marks as the writer types:
 *
 *   `## ` band, `### ` subhead, `> ` note, `- ` bullet   at the start of an empty paragraph
 *   `**x**` bold, `*x*` italic                            TG's own marks; `_x_` is plain text in TG
 *   `https://...` and a space                             a link
 *
 * Backspace right after a conversion undoes it. The mark and link rules use TipTap's undoInputRule. The block rules
 * can't: renumbering runs in the same step and TipTap forgets what it could undo once the document changes again, so
 * they keep their own record and undo it themselves. No smart quotes or dashes: the file must stay what the writer typed.
 */
import { Extension, InputRule, markInputRule } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import type { NodeType } from '@tiptap/pm/model'
import { inChapter } from './pm'
import { NODE } from './schema'

interface Converted {
  id: string
  marker: string
  numbered: boolean
}

const convertedKey = new PluginKey<Converted | null>('tgConverted')

/** Characters that may come right before `**` or `*` and still start a mark. */
const BEFORE = '(?:^|[\\s(\\["\'])'
/** The text of a mark: no space at either end, and no `*` inside (TG's rule for italic; bold follows it). */
const INNER = '([^*\\s](?:[^*]*[^*\\s])?)'
export const BOLD_RULE = new RegExp(`${BEFORE}(\\*\\*${INNER}\\*\\*)$`)
export const ITALIC_RULE = new RegExp(`${BEFORE}(\\*${INNER}\\*)$`)
/** An address, then any closing punctuation, then the space that ends it. The punctuation stays outside the link. */
export const LINK_RULE = /(?:^|\s)(https?:\/\/[^\s]*[^\s.,;:!?)\]}'"])[.,;:!?)\]}'"]*\s$/

/** A rule that turns the empty paragraph holding only `marker` into another top-level block type. */
function blockRule(marker: RegExp, node: string, attrs: (chapter: boolean) => Record<string, unknown>): InputRule {
  return new InputRule({
    find: marker,
    undoable: false,
    handler: ({ state, range }) => {
      const $from = state.doc.resolve(range.from)
      const para = $from.parent
      if ($from.depth !== 1 || para.type.name !== NODE.para) return null
      // The marker must be everything in the paragraph.
      if (range.from !== $from.start() || range.to !== $from.end()) return null
      const type: NodeType = state.schema.nodes[node]
      const typed = state.doc.textBetween(range.from, range.to)
      const tr = state.tr.delete(range.from, range.to)
      tr.setNodeMarkup($from.before(), type, { id: para.attrs.id, ...attrs(inChapter(state.doc, $from.before())) })
      tr.setMeta(convertedKey, { id: para.attrs.id as string, marker: typed, numbered: !!para.attrs.numbered })
    }
  })
}

export const TgInputRules = Extension.create({
  name: 'tgInputRules',
  priority: 1000,

  addInputRules() {
    const { marks } = this.editor.schema
    return [
      blockRule(/^##\s$/, NODE.band, (chapter) => ({ section: chapter, numeral: null })),
      blockRule(/^###\s$/, NODE.subhead, () => ({})),
      blockRule(/^>\s$/, NODE.note, () => ({})),
      blockRule(/^-\s$/, NODE.bullet, () => ({ level: 1 })),
      markInputRule({ find: BOLD_RULE, type: marks.bold }),
      markInputRule({ find: ITALIC_RULE, type: marks.italic }),
      new InputRule({
        find: LINK_RULE,
        handler: ({ state, range, match }) => {
          const url = match[1]
          const link = state.schema.marks.link
          const start = range.from + match[0].indexOf(url)
          if (state.doc.rangeHasMark(start, start + url.length, link)) return null
          state.tr.addMark(start, start + url.length, link.create({ href: url }))
        }
      })
    ]
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<Converted | null>({
        key: convertedKey,
        state: {
          init: () => null,
          apply: (tr, prev) => {
            const set = tr.getMeta(convertedKey) as Converted | null | undefined
            if (set !== undefined) return set
            // The numbering that follows a conversion is part of it; anything else the writer does ends the offer.
            if (tr.getMeta('appendedTransaction')) return prev
            return tr.docChanged || tr.selectionSet ? null : prev
          }
        }
      })
    ]
  },

  addKeyboardShortcuts() {
    return {
      // Backspace right after `## ` and the like gives back the paragraph and the typed characters.
      Backspace: ({ editor }) => {
        const done = convertedKey.getState(editor.state)
        const { selection, schema } = editor.state
        if (!done || !selection.empty) return false
        const $from = selection.$from
        if ($from.depth !== 1 || $from.parent.attrs.id !== done.id || $from.parent.content.size !== 0) return false
        const start = $from.start()
        const tr = editor.state.tr
          .setNodeMarkup($from.before(), schema.nodes[NODE.para], { id: done.id, numbered: done.numbered, label: null })
          .insertText(done.marker, start)
        tr.setSelection(TextSelection.create(tr.doc, start + done.marker.length)).setMeta(convertedKey, null)
        editor.view.dispatch(tr)
        return true
      }
    }
  }
})
