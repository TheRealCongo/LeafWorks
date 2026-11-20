/**
 * The Write page's dialogs for the insert commands: Insert table (rows and columns), Insert reference (a picker) and
 * Insert symbol (a short list to search). They are built with Modal from ui/dialogs.tsx; the commands that open them
 * are in blockCommands.ts.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link2, Omega } from 'lucide-react'
import { referenceTargets } from '../../editor/refs'
import { editorDoc } from '../../editor/docState'
import { codeOf, recentSymbols, rememberSymbol, searchSymbols } from '../../editor/symbols'
import { session, useDocs } from '../../store/documents'
import { Modal } from '../../ui/dialogs'
import { insertReferenceText, insertTableAt, useBlockUi } from './blockCommands'

const close = (): void => useBlockUi.setState({ dialog: null })

/** Runs after the dialog has closed and given the focus back, so the caret it puts in the text stays there. */
const later = (fn: () => void): void => void setTimeout(fn, 0)

// ---------------------------------------------------------------- Insert table

const MAX_ROWS = 100
const MAX_COLUMNS = 12

function TableDialog({ docId }: { docId: string }): JSX.Element {
  const [rows, setRows] = useState('3')
  const [cols, setCols] = useState('3')
  const [error, setError] = useState('')
  const submit = (): void => {
    const r = Number(rows)
    const c = Number(cols)
    if (!Number.isInteger(r) || r < 1 || r > MAX_ROWS) return setError(`Give a number of rows from 1 to ${MAX_ROWS}. The first row is the header.`)
    if (!Number.isInteger(c) || c < 1 || c > MAX_COLUMNS) return setError(`Give a number of columns from 1 to ${MAX_COLUMNS}.`)
    close()
    later(() => {
      const s = session(docId)
      if (s) insertTableAt(s, r, c)
    })
  }
  const field = (label: string, value: string, set: (v: string) => void, first = false): JSX.Element => (
    <label className="size-field">
      <span className="cap">{label}</span>
      <input
        className="field num"
        type="number"
        min={1}
        value={value}
        autoFocus={first}
        data-table-size={label.startsWith('Rows') ? 'rows' : 'columns'}
        onChange={(e) => {
          set(e.target.value)
          setError('')
        }}
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            submit()
          }
        }}
      />
    </label>
  )
  return (
    <Modal
      title="Insert table"
      onClose={close}
      className="table-dialog"
      actions={
        <>
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-dialog-ok onClick={submit}>
            Insert
          </button>
        </>
      }
    >
      <div className="size-fields">
        {field('Rows, header included', rows, setRows, true)}
        {field('Columns', cols, setCols)}
      </div>
      <p className="fine">The table gets a caption, and the cursor goes into it. Column widths start equal.</p>
      {error && (
        <p className="fine err" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}

// ---------------------------------------------------------------- the two pickers

/** The palette's list look, for a picker: a search box and rows to arrow through. */
function Picker<T>({
  title, placeholder, icon, rows, match, row, onPick, empty
}: {
  title: string
  placeholder: string
  icon: JSX.Element
  rows: T[]
  match: (item: T, words: string[]) => boolean
  row: (item: T) => JSX.Element
  onPick: (item: T) => void
  empty: string
}): JSX.Element {
  const [query, setQuery] = useState('')
  const [sel, setSel] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return rows.filter((r) => match(r, words))
  }, [rows, query, match])
  const at = Math.min(sel, Math.max(0, shown.length - 1))
  useEffect(() => {
    list.current?.querySelector('.sel')?.scrollIntoView({ block: 'nearest' })
  }, [at, shown])
  return (
    <Modal title={title} onClose={close} className="palette" scrimClassName="palette-scrim">
      <div className="search">
        {icon}
        <input
          className="field"
          placeholder={placeholder}
          aria-label={title}
          value={query}
          autoFocus
          onChange={(e) => {
            setQuery(e.target.value)
            setSel(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setSel(Math.min(at + 1, shown.length - 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setSel(Math.max(at - 1, 0))
            } else if (e.key === 'Enter') {
              e.preventDefault()
              if (shown[at]) onPick(shown[at])
            }
          }}
        />
      </div>
      <div className="list" role="listbox" aria-label={title} ref={list}>
        {shown.length === 0 && <div className="empty">{rows.length ? `Nothing matches “${query}”.` : empty}</div>}
        {shown.map((item, i) => (
          <button key={i} type="button" role="option" aria-selected={i === at} className={i === at ? 'item sel' : 'item'} onMouseEnter={() => setSel(i)} onClick={() => onPick(item)}>
            {row(item)}
          </button>
        ))}
      </div>
    </Modal>
  )
}

function ReferenceDialog({ docId }: { docId: string }): JSX.Element {
  const s = session(docId)
  const targets = useMemo(() => (s ? referenceTargets(editorDoc(s.editor.state)) : []), [s])
  return (
    <Picker
      title="Insert reference"
      placeholder="Type a number or a few words of the paragraph, table or figure"
      icon={<Link2 />}
      rows={targets}
      empty="Nothing in this document is numbered yet."
      match={(t, words) => {
        const hay = `${t.label} ${t.line} ${t.kind}`.toLowerCase()
        return words.every((w) => hay.includes(w))
      }}
      row={(t) => (
        <>
          <span className="num ref-label">{t.label}</span>
          <span className="grow">{t.line || 'No text yet'}</span>
        </>
      )}
      onPick={(t) => {
        close()
        later(() => {
          const live = session(docId)
          if (live) insertReferenceText(live, t.text)
        })
      }}
    />
  )
}

function SymbolDialog({ docId }: { docId: string }): JSX.Element {
  const recent = useMemo(() => recentSymbols(), [])
  const all = useMemo(() => searchSymbols('', recent), [recent])
  return (
    <Picker
      title="Insert symbol"
      placeholder="Type a name, the symbol or its code"
      icon={<Omega />}
      rows={all}
      empty="No symbols."
      match={(sym, words) => {
        const hay = `${sym.char} ${sym.name} ${codeOf(sym.char)}`.toLowerCase()
        return words.every((w) => hay.includes(w))
      }}
      row={(sym) => (
        <>
          <span className="sym">{sym.char}</span>
          <span className="grow">{sym.name.split(',')[0]}</span>
          {recent.includes(sym.char) && <span className="hint">recent</span>}
          <span className="kbd">{codeOf(sym.char)}</span>
        </>
      )}
      onPick={(sym) => {
        close()
        rememberSymbol(sym.char)
        later(() => {
          const live = session(docId)
          if (!live) return
          live.editor.view.focus()
          live.editor.view.dispatch(live.editor.state.tr.insertText(sym.char).scrollIntoView())
        })
      }}
    />
  )
}

/** Draws the dialog an insert command opened. */
export function BlockDialogs(): JSX.Element | null {
  const dialog = useBlockUi((s) => s.dialog)
  const focused = useDocs((s) => s.focused)
  if (!dialog || !focused) return null
  if (dialog === 'table') return <TableDialog key="table" docId={focused} />
  if (dialog === 'reference') return <ReferenceDialog key="reference" docId={focused} />
  return <SymbolDialog key="symbol" docId={focused} />
}
