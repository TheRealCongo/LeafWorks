/**
 * References in the editor. A reference ("paragraph 1-3", "Table 2-1") is underlined; hovering it shows the first line
 * of the block it names (in a small tooltip), and Ctrl+click goes there. The Insert reference picker lists what can be named.
 *
 * Which text is a reference, and how the numbers stay current, is src/shared/tg/refs.ts; this only draws and
 * navigates. Decorations are kept up to date one text block at a time, so typing stays fast in a long document.
 */
import { Extension } from '@tiptap/core'
import type { Node as PmNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { Block, PressDoc } from '@shared/tg/model'
import { plainText } from '@shared/tg/inline'
import { keyLabel, refsInText, targetIndex } from '@shared/tg/refs'
import { editorDoc } from './docState'

const refsKey = new PluginKey<DecorationSet>('tgRefs')

/** The text blocks that can hold a reference (the same places src/shared/tg/refs.ts looks in). */
const HOLDS = new Set(['tgPara', 'tgNote', 'tgBullet', 'tgCell', 'tgTableCaption', 'tgFigCaption'])

function blockDecos(node: PmNode, pos: number): Decoration[] {
  if (!HOLDS.has(node.type.name) || !node.textContent) return []
  const out: Decoration[] = []
  const phrases = new Set<number>()
  for (const r of refsInText(node.textContent, 'text')) {
    // The first label of a reference carries its keyword ("paragraphs 1-21"), the others just their number.
    const from = phrases.has(r.phrase.start) ? r.start : r.phrase.start
    phrases.add(r.phrase.start)
    out.push(Decoration.inline(pos + 1 + from, pos + 1 + r.end, { class: 'tg-ref', 'data-ref': r.key }))
  }
  return out
}

function allDecos(doc: PmNode): Decoration[] {
  const out: Decoration[] = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    out.push(...blockDecos(node, pos))
    return false
  })
  return out
}

/** The first line of a block, as the hover shows it. */
export function firstLine(b: Block, max = 110): string {
  let t = ''
  switch (b.type) {
    case 'para':
    case 'note':
    case 'bullet':
    case 'subhead':
      t = plainText(b.text)
      break
    case 'band':
      t = plainText(b.title)
      break
    case 'part':
      t = b.title
      break
    case 'table':
      t = b.caption ? plainText(b.caption.text) : b.rows[0].map(plainText).join(', ')
      break
    case 'figure':
      t = plainText(b.caption.text)
      break
    case 'front':
      t = b.which
      break
    default:
      t = ''
  }
  t = t.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t
}

const kindWord = (key: string): string => (/^(?:Chapter|Appendix|Figure|Table) /.test(key) ? key : `Paragraph ${key}`)

/** What hovering a reference shows: the block it names, or why it names nothing. */
export function refTitle(doc: PressDoc, key: string): string {
  const id = targetIndex(doc).get(key)
  const b = id ? doc.blocks.find((x) => x.id === id) : undefined
  if (!b) return `Nothing is numbered ${keyLabel(key)} now. Check the number.`
  return `${kindWord(key)}: ${firstLine(b)} (Ctrl+click goes there)`
}

/** Puts the caret in the block with this id and scrolls it into view. */
export function goToBlock(view: EditorView, id: string): boolean {
  let at = -1
  view.state.doc.forEach((node, pos) => {
    if (at < 0 && node.attrs.id === id) at = pos
  })
  if (at < 0) return false
  const node = view.state.doc.nodeAt(at)!
  const sel = node.isAtom ? view.state.selection : TextSelection.near(view.state.doc.resolve(at + 1))
  view.dispatch(view.state.tr.setSelection(sel))
  ;(view.nodeDOM(at) as HTMLElement | null)?.scrollIntoView?.({ block: 'center' })
  view.focus()
  return true
}

export interface RefTarget {
  id: string
  kind: 'paragraph' | 'table' | 'figure'
  /** "1-3", "Table 2-1", "Figure 3-1". */
  label: string
  /** What the picker types: "paragraph 1-3", "Table 2-1", "Figure 3-1". */
  text: string
  /** The target's first line. */
  line: string
}

/** What a reference can name: the numbered paragraphs, tables and figures, in document order. */
export function referenceTargets(doc: PressDoc): RefTarget[] {
  const out: RefTarget[] = []
  for (const b of doc.blocks) {
    if (b.type === 'para' && b.numbered && b.label) out.push({ id: b.id, kind: 'paragraph', label: b.label, text: `paragraph ${b.label}`, line: firstLine(b) })
    else if (b.type === 'table' && b.caption?.number) out.push({ id: b.id, kind: 'table', label: `Table ${b.caption.number}`, text: `Table ${b.caption.number}`, line: firstLine(b) })
    else if (b.type === 'figure' && b.caption.number) out.push({ id: b.id, kind: 'figure', label: `Figure ${b.caption.number}`, text: `Figure ${b.caption.number}`, line: firstLine(b) })
  }
  return out
}

// The hover text is a small tooltip outside the editor's own DOM: a title attribute set on a reference would be a
// change ProseMirror sees and draws again.
let tip: HTMLDivElement | null = null

function showTip(near: HTMLElement, text: string): void {
  if (!tip) {
    tip = document.createElement('div')
    tip.className = 'ref-tip'
    tip.setAttribute('role', 'tooltip')
    document.body.appendChild(tip)
  }
  tip.textContent = text
  tip.hidden = false
  const r = near.getBoundingClientRect()
  const w = tip.offsetWidth || 0
  tip.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - w - 4))}px`
  tip.style.top = `${r.bottom + 4}px`
}

function hideTip(): void {
  if (tip) tip.hidden = true
}

export const TgRefs = Extension.create({
  name: 'tgRefs',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: refsKey,
        state: {
          init: (_config, state) => DecorationSet.create(state.doc, allDecos(state.doc)),
          apply: (tr, prev) => {
            if (!tr.docChanged) return prev
            let set = prev.map(tr.mapping, tr.doc)
            // Draw again only the text blocks the transaction touched.
            const touched = new Map<number, PmNode>()
            tr.mapping.maps.forEach((map, i) => {
              map.forEach((_a, _b, from, to) => {
                const rest = tr.mapping.slice(i + 1)
                const lo = Math.max(0, rest.map(from, -1))
                const hi = Math.min(tr.doc.content.size, rest.map(to, 1))
                tr.doc.nodesBetween(lo, hi, (node, pos) => {
                  if (!node.isTextblock) return true
                  touched.set(pos, node)
                  return false
                })
              })
            })
            for (const [pos, node] of touched) {
              set = set.remove(set.find(pos, pos + node.nodeSize))
              const add = blockDecos(node, pos)
              if (add.length) set = set.add(tr.doc, add)
            }
            return set
          }
        },
        view: () => ({ destroy: hideTip }),
        props: {
          decorations: (state) => refsKey.getState(state),
          handleDOMEvents: {
            // The target's first line, worked out when the pointer arrives rather than for every reference.
            mouseover: (view, event) => {
              const el = (event.target as HTMLElement | null)?.closest?.('.tg-ref') as HTMLElement | null
              if (el?.dataset.ref) showTip(el, refTitle(editorDoc(view.state), el.dataset.ref))
              return false
            },
            mouseout: (_view, event) => {
              const to = (event as MouseEvent).relatedTarget as HTMLElement | null
              if (!to?.closest?.('.tg-ref')) hideTip()
              return false
            },
            mousedown: () => {
              hideTip()
              return false
            },
            keydown: () => {
              hideTip()
              return false
            },
            click: (view, event) => {
              if (!(event.ctrlKey || event.metaKey)) return false
              const el = (event.target as HTMLElement | null)?.closest?.('.tg-ref') as HTMLElement | null
              const id = el?.dataset.ref ? targetIndex(editorDoc(view.state)).get(el.dataset.ref) : undefined
              if (!id) return false
              event.preventDefault()
              return goToBlock(view, id)
            }
          }
        }
      })
    ]
  }
})
