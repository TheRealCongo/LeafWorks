/**
 * Suggestion marks in the editor, drawn from the sidecar and never written to the file: the words a suggestion takes
 * away struck through, the words it adds underlined, both in the author's color. The markup switch (#40) chooses
 * what shows: All, Simple (the result with a bar in the margin), None (the result as if accepted), Original (the
 * text as it is, as if rejected).
 *
 * The store (src/renderer/store/suggestions.ts) places the suggestions and hands them over with setSuggestionMarks;
 * between two placements the marks follow the edits. Hovering a mark shows a popover with Accept and Reject.
 */
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { Node as PmNode } from '@tiptap/pm/model'
import type { Placed } from '@shared/review/suggestions'
import './suggestions.css'

export type Markup = 'all' | 'simple' | 'none' | 'original'

/** What a mark and its popover say about a suggestion. */
export interface MarkInfo {
  color: string
  author: string
  kind: string
  /** The old words of a 'text' suggestion, to find them again when the text around them differs. */
  quote: string
  note?: string
}

export interface SuggestionMarks {
  placed: Placed[]
  info: Record<string, MarkInfo>
  markup: Markup
  current: string | null
}

/** What the store does when a mark is used. */
export const suggestionHooks = {
  /** The document of this editor changed. */
  changed: (_view: EditorView): void => {},
  accept: (_view: EditorView, _id: string): void => {},
  reject: (_view: EditorView, _id: string): void => {},
  hover: (_view: EditorView, _id: string): void => {}
}

interface MarkState {
  set: DecorationSet
  marks: SuggestionMarks | null
}

const key = new PluginKey<MarkState>('tgSuggestions')

/** Puts the store's placement in the editor. It changes no text and adds no undo step. */
export function setSuggestionMarks(view: EditorView, marks: SuggestionMarks): void {
  view.dispatch(view.state.tr.setMeta(key, marks).setMeta('addToHistory', false))
}

/** The document range of a suggestion's mark, or null when it has none now. */
export function markRange(state: EditorState, id: string): { from: number; to: number } | null {
  const found = key.getState(state)?.set.find(undefined, undefined, (spec) => spec.sugg === id) ?? []
  if (!found.length) return null
  return { from: Math.min(...found.map((d) => d.from)), to: Math.max(...found.map((d) => d.to)) }
}

/** Puts the caret at a suggestion, scrolls to it and shows its popover. */
export function goToMark(view: EditorView, id: string): boolean {
  const r = markRange(view.state, id)
  if (!r) return false
  const $at = view.state.doc.resolve(Math.min(r.from, view.state.doc.content.size))
  view.dispatch(view.state.tr.setSelection(TextSelection.near($at)).scrollIntoView())
  requestAnimationFrame(() => popover.show(view, id))
  return true
}

/** Where the top-level blocks are, by id. */
function blockPositions(doc: PmNode): Map<string, { pos: number; node: PmNode }> {
  const m = new Map<string, { pos: number; node: PmNode }>()
  doc.forEach((node, pos) => {
    const id = node.attrs.id as string | null
    if (id && !m.has(id)) m.set(id, { pos, node })
  })
  return m
}

/** The document positions of offsets `from`-`to` in a block's text, checked against the quote. */
function textRange(node: PmNode, pos: number, from: number, to: number, quote: string): { from: number; to: number } | null {
  const at: number[] = []
  let text = ''
  node.descendants((n, p) => {
    if (n.isText && n.text) {
      for (let i = 0; i < n.text.length; i++) at.push(pos + 1 + p + i)
      text += n.text
    }
    return true
  })
  let k = text.slice(from, to) === quote ? from : -1
  if (k < 0 && quote) {
    // The block's own text and the editor's differ (a reference drawn otherwise): take the occurrence nearest the offset.
    let best = -1
    for (let i = text.indexOf(quote); i >= 0; i = text.indexOf(quote, i + 1)) if (best < 0 || Math.abs(i - from) < Math.abs(best - from)) best = i
    k = best
  }
  if (k < 0 || !quote.length) return null
  return { from: at[k], to: at[k + quote.length - 1] + 1 }
}

function el(tag: string, cls: string, id: string, color: string, current: boolean): HTMLElement {
  const e = document.createElement(tag)
  e.className = current ? `${cls} current` : cls
  e.dataset.sugg = id
  e.style.setProperty('--sugg-color', color)
  e.contentEditable = 'false'
  return e
}

function build(doc: PmNode, marks: SuggestionMarks): DecorationSet {
  if (marks.markup === 'original' || !marks.placed.length) return DecorationSet.empty
  const shown = marks.markup === 'all'
  const bar = marks.markup === 'simple'
  const blocks = blockPositions(doc)
  const out: Decoration[] = []
  for (const p of marks.placed) {
    const info = marks.info[p.id]
    if (!info) continue
    const cur = marks.current === p.id
    const style = `--sugg-color: ${info.color}`
    const spec = { sugg: p.id }
    const attrs = (cls: string): Record<string, string> => ({ class: cur ? `${cls} current` : cls, 'data-sugg': p.id, style })
    // The widget with what the suggestion adds, after `pos`.
    const adds = (pos: number, inline: boolean): void => {
      if (!p.adds.length) return
      const cls = `${inline ? 'sugg-ins' : 'sugg-ins-block'}${shown ? '' : ' plain'}${bar && !inline ? ' sugg-bar' : ''}`
      out.push(
        Decoration.widget(
          pos,
          () => {
            const w = el(inline ? 'span' : 'div', cls, p.id, info.color, cur)
            if (inline) w.textContent = p.adds[0]
            else for (const t of p.adds) w.appendChild(document.createElement('p')).textContent = t || ' '
            return w
          },
          { side: inline ? 1 : -1, key: `${p.id}:${marks.markup}:${cur ? 1 : 0}:${p.adds.join('\n')}`, ignoreSelection: true, ...spec }
        )
      )
    }
    if (p.kind === 'text') {
      const b = blocks.get(p.blocks[0])
      const r = b && textRange(b.node, b.pos, p.from ?? 0, p.to ?? 0, info.quote)
      if (!b || !r) continue
      out.push(Decoration.inline(r.from, r.to, attrs(shown ? 'sugg-del' : 'sugg-hide'), spec))
      if (bar) out.push(Decoration.node(b.pos, b.pos + b.node.nodeSize, { class: 'sugg-bar', style }, spec))
      adds(r.to, true)
      continue
    }
    if (p.kind === 'insert') {
      const b = p.after === 'start' ? { pos: 0, node: null } : blocks.get(p.after ?? '')
      if (!b) continue
      adds(b.node ? b.pos + b.node.nodeSize : 0, false)
      continue
    }
    let end = -1
    for (const id of p.blocks) {
      const b = blocks.get(id)
      if (!b) continue
      out.push(Decoration.node(b.pos, b.pos + b.node.nodeSize, attrs(shown ? 'sugg-del-block' : 'sugg-hide-block'), spec))
      end = b.pos + b.node.nodeSize
    }
    if (end < 0) continue
    if (p.kind === 'replace') adds(end, false)
    else if (bar) out.push(Decoration.widget(end, () => el('div', 'sugg-gap sugg-bar', p.id, info.color, cur), { side: -1, key: `${p.id}:gap`, ...spec }))
  }
  return DecorationSet.create(doc, out)
}

// ---------------------------------------------------------------- the popover

const popover = {
  box: null as HTMLDivElement | null,
  id: null as string | null,
  view: null as EditorView | null,
  timer: 0 as unknown as ReturnType<typeof setTimeout>,

  show(view: EditorView, id: string): void {
    const marks = key.getState(view.state)?.marks
    const info = marks?.info[id]
    const target = view.dom.querySelector(`[data-sugg="${CSS.escape(id)}"]`) as HTMLElement | null
    if (!info || !target || !view.dom.isConnected) return this.hide()
    clearTimeout(this.timer)
    this.id = id
    this.view = view
    const box = this.box ?? this.make()
    box.querySelector('.who')!.textContent = `${info.kind} · ${info.author}`
    const note = box.querySelector('.note') as HTMLElement
    note.textContent = info.note ?? ''
    note.hidden = !info.note
    box.style.setProperty('--sugg-color', info.color)
    box.hidden = false
    const r = target.getBoundingClientRect()
    const w = box.offsetWidth || 240
    box.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`
    box.style.top = `${Math.min(r.bottom + 4, window.innerHeight - box.offsetHeight - 8)}px`
  },

  make(): HTMLDivElement {
    const box = document.createElement('div')
    box.className = 'popover sugg-pop'
    box.setAttribute('role', 'dialog')
    box.setAttribute('aria-label', 'Suggestion')
    box.innerHTML = '<div class="who"></div><div class="note"></div><div class="acts"><button type="button" class="btn sm primary" data-sugg-accept>Accept</button><button type="button" class="btn sm" data-sugg-reject>Reject</button></div>'
    box.addEventListener('mousedown', (e) => e.preventDefault())
    box.addEventListener('mouseenter', () => clearTimeout(this.timer))
    box.addEventListener('mouseleave', () => this.later())
    box.querySelector('[data-sugg-accept]')!.addEventListener('click', () => this.view && this.id && suggestionHooks.accept(this.view, this.id))
    box.querySelector('[data-sugg-reject]')!.addEventListener('click', () => this.view && this.id && suggestionHooks.reject(this.view, this.id))
    document.body.appendChild(box)
    this.box = box
    return box
  },

  later(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.hide(), 400)
  },

  hide(): void {
    clearTimeout(this.timer)
    if (this.box) this.box.hidden = true
    this.id = null
  }
}

/** Hides the popover (the page changed). */
export function hidePopover(): void {
  popover.hide()
}

/** Shows the popover at a suggestion (after Accept or Reject moved on to it), when it was showing. */
export function movePopover(view: EditorView, id: string | null): void {
  if (!popover.box || popover.box.hidden) return
  if (!id) return popover.hide()
  requestAnimationFrame(() => popover.show(view, id))
}

// ---------------------------------------------------------------- the plugin

export const TgSuggestions = Extension.create({
  name: 'tgSuggestions',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key,
        state: {
          init: (): MarkState => ({ set: DecorationSet.empty, marks: null }),
          apply: (tr, prev): MarkState => {
            const marks = tr.getMeta(key) as SuggestionMarks | undefined
            if (marks) return { set: build(tr.doc, marks), marks }
            return tr.docChanged && prev.set !== DecorationSet.empty ? { set: prev.set.map(tr.mapping, tr.doc), marks: prev.marks } : prev
          }
        },
        props: {
          decorations: (state) => key.getState(state)?.set,
          handleDOMEvents: {
            mouseover: (view, e) => {
              const t = (e.target as HTMLElement | null)?.closest?.('[data-sugg]') as HTMLElement | null
              if (t?.dataset.sugg) {
                if (popover.id !== t.dataset.sugg || popover.box?.hidden) suggestionHooks.hover(view, t.dataset.sugg)
                popover.show(view, t.dataset.sugg)
              }
              return false
            },
            mouseout: (_view, e) => {
              const t = (e.target as HTMLElement | null)?.closest?.('[data-sugg]')
              if (t && !(e.relatedTarget as HTMLElement | null)?.closest?.('.sugg-pop, [data-sugg]')) popover.later()
              return false
            }
          }
        },
        view: () => ({
          update: (view, prev) => {
            if (view.state.doc !== prev.doc) suggestionHooks.changed(view)
          },
          destroy: () => popover.hide()
        })
      })
    ]
  }
})
