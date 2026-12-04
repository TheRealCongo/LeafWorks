/**
 * The Write page's dialogs for the insert commands: Insert table (rows and columns), Insert reference (a picker),
 * Insert symbol (a short list to search), Link (the words and the web address) and Insert chapter or appendix (its
 * title and header words). They are built with Modal from ui/dialogs.tsx; the commands that open them are in
 * blockCommands.ts.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link2, Omega } from 'lucide-react'
import { referenceTargets } from '../../editor/refs'
import { editorDoc } from '../../editor/docState'
import type { Editor } from '@tiptap/core'
import { checkLinkAddress, checkPart, insertPart, linkAt, setLink, type PartKind } from '../../editor/format'
import { insertWordTable } from '../../word/commands'
import { useWords, wordSession } from '../../store/words'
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
      const w = wordSession(docId)
      if (w) insertWordTable(w.editor, r, c)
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

// ---------------------------------------------------------------- Link, and Insert chapter or appendix

/** A labelled text field of these dialogs; Enter in it submits. */
function TextField({ label, value, set, onEnter, first = false, hook, placeholder }: { label: string; value: string; set: (v: string) => void; onEnter: () => void; first?: boolean; hook: string; placeholder?: string }): JSX.Element {
  return (
    <label className="lw-form-field">
      <span className="cap">{label}</span>
      <input
        className="field"
        value={value}
        autoFocus={first}
        placeholder={placeholder}
        data-field={hook}
        spellCheck={hook !== 'href'}
        onChange={(e) => set(e.target.value)}
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            onEnter()
          }
        }}
      />
    </label>
  )
}

function LinkDialog({ docId }: { docId: string }): JSX.Element {
  // What the dialog is for is read once, as it opens; the editor keeps its selection meanwhile.
  const [was] = useState(() => {
    const state = editorOf(docId)?.state
    const href = state ? linkAt(state) : null
    return { href, needsText: !!state && state.selection.empty && href === null }
  })
  const [text, setText] = useState('')
  const [href, setHref] = useState(was.href ?? 'https://')
  const [error, setError] = useState('')
  const finish = (address: string): void => {
    close()
    later(() => {
      const editor = editorOf(docId)
      if (editor) setLink(editor, address, text.trim())
    })
  }
  const submit = (): void => {
    if (was.needsText && !text.trim()) return setError('Type the words the link shows.')
    const bad = checkLinkAddress(href.trim())
    if (bad) return setError(bad)
    finish(href.trim())
  }
  const edit = (set: (v: string) => void) => (v: string) => {
    set(v)
    setError('')
  }
  return (
    <Modal
      title={was.href ? 'Change link' : 'Link'}
      onClose={close}
      className="lw-form-dialog"
      actions={
        <>
          {was.href && (
            <button type="button" className="btn" data-link-remove onClick={() => finish('')}>
              Remove link
            </button>
          )}
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-dialog-ok onClick={submit}>
            {was.href ? 'Change' : 'Link'}
          </button>
        </>
      }
    >
      {was.needsText && <TextField label="Words to show" hook="text" value={text} set={edit(setText)} onEnter={submit} first />}
      <TextField label="Web address" hook="href" value={href} set={edit(setHref)} onEnter={submit} first={!was.needsText} />
      <p className="fine">Only http and https addresses. In the PDF the words are a link to it.</p>
      {error && (
        <p className="fine err" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}

function PartDialog({ docId, kind }: { docId: string; kind: PartKind }): JSX.Element {
  const word = kind === 'chapter' ? 'chapter' : 'appendix'
  const [title, setTitle] = useState('')
  const [header, setHeader] = useState('')
  const [error, setError] = useState('')
  const submit = (): void => {
    const bad = checkPart(title, header)
    if (bad) return setError(bad)
    close()
    later(() => {
      const s = session(docId)
      if (s) insertPart(s.editor, kind, title, header)
    })
  }
  const edit = (set: (v: string) => void) => (v: string) => {
    set(v)
    setError('')
  }
  return (
    <Modal
      title={`Insert ${word}`}
      onClose={close}
      className="lw-form-dialog"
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
      <TextField label="Title" hook="title" value={title} set={edit(setTitle)} onEnter={submit} first placeholder={kind === 'chapter' ? 'Battle drills' : 'Hand signals'} />
      <TextField label="Header words, 1 to 3" hook="header" value={header} set={edit(setHeader)} onEnter={submit} placeholder="Battle Drills" />
      <p className="fine">
        The {word} starts after the block with the cursor; what follows belongs to it until the next chapter or appendix.
        LeafWorks numbers it and its paragraphs. The header words are printed big above its title band.
      </p>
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
          const editor = editorOf(docId)
          if (!editor) return
          editor.view.focus()
          editor.view.dispatch(editor.state.tr.insertText(sym.char).scrollIntoView())
        })
      }}
    />
  )
}

/** Draws the dialog an insert command opened. */
export function BlockDialogs(): JSX.Element | null {
  const dialog = useBlockUi((s) => s.dialog)
  const focused = useDocs((s) => s.focused)
  const word = useWords((s) => s.focused)
  // Table, link and symbol work in a Word document too; the rest are TG's.
  const target = focused ?? word
  if (!dialog || !target) return null
  if (dialog === 'table') return <TableDialog key="table" docId={target} />
  if (dialog === 'link') return <LinkDialog key="link" docId={target} />
  if (dialog === 'symbol') return <SymbolDialog key="symbol" docId={target} />
  if (!focused) return null
  if (dialog === 'reference') return <ReferenceDialog key="reference" docId={focused} />
  if (dialog === 'chapter' || dialog === 'appendix') return <PartDialog key={dialog} docId={focused} kind={dialog} />
  return null
}

/** The editor of the document with this id: a TG document's or a Word document's. */
function editorOf(docId: string): Editor | undefined {
  return session(docId)?.editor ?? wordSession(docId)?.editor
}
