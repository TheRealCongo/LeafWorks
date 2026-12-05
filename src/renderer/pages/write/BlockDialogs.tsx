/**
 * The Write page's dialogs for the insert commands: Insert table (rows and columns), Insert reference (a picker),
 * Insert symbol (a short list to search), Link (the words and the web address), Insert chapter or appendix (its
 * title and header words), a Word picture's size and Split cell in a Word table. They are built with Modal from ui/dialogs.tsx; the commands that
 * open them are in blockCommands.ts and wordCommands.ts.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link2, Omega } from 'lucide-react'
import { referenceTargets } from '../../editor/refs'
import { editorDoc } from '../../editor/docState'
import type { Editor } from '@tiptap/core'
import { checkLinkAddress, checkPart, insertPart, linkAt, setLink, type PartKind } from '../../editor/format'
import { insertWordTable, splitProblem, splitWordCell } from '../../word/commands'
import { naturalSize, resizePicture, selectedPicture } from '../../word/pictureSize'
import { trackedReplaceMany } from '../../word/track'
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

// ---------------------------------------------------------------- Picture size (Word)

type PictureUnit = 'in' | 'cm' | '%'
const PICTURE_UNITS: { id: PictureUnit; label: string }[] = [
  { id: 'in', label: 'Inches' },
  { id: 'cm', label: 'Centimetres' },
  { id: '%', label: 'Percent of original' }
]
/** Word's limits for a picture: 0.1 to 22 inches a side, in CSS pixels. */
const PICTURE_MIN = 9.6
const PICTURE_MAX = 2112

function PictureDialog({ docId }: { docId: string }): JSX.Element | null {
  // The picture is read once, as the dialog opens: its place, its size now and its own size.
  const [was] = useState(() => {
    const editor = editorOf(docId)
    const pic = editor ? selectedPicture(editor.state) : null
    if (!editor || !pic) return null
    const natural = naturalSize(editor, pic.pos)
    const w = Number(pic.node.attrs.width) || natural?.w || 96
    const h = Number(pic.node.attrs.height) || natural?.h || 96
    return { pos: pic.pos, size: { w, h }, natural }
  })
  const base = was?.natural ?? was?.size ?? { w: 96, h: 96 }
  const [unit, setUnit] = useState<PictureUnit>('in')
  const [size, setSize] = useState(was?.size ?? { w: 96, h: 96 })
  const [lock, setLock] = useState(true)
  const [error, setError] = useState('')
  const toUnit = (px: number, axis: 'w' | 'h', u = unit): number => (u === 'in' ? px / 96 : u === 'cm' ? (px / 96) * 2.54 : (px / base[axis]) * 100)
  const fromUnit = (v: number, axis: 'w' | 'h'): number => (unit === 'in' ? v * 96 : unit === 'cm' ? (v / 2.54) * 96 : (v / 100) * base[axis])
  const shown = (px: { w: number; h: number }, u = unit): { w: string; h: string } => ({ w: String(Math.round(toUnit(px.w, 'w', u) * 100) / 100), h: String(Math.round(toUnit(px.h, 'h', u) * 100) / 100) })
  const [texts, setTexts] = useState(() => shown(size))
  useEffect(() => {
    if (!was) close()
  }, [was])
  if (!was) return null

  const edit = (axis: 'w' | 'h', text: string): void => {
    setError('')
    const v = Number(text.replace(',', '.'))
    if (!(v > 0)) return setTexts({ ...texts, [axis]: text })
    const px = fromUnit(v, axis)
    const next = axis === 'w' ? { w: px, h: lock ? (px * size.h) / size.w : size.h } : { w: lock ? (px * size.w) / size.h : size.w, h: px }
    setSize(next)
    setTexts(axis === 'w' ? { w: text, h: shown(next).h } : { w: shown(next).w, h: text })
  }
  const submit = (): void => {
    const w = Number(texts.w.replace(',', '.'))
    const h = Number(texts.h.replace(',', '.'))
    if (!(w > 0) || !(h > 0)) return setError('Give the width and the height as numbers above 0.')
    if ([size.w, size.h].some((px) => px < PICTURE_MIN - 0.01 || px > PICTURE_MAX + 0.01)) return setError('Each side must be from 0.1 to 22 inches (0.25 to 55.88 cm), as in Word.')
    close()
    later(() => {
      const editor = editorOf(docId)
      if (!editor) return
      resizePicture(editor, was.pos, size.w, size.h)
      editor.view.focus()
    })
  }
  const field = (axis: 'w' | 'h', first = false): JSX.Element => (
    <label className="size-field">
      <span className="cap">{axis === 'w' ? 'Width' : 'Height'}</span>
      <input
        className="field num"
        inputMode="decimal"
        value={texts[axis]}
        autoFocus={first}
        data-picture-size={axis === 'w' ? 'width' : 'height'}
        onChange={(e) => edit(axis, e.target.value)}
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
      title="Picture size"
      onClose={close}
      className="table-dialog lw-picture-dialog"
      actions={
        <>
          <button
            type="button"
            className="btn"
            data-picture-original
            disabled={!was.natural}
            onClick={() => {
              setSize(base)
              setTexts(shown(base))
              setError('')
            }}
          >
            Original size
          </button>
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-dialog-ok onClick={submit}>
            Apply
          </button>
        </>
      }
    >
      <div className="size-fields">
        {field('w', true)}
        {field('h')}
        <label className="size-field">
          <span className="cap">Unit</span>
          <select
            className="field"
            value={unit}
            data-picture-unit
            onChange={(e) => {
              const u = e.target.value as PictureUnit
              setUnit(u)
              setTexts(shown(size, u))
            }}
          >
            {PICTURE_UNITS.map((u) => (
              <option key={u.id} value={u.id}>
                {u.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="lw-picture-lock">
        <input type="checkbox" data-picture-lock checked={lock} onChange={(e) => setLock(e.target.checked)} />
        Keep proportions
      </label>
      <p className="fine">The size is saved in the file, so Word opens the picture at it. Original size is the picture's own size.</p>
      {error && (
        <p className="fine err" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}

// ---------------------------------------------------------------- Split cell (Word)

/** Word's limits for Split Cells: 63 columns, and as many rows as Insert table gives. */
const SPLIT_MAX_COLUMNS = 63

function SplitCellDialog({ docId }: { docId: string }): JSX.Element {
  const [cols, setCols] = useState('2')
  const [rows, setRows] = useState('1')
  const [error, setError] = useState('')
  const submit = (): void => {
    const c = Number(cols)
    const r = Number(rows)
    if (!Number.isInteger(c) || c < 1 || c > SPLIT_MAX_COLUMNS) return setError(`Give a number of columns from 1 to ${SPLIT_MAX_COLUMNS}.`)
    if (!Number.isInteger(r) || r < 1 || r > MAX_ROWS) return setError(`Give a number of rows from 1 to ${MAX_ROWS}.`)
    if (c === 1 && r === 1) return setError('Give more than one column or more than one row, so there is something to split.')
    const editor = editorOf(docId)
    const problem = editor ? splitProblem(editor.state, r) : null
    if (problem) return setError(problem)
    close()
    later(() => {
      const ed = editorOf(docId)
      if (ed) splitWordCell(ed, c, r)
    })
  }
  const field = (label: string, value: string, set: (v: string) => void, hook: string, first = false): JSX.Element => (
    <label className="size-field">
      <span className="cap">{label}</span>
      <input
        className="field num"
        type="number"
        min={1}
        value={value}
        autoFocus={first}
        data-split={hook}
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
      title="Split cell"
      onClose={close}
      className="table-dialog lw-split-dialog"
      actions={
        <>
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-dialog-ok onClick={submit}>
            Split
          </button>
        </>
      }
    >
      <div className="size-fields">
        {field('Columns', cols, setCols, 'columns', true)}
        {field('Rows', rows, setRows, 'rows')}
      </div>
      <p className="fine">The cell's width is shared equally between the new columns. Its text stays in the first new cell.</p>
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
          // In a Word document with Track changes on, a selection is marked deleted and the symbol inserted.
          const { from, to } = editor.state.selection
          const tr = trackedReplaceMany(editor.state, [{ from, to, text: sym.char }]) ?? editor.state.tr.insertText(sym.char)
          editor.view.dispatch(tr.scrollIntoView())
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
  if (dialog === 'picture') return word ? <PictureDialog key="picture" docId={word} /> : null
  if (dialog === 'splitCell') return word ? <SplitCellDialog key="splitCell" docId={word} /> : null
  if (!focused) return null
  if (dialog === 'reference') return <ReferenceDialog key="reference" docId={focused} />
  if (dialog === 'chapter' || dialog === 'appendix') return <PartDialog key={dialog} docId={focused} kind={dialog} />
  return null
}

/** The editor of the document with this id: a TG document's or a Word document's. */
function editorOf(docId: string): Editor | undefined {
  return session(docId)?.editor ?? wordSession(docId)?.editor
}
