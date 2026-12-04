/**
 * The find bar (Ctrl+F) and Find and replace (Ctrl+H): match case, whole word, regular expression (with $1 to $9 in the
 * replacement), a counter, "In" to limit the search to the selection or one kind of block, and Replace all as one undo step.
 */
import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Replace, Search, X } from 'lucide-react'
import { create } from 'zustand'
import { findState, replaceAll, replaceCurrent, setFind, stepFind, type FindOptions, type FindScope } from '../../editor/find'
import { notify } from '../../store/notices'
import { session } from '../../store/documents'
import { wordSession } from '../../store/words'

/** Whether the find bar is open, and with replace. Ctrl+F and Ctrl+H open it. */
export const useFindBar = create<{ open: boolean; replace: boolean; focusTick: number }>(() => ({ open: false, replace: false, focusTick: 0 }))

export function openFind(replace: boolean): void {
  useFindBar.setState((s) => ({ open: true, replace: replace || (s.open && s.replace), focusTick: s.focusTick + 1 }))
}

const SCOPES: { id: FindScope; label: string }[] = [
  { id: 'doc', label: 'Whole document' },
  { id: 'selection', label: 'Selection' },
  { id: 'para', label: 'Paragraphs' },
  { id: 'bullet', label: 'Bullets' },
  { id: 'note', label: 'Notes' },
  { id: 'subhead', label: 'Subheads' },
  { id: 'band', label: 'Bands' },
  { id: 'table', label: 'Tables' },
  { id: 'figure', label: 'Figure captions' }
]

type Opts = Omit<FindOptions, 'range'>

export function FindBar({ id }: { id: string }): JSX.Element | null {
  const { open, replace, focusTick } = useFindBar()
  const [opts, setOpts] = useState<Opts>({ query: '', matchCase: false, wholeWord: false, regex: false, scope: 'doc' })
  const [rep, setRep] = useState('')
  const [count, setCount] = useState<{ n: number; cur: number; error: string | null }>({ n: 0, cur: -1, error: null })
  const input = useRef<HTMLInputElement>(null)
  // The range picked with the Selection scope, passed to the search once.
  const picked = useRef<FindOptions['range'] | undefined>(undefined)
  // A TG document, or a Word document (whose blocks aren't TG's, so it searches the whole document or the selection).
  const s = session(id) ?? wordSession(id)
  const scopes = wordSession(id) ? SCOPES.filter((o) => o.id === 'doc' || o.id === 'selection') : SCOPES

  useEffect(() => {
    if (open) {
      input.current?.focus()
      input.current?.select()
    }
  }, [open, focusTick])

  useEffect(() => {
    if (!s) return
    const read = (): void => {
      const st = findState(s.editor.state)
      setCount({ n: st?.matches.length ?? 0, cur: st?.current ?? -1, error: st?.error ?? null })
    }
    s.editor.on('transaction', read)
    return () => {
      s.editor.off('transaction', read)
    }
  }, [s])

  useEffect(() => {
    if (!s) return
    const range = picked.current
    picked.current = undefined
    setFind(s.editor, open ? { ...opts, ...(range !== undefined ? { range } : {}) } : { ...opts, query: '' })
  }, [s, opts, open])

  if (!open || !s) return null
  const toggle = (k: 'matchCase' | 'wholeWord' | 'regex', label: string): JSX.Element => (
    <button type="button" className={opts[k] ? 'chip lit' : 'chip'} aria-pressed={opts[k]} data-find-opt={k} onClick={() => setOpts({ ...opts, [k]: !opts[k] })}>
      {label}
    </button>
  )
  const close = (): void => {
    useFindBar.setState({ open: false })
    s.editor.view.focus()
  }
  const scopeTo = (scope: FindScope): void => {
    if (scope === 'selection') {
      const { from, to, empty } = s.editor.state.selection
      if (empty) {
        notify('warn', 'Select some text in the document first, then choose Selection.')
        return
      }
      picked.current = { from, to }
    }
    setOpts({ ...opts, scope })
  }
  return (
    <div
      className="find-bar"
      role="search"
      data-find
      // Ctrl+Enter here must not reach the shortcut that adds a paragraph to the document.
      onKeyDown={(e) => {
        if (e.ctrlKey && e.key === 'Enter') e.preventDefault()
      }}
    >
      <Search />
      <input
        ref={input}
        className="field"
        placeholder="Find"
        value={opts.query}
        data-find-query
        onChange={(e) => setOpts({ ...opts, query: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            stepFind(s.editor, e.shiftKey ? -1 : 1)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            close()
          }
        }}
      />
      {toggle('matchCase', 'Match case')}
      {toggle('wholeWord', 'Whole word')}
      {toggle('regex', 'Regex')}
      <label className="find-scope">
        <span className="cap">In</span>
        <select className="field" value={opts.scope} data-find-scope aria-label="Look in" onChange={(e) => scopeTo(e.target.value as FindScope)}>
          {scopes.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <span className="num count" data-find-count>
        {count.error ? '' : count.n ? `${count.cur + 1} of ${count.n}` : opts.query ? '0' : ''}
      </span>
      <button type="button" className="iconbtn" aria-label="Previous match" title="Previous (Shift+Enter)" onClick={() => stepFind(s.editor, -1)}>
        <ArrowUp />
      </button>
      <button type="button" className="iconbtn" aria-label="Next match" title="Next (Enter)" onClick={() => stepFind(s.editor, 1)}>
        <ArrowDown />
      </button>
      {replace && (
        <>
          <Replace />
          <input
            className="field"
            placeholder={opts.regex ? 'Replace with ($1 to $9 stand for groups)' : 'Replace with'}
            value={rep}
            data-find-replace
            onChange={(e) => setRep(e.target.value)}
          />
          <button type="button" className="btn sm" onClick={() => replaceCurrent(s.editor, rep)} disabled={!count.n}>
            Replace
          </button>
          <button
            type="button"
            className="btn sm"
            data-find-replace-all
            disabled={!count.n}
            onClick={() => {
              const n = replaceAll(s.editor, rep)
              notify('ok', `Replaced ${n} match${n === 1 ? '' : 'es'}. Ctrl+Z undoes them all.`)
            }}
          >
            Replace all
          </button>
        </>
      )}
      <button type="button" className="iconbtn" aria-label="Close find" title="Close (Escape)" onClick={close}>
        <X />
      </button>
      {count.error && <span className="find-error">{count.error}</span>}
    </div>
  )
}
