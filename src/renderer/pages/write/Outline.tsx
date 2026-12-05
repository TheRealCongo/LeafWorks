/**
 * The Outline: the cover first, then front parts and parts, their sections, numbered paragraphs, tables and figures. Click to go to a
 * block; drag a section or a paragraph to move it (moveBlocks). Each part shows its preflight issue count. The row of
 * the block at the top of the Editor is marked as the writer scrolls ("you are here"), a part folds and unfolds
 * (kept in memory for each document, not saved), and while Find has a query each part shows how many matches it holds.
 * With a Word document in front the pane lists its headings instead (WordOutline.tsx).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { create } from 'zustand'
import type { Node as PmNode } from '@tiptap/pm/model'
import type { Block, PressDoc } from '@shared/tg/model'
import { plainText } from '@shared/tg/inline'
import { moveBlocks } from '@shared/ops/docOps'
import { findState, matchCounts } from '../../editor/find'
import { Pane } from '../../ui/Pane'
import { apply, COVER, currentDoc, revealBlock, selectCover, session, useDocs, type Session } from '../../store/documents'
import { useWords } from '../../store/words'
import { useCoverName } from './Cover'
import { WordOutline } from './WordOutline'

export interface OutlineItem {
  id: string
  level: 0 | 1 | 2
  kind: 'part' | 'section' | 'para' | 'table' | 'figure'
  num: string
  text: string
  /** The last block this item covers when it is dragged (a section runs to the next band or part). */
  lastId: string
  /** The part (or front part) the item sits in; a part's own id for itself. Folding a part hides the rest of its items. */
  owner: string
}

function leadIn(b: Extract<Block, { type: 'para' }>): string {
  const first = b.text[0]
  if (first?.marks?.includes('bold')) return first.text.replace(/\.\s*$/, '')
  const t = plainText(b.text)
  return t.length > 60 ? `${t.slice(0, 60)}…` : t
}

/** The outline's rows, in document order. */
export function outlineOf(doc: PressDoc): OutlineItem[] {
  const out: OutlineItem[] = []
  let section: OutlineItem | null = null
  let part: OutlineItem | null = null
  for (const b of doc.blocks) {
    if (b.type === 'front' || b.type === 'part') {
      part = {
        id: b.id,
        level: 0,
        kind: 'part',
        num: b.type === 'front' ? '' : b.kind === 'chapter' ? b.num.padStart(2, '0') : b.num,
        text: b.type === 'front' ? b.which : `${b.kind === 'chapter' ? 'Chapter' : 'Appendix'} ${b.num} - ${b.title}`,
        lastId: b.id,
        owner: b.id
      }
      section = null
      out.push(part)
    } else if (b.type === 'band') {
      section = { id: b.id, level: 1, kind: 'section', num: b.section ? (b.numeral ?? '') : '', text: plainText(b.title), lastId: b.id, owner: part?.id ?? b.id }
      out.push(section)
    } else if (b.type === 'para' && b.numbered) {
      out.push({ id: b.id, level: section ? 2 : 1, kind: 'para', num: b.label ?? '?', text: leadIn(b), lastId: b.id, owner: part?.id ?? b.id })
    } else if (b.type === 'table') {
      out.push({ id: b.id, level: section ? 2 : 1, kind: 'table', num: b.caption?.number ? `Table ${b.caption.number}` : 'Table', text: b.caption ? plainText(b.caption.text) : '', lastId: b.id, owner: part?.id ?? b.id })
    } else if (b.type === 'figure') {
      out.push({ id: b.id, level: section ? 2 : 1, kind: 'figure', num: b.caption.number ? `Figure ${b.caption.number}` : 'Figure', text: plainText(b.caption.text), lastId: b.id, owner: part?.id ?? b.id })
    }
    if (section && b.type !== 'part' && b.type !== 'front') section.lastId = b.id
    if (part) part.lastId = b.id
  }
  return out
}

/** Preflight issues per part (by the part's heading id). */
function issuesByPart(doc: PressDoc, ids: string[]): Map<string, { errors: number; warnings: number }> {
  const owner = new Map<string, string>()
  let cur = ''
  for (const b of doc.blocks) {
    if (b.type === 'front' || b.type === 'part') cur = b.id
    owner.set(b.id, cur)
  }
  const m = new Map<string, { errors: number; warnings: number }>()
  const issues = useDocs.getState().docs.find((d) => d.id === useDocs.getState().focused)?.issues?.issues ?? []
  for (const i of issues) {
    const p = owner.get(i.at.id)
    if (!p || !ids.includes(p)) continue
    const c = m.get(p) ?? { errors: 0, warnings: 0 }
    if (i.severity === 'error') c.errors++
    else c.warnings++
    m.set(p, c)
  }
  return m
}

// ---------------------------------------------------------------- folding

/** The parts folded in each open document, by document id. In memory only. */
const useFolds = create<{ byDoc: Record<string, string[]> }>(() => ({ byDoc: {} }))

function toggleFold(docId: string, partId: string): void {
  useFolds.setState((st) => {
    const cur = st.byDoc[docId] ?? []
    return { byDoc: { ...st.byDoc, [docId]: cur.includes(partId) ? cur.filter((x) => x !== partId) : [...cur, partId] } }
  })
}

// ---------------------------------------------------------------- you are here

const offsetsCache = new WeakMap<PmNode, number[]>()

/** The start position of each top-level node. Documents never change, so the answer is kept for each one. */
function offsetsOf(doc: PmNode): number[] {
  let o = offsetsCache.get(doc)
  if (!o) {
    o = []
    doc.forEach((_n, pos) => o!.push(pos))
    offsetsCache.set(doc, o)
  }
  return o
}

/** The first block that reaches below the top edge of the Editor: the one the writer is looking at. */
export function blockAtTop(s: Session, scroller: HTMLElement): string | null {
  const { doc } = s.editor.state
  const offsets = offsetsOf(doc)
  const edge = scroller.getBoundingClientRect().top + 6
  let lo = 0
  let hi = offsets.length - 1
  let at = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const el = s.editor.view.nodeDOM(offsets[mid]) as HTMLElement | null
    if (el && el.getBoundingClientRect().bottom <= edge) lo = mid + 1
    else {
      at = mid
      hi = mid - 1
    }
  }
  return (doc.maybeChild(at)?.attrs.id as string | undefined) ?? null
}

/** The id of the block at the top of the focused document's Editor, kept current as the writer scrolls. */
function useTopBlock(docId: string | null): string | null {
  const [top, setTop] = useState<string | null>(null)
  useEffect(() => {
    const s = session(docId)
    const scroller = docId ? document.querySelector<HTMLElement>(`[data-editor-host="${docId}"]`) : null
    if (!s || !scroller) {
      setTop(null)
      return
    }
    let frame = 0
    const read = (): void => {
      frame = 0
      setTop(blockAtTop(s, scroller))
    }
    const soon = (): void => {
      if (!frame) frame = requestAnimationFrame(read)
    }
    read()
    scroller.addEventListener('scroll', soon, { passive: true })
    window.addEventListener('resize', soon)
    s.editor.on('update', soon)
    return () => {
      scroller.removeEventListener('scroll', soon)
      window.removeEventListener('resize', soon)
      s.editor.off('update', soon)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [docId])
  return top
}

/** The Outline row for a block: the last row at or before it in the document. */
export function rowFor(items: OutlineItem[], doc: PressDoc, blockId: string | null): string | null {
  if (!blockId) return null
  const index = new Map(doc.blocks.map((b, i) => [b.id, i]))
  const at = index.get(blockId)
  if (at === undefined) return null
  let found: string | null = null
  for (const it of items) {
    const i = index.get(it.id)
    if (i !== undefined && i <= at) found = it.id
    else if (i !== undefined) break
  }
  return found
}

// ---------------------------------------------------------------- find counts

/** While Find has a query: how many matches each block holds, by block id. */
function useMatchCounts(docId: string | null): Map<string, number> {
  const [counts, setCounts] = useState<Map<string, number>>(new Map())
  useEffect(() => {
    const s = session(docId)
    if (!s) {
      setCounts(new Map())
      return
    }
    let frame = 0
    const read = (): void => {
      frame = 0
      const next = matchCounts(s.editor.state)
      setCounts((prev) => (prev.size === 0 && next.size === 0 ? prev : next))
    }
    const soon = (): void => {
      if (!frame) frame = requestAnimationFrame(read)
    }
    read()
    s.editor.on('transaction', soon)
    return () => {
      s.editor.off('transaction', soon)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [docId])
  return counts
}

/** Matches per part: each block's count goes to the part it sits in. */
function partCounts(doc: PressDoc, byBlock: Map<string, number>): Map<string, number> {
  const out = new Map<string, number>()
  let part = ''
  for (const b of doc.blocks) {
    if (b.type === 'front' || b.type === 'part') part = b.id
    const n = byBlock.get(b.id)
    if (n && part) out.set(part, (out.get(part) ?? 0) + n)
  }
  return out
}

const NONE: string[] = []

/** Whether Find has a query in this document (counts show even when nothing matches). */
function findQuery(docId: string): boolean {
  return !!session(docId) && !!findState(session(docId)!.editor.state)?.opts.query
}

/**
 * The first row: the cover (or the memorandum's first page, or Document details), with its issue count. A click selects
 * it, so the Inspector shows its fields, and shows it at the top of the Editor.
 */
function CoverRow({ docId }: { docId: string }): JSX.Element {
  const lit = useDocs((s) => s.selected === COVER)
  const name = useCoverName()
  const n = useDocs((s) => (s.docs.find((d) => d.id === docId)?.issues?.issues ?? []).filter((i) => i.at.id === COVER && i.severity !== 'info').length)
  const errors = useDocs((s) => (s.docs.find((d) => d.id === docId)?.issues?.issues ?? []).some((i) => i.at.id === COVER && i.severity === 'error'))
  const go = (): void => {
    selectCover(docId)
    const s = session(docId)
    document.querySelector<HTMLElement>(`[data-editor-host="${docId}"]`)?.scrollTo({ top: 0 })
    const el = s?.cover.firstElementChild
    if (el) {
      el.classList.remove('lw-flash')
      void (el as HTMLElement).offsetWidth
      el.classList.add('lw-flash')
      setTimeout(() => el.classList.remove('lw-flash'), 1400)
    }
  }
  return (
    <li
      role="treeitem"
      aria-level={1}
      aria-selected={lit}
      className={lit ? 'ol-row l0 k-part k-cover lit' : 'ol-row l0 k-part k-cover'}
      data-outline="cover"
      tabIndex={-1}
      onClick={go}
      onKeyDown={(e) => {
        const row = e.currentTarget
        if (e.key === 'ArrowDown') (row.nextElementSibling as HTMLElement | null)?.focus()
        else if (e.key === 'End') (row.parentElement?.lastElementChild as HTMLElement | null)?.focus()
        else if (e.key === 'Enter' || e.key === ' ') go()
        else return
        e.preventDefault()
      }}
    >
      <span className="txt">{name}</span>
      {n > 0 && (
        <span className={errors ? 'issues error num' : 'issues warn num'} title={`${n} issue${n === 1 ? '' : 's'}`}>
          {n}
        </span>
      )}
    </li>
  )
}

/** The Outline pane: a Word document's headings when a Word document is in front, else the TG outline. */
export function OutlinePane(): JSX.Element {
  const focused = useDocs((s) => s.focused)
  const word = useWords((s) => s.focused)
  return !focused && word ? <WordOutline key={word} id={word} /> : <TgOutline />
}

function TgOutline(): JSX.Element {
  const focused = useDocs((s) => s.focused)
  const selected = useDocs((s) => s.selected)
  // Re-read the document when its checks run (300 ms after the last change).
  const issues = useDocs((s) => s.docs.find((d) => d.id === s.focused)?.issues)
  const [drag, setDrag] = useState<OutlineItem | null>(null)
  const [over, setOver] = useState<{ id: string; where: 'before' | 'after' } | null>(null)
  const doc = useMemo(() => (focused ? currentDoc(focused) : null), [focused, issues]) // eslint-disable-line react-hooks/exhaustive-deps
  const items = useMemo(() => (doc ? outlineOf(doc) : []), [doc])
  const parts = useMemo(() => (doc ? issuesByPart(doc, items.filter((i) => i.kind === 'part').map((i) => i.id)) : new Map()), [doc, items])
  const folded = useFolds((st) => (focused ? st.byDoc[focused] : undefined)) ?? NONE
  const top = useTopBlock(focused)
  const byBlock = useMatchCounts(focused)
  const finding = byBlock.size > 0 || !!(focused && session(focused) && findQuery(focused))
  const matches = useMemo(() => (doc && finding ? partCounts(doc, byBlock) : new Map<string, number>()), [doc, byBlock, finding])
  const visible = useMemo(() => items.filter((it) => it.kind === 'part' || !folded.includes(it.owner)), [items, folded])
  const hasKids = useMemo(() => new Set(items.filter((it) => it.kind !== 'part').map((it) => it.owner)), [items])
  // The row for the block at the top of the Editor; inside a folded part, the part's own row.
  const here = useMemo(() => {
    const id = doc ? rowFor(items, doc, top) : null
    const it = items.find((x) => x.id === id)
    return it && folded.includes(it.owner) ? it.owner : id
  }, [doc, items, top, folded])
  const list = useRef<HTMLUListElement>(null)

  // Keep the marked row in sight when the writer scrolls a long document.
  useEffect(() => {
    const row = list.current?.querySelector<HTMLElement>('[data-outline-here]')
    const box = list.current?.closest<HTMLElement>('.pane-body')
    if (!row || !box) return
    const r = row.getBoundingClientRect()
    const b = box.getBoundingClientRect()
    if (r.top < b.top) box.scrollTop -= b.top - r.top + 8
    else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom + 8
  }, [here])

  const drop = (target: OutlineItem, where: 'before' | 'after'): void => {
    if (!drag || !focused || drag.id === target.id) return
    const to = drag.lastId !== drag.id ? { id: drag.lastId } : null
    const at = where === 'after' ? { id: target.lastId } : { id: target.id }
    apply(focused, (d) => moveBlocks(d, { id: drag.id }, to, at, where))
  }

  return (
    <Pane id="outline" title="Outline" badge={items.length ? String(items.filter((i) => i.kind === 'para').length) : undefined}>
      {!doc && <p className="placeholder-text">The outline of the open document shows here.</p>}
      <ul className="outline" role="tree" aria-label="Outline" ref={list}>
        {doc && focused && <CoverRow docId={focused} />}
        {visible.map((it, index) => {
          const c = it.kind === 'part' ? parts.get(it.id) : undefined
          const draggable = it.kind === 'section' || it.kind === 'para'
          const isHere = here === it.id
          const isOpen = !folded.includes(it.id)
          return (
            <li
              key={it.id}
              role="treeitem"
              aria-level={it.level + 1}
              aria-selected={selected === it.id}
              aria-expanded={it.kind === 'part' && hasKids.has(it.id) ? isOpen : undefined}
              aria-current={isHere ? 'location' : undefined}
              className={[`ol-row l${it.level} k-${it.kind}`, selected === it.id ? 'lit' : '', isHere ? 'here' : '', over?.id === it.id ? `drop-${over.where}` : ''].filter(Boolean).join(' ')}
              data-outline={it.id}
              // One row is in the Tab order (the one at the top of the Editor, else the first); arrows move between rows.
              tabIndex={(here ? isHere : index === 0) ? 0 : -1}
              onKeyDown={(e) => {
                const row = e.currentTarget
                const go = (el: Element | null | undefined): void => (el as HTMLElement | null)?.focus()
                if (e.key === 'ArrowDown') go(row.nextElementSibling)
                else if (e.key === 'ArrowUp') go(row.previousElementSibling)
                else if (e.key === 'Home') go(row.parentElement?.firstElementChild)
                else if (e.key === 'End') go(row.parentElement?.lastElementChild)
                else if (e.key === 'Enter' || e.key === ' ') revealBlock(it.id)
                else if ((e.key === 'ArrowLeft' && isOpen) || (e.key === 'ArrowRight' && !isOpen)) {
                  if (it.kind === 'part' && hasKids.has(it.id) && focused) toggleFold(focused, it.id)
                } else return
                e.preventDefault()
              }}
              data-outline-here={isHere ? '' : undefined}
              data-outline-num={it.num}
              draggable={draggable}
              onClick={() => revealBlock(it.id)}
              onDragStart={(e) => {
                setDrag(it)
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData('text/x-press-block', it.id)
              }}
              onDragEnd={() => {
                setDrag(null)
                setOver(null)
              }}
              onDragOver={(e) => {
                if (!drag) return
                e.preventDefault()
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                setOver({ id: it.id, where: e.clientY < r.top + r.height / 2 ? 'before' : 'after' })
              }}
              onDragLeave={() => setOver((o) => (o?.id === it.id ? null : o))}
              onDrop={(e) => {
                e.preventDefault()
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                drop(it, e.clientY < r.top + r.height / 2 ? 'before' : 'after')
                setDrag(null)
                setOver(null)
              }}
            >
              {it.kind === 'part' && (
                <button
                  type="button"
                  className="fold"
                  data-outline-fold={it.id}
                  disabled={!hasKids.has(it.id)}
                  aria-label={isOpen ? `Fold ${it.text}` : `Unfold ${it.text}`}
                  title={isOpen ? 'Fold this part' : 'Unfold this part'}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (focused) toggleFold(focused, it.id)
                  }}
                >
                  {isOpen ? <ChevronDown /> : <ChevronRight />}
                </button>
              )}
              {it.num && <span className="num">{it.num}</span>}
              <span className="txt">{it.text}</span>
              {it.kind === 'part' && finding && (
                <span className={matches.get(it.id) ? 'matches num' : 'matches none num'} data-outline-matches={matches.get(it.id) ?? 0} title={`${matches.get(it.id) ?? 0} match${matches.get(it.id) === 1 ? '' : 'es'} in this part`}>
                  {matches.get(it.id) ?? 0}
                </span>
              )}
              {c && (c.errors > 0 || c.warnings > 0) && (
                <span className={c.errors ? 'issues error num' : 'issues warn num'} title={`${c.errors} error${c.errors === 1 ? '' : 's'}, ${c.warnings} warning${c.warnings === 1 ? '' : 's'}`}>
                  {c.errors + c.warnings}
                </span>
              )}
            </li>
          )
        })}
      </ul>
    </Pane>
  )
}
