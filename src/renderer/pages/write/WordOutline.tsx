/**
 * The Outline pane for a Word document: its headings (levels 1-9, by style or outline level, also inside tables and
 * content controls; the table of contents' own entries are left out), one row each, indented by level. Click, Enter or
 * Space puts the caret on the heading and scrolls it to the top. The row of the heading above the top of the page is
 * marked as the writer scrolls ("you are here"). A heading with lower headings under it folds (in memory only). The
 * list is read again 300 ms after the last edit. Positions are ProseMirror's, so it works in Print Layout and in the
 * continuous view alike.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { create } from 'zustand'
import { Pane } from '../../ui/Pane'
import { wordSession, type WordSession } from '../../store/words'
import { wordHeadings } from '../../word/toc'

export interface WordOutlineRow {
  /** The heading paragraph's position. */
  pos: number
  level: number
  text: string
  /** Stays the same while other text changes: the level, the words and which one of the same it is. */
  key: string
  /** Lower headings follow it, so it folds. */
  kids: boolean
}

/** The outline's rows, in document order. */
export function wordOutlineRows(s: WordSession): WordOutlineRow[] {
  const seen = new Map<string, number>()
  const heads = wordHeadings(s.editor.state.doc, s.styles)
  return heads.map((h, i) => {
    const base = `${h.level}:${h.text}`
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    return { pos: h.pos, level: h.level, text: h.text, key: `${base}#${n}`, kids: (heads[i + 1]?.level ?? 0) > h.level }
  })
}

/** The rows a fold leaves showing: everything under a folded heading, down to the next heading at its level or above, is hidden. */
export function shownRows(rows: WordOutlineRow[], folded: readonly string[]): WordOutlineRow[] {
  const out: WordOutlineRow[] = []
  let hideBelow = 0
  for (const r of rows) {
    if (hideBelow && r.level > hideBelow) continue
    hideBelow = 0
    out.push(r)
    if (r.kids && folded.includes(r.key)) hideBelow = r.level
  }
  return out
}

/** The headings folded in each open Word document, by document id. In memory only. */
const useWordFolds = create<{ byDoc: Record<string, string[]> }>(() => ({ byDoc: {} }))

function toggleFold(docId: string, key: string): void {
  useWordFolds.setState((st) => {
    const cur = st.byDoc[docId] ?? []
    return { byDoc: { ...st.byDoc, [docId]: cur.includes(key) ? cur.filter((x) => x !== key) : [...cur, key] } }
  })
}

const NONE: string[] = []
/** The list is read again this long after the last edit. */
const REFRESH_MS = 300
/** A heading this close below the top of the page still counts as the one you are at. */
const HERE_SLACK_PX = 40

/** The rows of the document, read again 300 ms after the last edit. */
function useRows(s: WordSession | undefined): WordOutlineRow[] {
  const [rows, setRows] = useState<WordOutlineRow[]>(() => (s ? wordOutlineRows(s) : []))
  useEffect(() => {
    if (!s) {
      setRows([])
      return
    }
    setRows(wordOutlineRows(s))
    let timer = 0
    const soon = (): void => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (!s.editor.isDestroyed) setRows(wordOutlineRows(s))
      }, REFRESH_MS)
    }
    s.editor.on('update', soon)
    return () => {
      s.editor.off('update', soon)
      window.clearTimeout(timer)
    }
  }, [s])
  return rows
}

/** The key of the last heading at or above the top of the page, kept current as the writer scrolls. */
function useHere(s: WordSession | undefined, rows: WordOutlineRow[]): string | null {
  const [here, setHere] = useState<string | null>(null)
  useEffect(() => {
    if (!s) {
      setHere(null)
      return
    }
    let frame = 0
    const read = (): void => {
      frame = 0
      if (s.editor.isDestroyed) return
      const edge = s.host.getBoundingClientRect().top + HERE_SLACK_PX
      let at: string | null = null
      for (const r of rows) {
        try {
          if (s.editor.view.coordsAtPos(r.pos + 1).top > edge) break
        } catch {
          break
        }
        at = r.key
      }
      setHere(at)
    }
    const soon = (): void => {
      if (!frame) frame = requestAnimationFrame(read)
    }
    read()
    s.host.addEventListener('scroll', soon, { passive: true })
    window.addEventListener('resize', soon)
    return () => {
      s.host.removeEventListener('scroll', soon)
      window.removeEventListener('resize', soon)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [s, rows])
  return here
}

/**
 * Puts the caret at the start of the heading and scrolls it to the top of the page view. The heading is looked up
 * again: the rows can be up to 300 ms behind an edit, and their positions with them.
 */
function jump(s: WordSession, row: WordOutlineRow): void {
  const r = wordOutlineRows(s).find((x) => x.key === row.key)
  if (!r) return
  s.editor.chain().focus().setTextSelection(r.pos + 1).run()
  const el = s.editor.view.nodeDOM(r.pos) as HTMLElement | null
  if (!el) return
  s.host.scrollTop = Math.max(0, el.getBoundingClientRect().top - s.host.getBoundingClientRect().top + s.host.scrollTop - 12)
}

export function WordOutline({ id }: { id: string }): JSX.Element {
  const s = wordSession(id)
  const rows = useRows(s)
  const folded = useWordFolds((st) => st.byDoc[id]) ?? NONE
  const visible = useMemo(() => shownRows(rows, folded), [rows, folded])
  const at = useHere(s, rows)
  // Inside a folded heading, the folded heading's own row is marked.
  const here = useMemo(() => {
    if (!at || visible.some((r) => r.key === at)) return at
    const i = rows.findIndex((r) => r.key === at)
    let level = rows[i]?.level ?? 0
    for (let k = i - 1; k >= 0; k--) {
      if (rows[k].level >= level) continue
      level = rows[k].level
      if (visible.some((r) => r.key === rows[k].key)) return rows[k].key
    }
    return null
  }, [at, rows, visible])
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

  return (
    <Pane id="outline" title="Outline" badge={rows.length ? String(rows.length) : undefined}>
      {!rows.length && <p className="placeholder-text">This document has no headings. Give a paragraph a Heading style to list it here.</p>}
      <ul className="outline" role="tree" aria-label="Outline" ref={list} data-word-outline>
        {visible.map((r, index) => {
          const isHere = here === r.key
          const isOpen = !folded.includes(r.key)
          return (
            <li
              key={r.key}
              role="treeitem"
              aria-level={r.level}
              aria-expanded={r.kids ? isOpen : undefined}
              aria-current={isHere ? 'location' : undefined}
              className={isHere ? 'ol-row here' : 'ol-row'}
              style={{ paddingLeft: 10 + (r.level - 1) * 14 }}
              data-word-heading={r.level}
              data-outline-here={isHere ? '' : undefined}
              // One row is in the Tab order (the marked one, else the first); arrows move between rows.
              tabIndex={(here ? isHere : index === 0) ? 0 : -1}
              onClick={() => s && jump(s, r)}
              onKeyDown={(e) => {
                const row = e.currentTarget
                const go = (el: Element | null | undefined): void => (el as HTMLElement | null)?.focus()
                if (e.key === 'ArrowDown') go(row.nextElementSibling)
                else if (e.key === 'ArrowUp') go(row.previousElementSibling)
                else if (e.key === 'Home') go(row.parentElement?.firstElementChild)
                else if (e.key === 'End') go(row.parentElement?.lastElementChild)
                else if (e.key === 'Enter' || e.key === ' ') {
                  if (s) jump(s, r)
                } else if ((e.key === 'ArrowLeft' && isOpen) || (e.key === 'ArrowRight' && !isOpen)) {
                  if (r.kids) toggleFold(id, r.key)
                } else return
                e.preventDefault()
              }}
            >
              <button
                type="button"
                className="fold"
                data-outline-fold={r.key}
                disabled={!r.kids}
                tabIndex={-1}
                aria-label={isOpen ? `Fold ${r.text}` : `Unfold ${r.text}`}
                title={isOpen ? 'Fold this heading' : 'Unfold this heading'}
                onClick={(e) => {
                  e.stopPropagation()
                  toggleFold(id, r.key)
                }}
              >
                {isOpen ? <ChevronDown /> : <ChevronRight />}
              </button>
              <span className="txt">{r.text}</span>
            </li>
          )
        })}
      </ul>
    </Pane>
  )
}
