/**
 * The cover on the Write page. At the top of the Draft the cover is drawn as the document's style prints it (the Guide's,
 * the Training Guide's, the memorandum's first page, or Document details for a style without a cover) and each printed
 * line is typed in place; the Inspector holds the fields that print elsewhere or not at all. The contents list and the
 * page header are drawn from the document and can't be typed in.
 *
 * Every change is a front-matter step (store/documents.ts setCoverFields): it undoes, marks the document unsaved and
 * runs the checks again. Typing in one field undoes as one step. A field is plain text, one line. A question a guided
 * form left ("[What is the title?]") shows as the field's hint when it is all the field holds, and as a blank to click
 * and type over inside a line. The field elements are filled here, never by React, so typing never redraws them.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type FocusEvent, type FormEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { Image as ImageIcon, ImagePlus } from 'lucide-react'
import type { Node as PmNode } from '@tiptap/pm/model'
import { docUrl } from '@shared/docUrl'
import { META_ID, type Issue } from '@shared/preflight/rules'
import { PAPER_STYLE, allStyles, styleForDoc, type StyleManifest } from '@shared/styles/manifest'
import { PUBLICATION_DISCLAIMER } from '@shared/tg/html'
import type { MetaEntry } from '@shared/tg/model'
import { coverLayout, coverName, fieldDef, INTERNAL_KEYS, isKnownField, keptFields, memoFooterDefault, shownFields, splitQuestions, wholeQuestion, type CoverKind } from '@shared/tg/cover'
import { editorDoc } from '../../editor/docState'
import { NODE } from '../../editor/schema'
import { useStyles } from '../../features/styles'
import { COVER, coverFocusMoved, currentDoc, focusDocument, info, revealBlock, selectCover, session, setCoverFields, useDocs } from '../../store/documents'
import { notify } from '../../store/notices'
import { setPage } from '../../store/pages'

// ---------------------------------------------------------------- what the cover is drawn from

interface Row {
  id: string
  kind: 'front' | 'chapter' | 'appendix' | 'band'
  num: string
  text: string
}

interface CoverData {
  meta: MetaEntry[]
  style: StyleManifest
  rows: Row[]
}

/** The parts and headings the contents list is made from, straight from the editor's nodes. */
function rowsOf(doc: PmNode): Row[] {
  const out: Row[] = []
  doc.forEach((n) => {
    const id = String(n.attrs.id ?? '')
    if (n.type.name === NODE.front) out.push({ id, kind: 'front', num: '', text: String(n.attrs.which) })
    else if (n.type.name === NODE.part) out.push({ id, kind: n.attrs.kind === 'appendix' ? 'appendix' : 'chapter', num: String(n.attrs.num ?? ''), text: n.textContent })
    else if (n.type.name === NODE.band && !n.attrs.section) out.push({ id, kind: 'band', num: '', text: n.textContent })
  })
  return out
}

function readCover(docId: string): CoverData | null {
  const s = session(docId)
  if (!s) return null
  const doc = editorDoc(s.editor.state)
  return { meta: doc.meta, style: styleForDoc(doc), rows: rowsOf(s.editor.state.doc) }
}

const sameCover = (a: CoverData | null, b: CoverData | null): boolean =>
  !!a && !!b && a.meta === b.meta && a.style === b.style && JSON.stringify(a.rows) === JSON.stringify(b.rows)

const ROW_NODES: ReadonlySet<string> = new Set([NODE.front, NODE.part, NODE.band])

/**
 * Whether a change can touch the cover: its fields, or a part or heading its contents list is made from. Unchanged
 * nodes keep their identity, so typing in a paragraph of a long document costs one pointer test per block here.
 */
function touchesCover(before: PmNode, after: PmNode): boolean {
  if (before.attrs.meta !== after.attrs.meta || before.childCount !== after.childCount) return true
  for (let i = 0; i < after.childCount; i++) {
    const a = before.child(i)
    const b = after.child(i)
    if (a !== b && (ROW_NODES.has(a.type.name) || ROW_NODES.has(b.type.name))) return true
  }
  return false
}

/** The cover's data, read again once a frame after a change that can touch it (never while a key is handled). */
function useCoverData(docId: string): CoverData | null {
  const listing = useStyles((st) => st.listing)
  const [data, setData] = useState(() => readCover(docId))
  useEffect(() => {
    const s = session(docId)
    if (!s) return
    let frame = 0
    const update = (): void => {
      frame = 0
      const next = readCover(docId)
      setData((prev) => (sameCover(prev, next) ? prev : next))
    }
    const soon = ({ transaction }: { transaction: { docChanged: boolean; before: PmNode; doc: PmNode } }): void => {
      if (transaction.docChanged && !frame && touchesCover(transaction.before, transaction.doc)) frame = requestAnimationFrame(update)
    }
    update()
    s.editor.on('transaction', soon)
    return () => {
      s.editor.off('transaction', soon)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [docId, listing])
  return data
}

/** The last value of each key, as getMeta reads it. */
function valuesOf(meta: MetaEntry[]): Map<string, string> {
  const m = new Map<string, string>()
  for (const e of meta) m.set(e.key, e.value)
  return m
}

/** The cover's issues by field: the first one of each, from the document's last check. */
function useCoverIssues(docId: string): Map<string, Issue> {
  const issues = useDocs((st) => st.docs.find((d) => d.id === docId)?.issues)
  const m = new Map<string, Issue>()
  for (const i of issues?.issues ?? []) if (i.at.id === META_ID && i.at.label && i.severity !== 'info' && !m.has(i.at.label)) m.set(i.at.label, i)
  return m
}

/** An empty field the style needs (red), as opposed to one that still asks a question (amber). */
const isEmptyIssue = (i: Issue | undefined): boolean => i?.code === 'missing-meta'

// ---------------------------------------------------------------- a field: plain text, typed in place

/** Fills a field from its value: the text, with each question as a blank; a value that is only a question shows empty. */
function fillField(el: HTMLElement, value: string): void {
  el.textContent = ''
  if (wholeQuestion(value) !== null) return
  for (const p of splitQuestions(value)) {
    if ('ask' in p) {
      const chip = document.createElement('span')
      chip.className = 'lw-ask'
      chip.contentEditable = 'false'
      chip.dataset.ask = p.ask
      chip.title = 'A question from the guided form: click it and type your answer in its place.'
      chip.textContent = p.ask
      el.append(chip)
    } else el.append(document.createTextNode(p.text))
  }
}

function readNode(n: Node): string {
  if (n.nodeType === Node.TEXT_NODE) return n.nodeValue ?? ''
  if (!(n instanceof HTMLElement)) return ''
  if (n.classList.contains('lw-ask')) return `[${n.dataset.ask ?? ''}]`
  if (n.tagName === 'BR') return ''
  return [...n.childNodes].map(readNode).join('')
}

/** A field's value back from the page; a question nobody has typed over stays as it was in the file. */
function readField(el: HTMLElement): string {
  if (el.dataset.askWhole && !el.textContent) return `[${el.dataset.askWhole}]`
  return [...el.childNodes].map(readNode).join('').replace(/ /g, ' ').replace(/[\r\n]+/g, ' ')
}

/** Values compare without the spaces the file never keeps (around them, and twice). */
const norm = (s: string): string => s.replace(/\s+/g, ' ').trim()

function caretTo(el: HTMLElement, at: 'start' | 'end'): void {
  const sel = getSelection()
  if (!sel) return
  const r = document.createRange()
  r.selectNodeContents(el)
  r.collapse(at === 'start')
  sel.removeAllRanges()
  sel.addRange(r)
}

function selectNode(n: Node): void {
  const sel = getSelection()
  if (!sel) return
  const r = document.createRange()
  r.selectNode(n)
  sel.removeAllRanges()
  sel.addRange(r)
}

/** Where the caret is in a field, in characters from its start; -1 when it isn't in it. */
function caretOffset(el: HTMLElement): number {
  const sel = getSelection()
  if (!sel?.rangeCount) return -1
  const r = sel.getRangeAt(0)
  if (!el.contains(r.startContainer)) return -1
  const pre = document.createRange()
  pre.selectNodeContents(el)
  pre.setEnd(r.startContainer, r.startOffset)
  return pre.toString().length
}

/**
 * Keys in a field: Undo and Redo are the document's; Ctrl+A selects the field's own text (left to the browser, it would
 * reach the text around the cover too); the lines are plain text and one line each.
 */
function fieldKeys(e: KeyboardEvent<HTMLElement>, docId: string, field: HTMLElement): void {
  const mod = e.ctrlKey || e.metaKey
  const k = e.key.toLowerCase()
  if (mod && !e.altKey && !e.shiftKey && k === 'a') {
    e.preventDefault()
    const sel = getSelection()
    const r = document.createRange()
    r.selectNodeContents(field)
    sel?.removeAllRanges()
    sel?.addRange(r)
  } else if (mod && !e.altKey && k === 'z' && !e.shiftKey) {
    e.preventDefault()
    session(docId)?.editor.commands.undo()
  } else if (mod && !e.altKey && (k === 'y' || (k === 'z' && e.shiftKey))) {
    e.preventDefault()
    session(docId)?.editor.commands.redo()
  } else if ((mod && /^[biu]$/.test(k)) || e.key === 'Enter' || (e.altKey && k === 'x')) {
    // No formatting on the cover, no line breaks, and the text's own commands (Ctrl+Enter, Alt+X) stay with the text.
    e.preventDefault()
  }
}

/** Pasted text comes in plain, on one line. */
function pastePlain(e: ClipboardEvent<HTMLElement>): void {
  e.preventDefault()
  document.execCommand('insertText', false, (e.clipboardData.getData('text/plain') ?? '').replace(/\s*[\r\n]+\s*/g, ' '))
}

/** A click on a question selects it whole, so what is typed takes its place. */
function chipDown(e: MouseEvent<HTMLElement>): void {
  const chip = (e.target as HTMLElement).closest?.('.lw-ask')
  const host = chip?.closest<HTMLElement>('.lw-f')
  if (!chip || !host) return
  e.preventDefault()
  if (document.activeElement !== host) host.focus({ preventScroll: true })
  selectNode(chip)
}

/** The first typing in a field that held only a question takes the question out; a field left with nothing in it is empty. */
function tidy(el: HTMLElement): void {
  el.removeAttribute('data-ask-whole')
  if (!el.textContent && !el.querySelector('.lw-ask') && el.innerHTML !== '') el.innerHTML = ''
}

function onFieldFocus(e: FocusEvent<HTMLElement>, docId: string): void {
  coverFocusMoved()
  selectCover(docId)
  const f = (e.target as HTMLElement).closest<HTMLElement>('.lw-f')
  // An empty field: the caret at its start, before the hint.
  if (f && !f.textContent && !f.querySelector('.lw-ask')) requestAnimationFrame(() => document.activeElement === f && !f.textContent && caretTo(f, 'start'))
}

interface FieldProps {
  docId: string
  k: string
  value: string
  style: StyleManifest
  className: string
  as?: 'div' | 'span'
  issue?: Issue
  label?: string
  hint?: string
  /** Writes the value some other way (the signature's three parts make one value). */
  onValue?: (v: string) => void
}

/** One field, on the cover or in the Inspector. */
function Field({ docId, k, value, style, className, as = 'div', issue, label, hint, onValue }: FieldProps): JSX.Element {
  const ref = useRef<HTMLElement | null>(null)
  // The values typing here has written since the field was last filled: the document comes back a frame behind the
  // typing, and one of these is never a reason to fill the field again (that would move the caret mid-word).
  const sent = useRef<string[]>([])
  const d = fieldDef(k, style)
  const ask = wholeQuestion(value)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (norm(readField(el)) === norm(value)) {
      sent.current = []
      return
    }
    if (sent.current.includes(value)) return
    fillField(el, value)
    sent.current = []
    if (document.activeElement === el) caretTo(el, 'end')
  }, [value])
  const Tag = as
  return (
    <Tag
      ref={(el: HTMLElement | null) => {
        ref.current = el
      }}
      className={[className, 'lw-f', isEmptyIssue(issue) ? 'lw-bad' : ''].filter(Boolean).join(' ')}
      contentEditable
      suppressContentEditableWarning
      spellCheck
      role="textbox"
      aria-label={label ?? d.label}
      data-key={k}
      data-hint={ask ?? hint ?? d.hint ?? ''}
      data-ask-whole={ask ?? undefined}
      title={ask ? 'A question from the guided form: type your answer here.' : [label ?? d.label, d.what].filter(Boolean).join('. ')}
      onInput={(e: FormEvent<HTMLElement>) => {
        tidy(e.currentTarget)
        const v = readField(e.currentTarget)
        sent.current.push(v.trim())
        if (onValue) onValue(v)
        else setCoverFields(docId, { [k]: v }, k)
      }}
      onKeyDown={(e: KeyboardEvent<HTMLElement>) => fieldKeys(e, docId, e.currentTarget)}
      onPaste={pastePlain}
      onDrop={(e: { preventDefault: () => void }) => e.preventDefault()}
      onFocus={(e: FocusEvent<HTMLElement>) => onFieldFocus(e, docId)}
      onBlur={() => coverFocusMoved()}
      onMouseDown={chipDown}
    />
  )
}

// ---------------------------------------------------------------- the cover title: its lines (a "|" in the file)

const titleValue = (v: string): string =>
  v
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' | ')

const linesOf = (box: HTMLElement): HTMLElement[] => [...box.querySelectorAll<HTMLElement>('[data-line]')]

const titleOf = (box: HTMLElement): string =>
  linesOf(box)
    .map(readField)
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' | ')

function makeLine(text: string, hint: string, what: string): HTMLElement {
  const el = document.createElement('span')
  el.className = 'line lw-f'
  el.contentEditable = 'true'
  el.spellcheck = true
  el.setAttribute('role', 'textbox')
  el.dataset.key = 'cover_title'
  el.dataset.line = '0'
  const ask = wholeQuestion(text)
  el.dataset.hint = ask ?? hint
  if (ask) el.dataset.askWhole = ask
  el.title = ask ? 'A question from the guided form: type your answer here.' : `Cover title. ${what}`
  fillField(el, text)
  return el
}

/** Numbers the lines again after one is added or joined, and gives each its name and hint. */
function renumber(box: HTMLElement, firstHint: string): void {
  linesOf(box).forEach((x, k) => {
    x.dataset.line = String(k)
    x.setAttribute('aria-label', `Cover title, line ${k + 1}`)
    if (!x.dataset.askWhole) x.dataset.hint = k ? 'Next line' : firstHint
  })
}

function CoverTitle({ docId, value, style, issue }: { docId: string; value: string; style: StyleManifest; issue?: Issue }): JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  // The values typing in the lines has written since they were last drawn (see Field).
  const sent = useRef<string[]>([])
  const d = fieldDef('cover_title', style)
  const hint = d.hint ?? ''
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    if (linesOf(el).length && titleOf(el) === titleValue(value)) {
      sent.current = []
      return
    }
    if (linesOf(el).length && sent.current.includes(titleValue(value))) return
    sent.current = []
    const hadFocus = el.contains(document.activeElement)
    el.textContent = ''
    const lines = value.split('|').map((s) => s.trim()).filter(Boolean)
    for (const t of lines.length ? lines : ['']) el.append(makeLine(t, hint, d.what ?? ''))
    renumber(el, hint)
    if (hadFocus) {
      const last = el.lastElementChild as HTMLElement
      last.focus()
      caretTo(last, 'end')
    }
  }, [value, hint, d.what])
  useLayoutEffect(() => {
    for (const l of box.current ? linesOf(box.current) : []) l.classList.toggle('lw-bad', isEmptyIssue(issue))
  })
  const commit = (typing = true): void => {
    if (!box.current) return
    const v = titleOf(box.current)
    sent.current.push(v)
    setCoverFields(docId, { cover_title: v }, typing ? 'cover_title' : undefined)
  }
  /** Enter: the rest of the line goes to a new line after it. */
  const split = (line: HTMLElement): void => {
    let rest = ''
    if (!line.querySelector('.lw-ask') && !line.dataset.askWhole) {
      const k = Math.max(0, caretOffset(line))
      const text = line.textContent ?? ''
      line.textContent = text.slice(0, k)
      rest = text.slice(k)
    }
    const next = makeLine(rest, 'Next line', d.what ?? '')
    line.after(next)
    renumber(box.current!, hint)
    next.focus()
    caretTo(next, 'start')
    coverFocusMoved()
    commit(false)
  }
  /** Backspace at the start of a line joins it to the line above. */
  const join = (line: HTMLElement): boolean => {
    const prev = line.previousElementSibling as HTMLElement | null
    if (!prev || [line, prev].some((x) => x.querySelector('.lw-ask') || x.dataset.askWhole)) return false
    const at = (prev.textContent ?? '').length
    prev.textContent = (prev.textContent ?? '') + (line.textContent ?? '')
    line.remove()
    renumber(box.current!, hint)
    prev.focus()
    const sel = getSelection()
    const r = document.createRange()
    if (prev.firstChild) r.setStart(prev.firstChild, at)
    else r.setStart(prev, 0)
    r.collapse(true)
    sel?.removeAllRanges()
    sel?.addRange(r)
    coverFocusMoved()
    commit(false)
    return true
  }
  return (
    <div
      ref={box}
      className="cover-title"
      onInput={(e) => {
        const line = (e.target as HTMLElement).closest<HTMLElement>('[data-line]')
        if (line) tidy(line)
        commit()
      }}
      onKeyDown={(e) => {
        const line = (e.target as HTMLElement).closest<HTMLElement>('[data-line]')
        if (!line) return
        const plain = !e.ctrlKey && !e.metaKey && !e.altKey
        if (e.key === 'Enter' && plain && !e.shiftKey) {
          e.preventDefault()
          split(line)
        } else if (e.key === 'Backspace' && plain && Number(line.dataset.line) > 0 && caretOffset(line) === 0 && getSelection()?.isCollapsed) {
          if (join(line)) e.preventDefault()
        } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && plain) {
          const to = (e.key === 'ArrowDown' ? line.nextElementSibling : line.previousElementSibling) as HTMLElement | null
          if (to?.dataset.line !== undefined) {
            e.preventDefault()
            to.focus()
            caretTo(to, 'end')
          }
        } else fieldKeys(e, docId, line)
      }}
      onPaste={pastePlain}
      onDrop={(e) => e.preventDefault()}
      onFocus={(e) => onFieldFocus(e, docId)}
      onBlur={() => coverFocusMoved()}
      onMouseDown={chipDown}
    />
  )
}

// ---------------------------------------------------------------- what is drawn, not typed: the contents and the page header

/** A value as read-only text: questions show as blanks, but can't be clicked here. */
function Shown({ value }: { value: string }): JSX.Element {
  const whole = wholeQuestion(value)
  const parts = whole ? [{ ask: whole }] : splitQuestions(value)
  return <>{parts.map((p, k) => ('ask' in p ? <span key={k} className="lw-ask">{p.ask}</span> : <span key={k}>{p.text}</span>))}</>
}

function Contents({ kind, rows, values }: { kind: CoverKind; rows: Row[]; values: Map<string, string> }): JSX.Element | null {
  const list: { id: string; num: string; text: string }[] = []
  for (const r of rows) {
    if (kind === 'memo') {
      if (r.kind === 'band') list.push({ id: r.id, num: '', text: r.text })
      else if (r.kind !== 'front') list.push({ id: r.id, num: r.num, text: `${r.kind === 'chapter' ? 'Chapter' : 'Appendix'} ${r.num} - ${r.text}` })
    } else if (r.kind === 'front') list.push({ id: r.id, num: '', text: r.text })
    else if (r.kind !== 'band') {
      list.push(kind === 'guide' ? { id: r.id, num: /^\d+$/.test(r.num) ? r.num.padStart(2, '0') : r.num, text: r.text } : { id: r.id, num: r.num, text: `${r.kind === 'chapter' ? 'Chapter' : 'Appendix'} ${r.num}` })
    }
  }
  const memo = kind === 'memo'
  if (memo && (values.get('contents') ?? '').trim().toLowerCase() === 'no') return null
  const what = `${memo ? 'Made from your numbered headings and appendixes.' : 'Made from your chapter and appendix headings.'} Page numbers are added when the pages are laid out.`
  return (
    <>
      {memo && list.length > 0 && <div className="memo-contents-head">CONTENTS</div>}
      <nav className="contents" title={`Contents. ${what}`} data-contents>
        {list.length ? (
          list.map((r) => (
            <span key={r.id} className="toc" data-num={r.num} data-goto={r.id} onClick={() => revealBlock(r.id)}>
              {r.text}
            </span>
          ))
        ) : (
          <span className="lw-toc-empty">{memo ? 'Your numbered headings and appendixes will be listed here.' : 'Your chapters and appendixes will be listed here.'}</span>
        )}
      </nav>
    </>
  )
}

/** The publication header ([Unclassified], the distribution lines, the disclaimer), as it prints at the top of every page. */
function PubHead({ docId, values }: { docId: string; values: Map<string, string> }): JSX.Element {
  const line = (n: 1 | 2): JSX.Element | null => {
    const v = values.get(`distribution_${n}`) ?? ''
    if (!v.trim()) return n === 1 ? <div className="pub-dist lw-pub-empty" data-pub-key="distribution_1">Distribution line 1</div> : null
    return (
      <div className="pub-dist" data-pub-key={`distribution_${n}`}>
        <Shown value={v} />
      </div>
    )
  }
  return (
    <div className="lw-pubhead" data-pubhead title="Page header: printed at the top of every page, this one included. Change the distribution lines in the Inspector." onClick={() => goToField(docId, 'distribution_1')}>
      <div className="pub-class">[Unclassified]</div>
      {line(1)}
      {line(2)}
      <div className="pub-dist">{PUBLICATION_DISCLAIMER}</div>
    </div>
  )
}

/** The picture printed above the cover title: copied next to the document (into figures/ when it is from elsewhere). */
async function pickLogo(docId: string): Promise<void> {
  const path = info(docId)?.path
  if (!path) {
    notify('warn', 'Save the document first: the picture is copied next to it.')
    return
  }
  const picked = await window.press.files.pickOpen('image')
  if (!picked?.[0]) return
  try {
    setCoverFields(docId, { cover_logo: await window.press.files.importFigure(path, picked[0]) })
  } catch (e) {
    notify('error', e instanceof Error ? e.message : String(e))
  }
}

// ---------------------------------------------------------------- the cover on the page

/** The red dots in the margin beside the fields that have an issue; a click goes to the field. */
function useDots(root: HTMLElement | null, issues: Map<string, Issue>): { key: string; top: number; message: string }[] {
  const [dots, setDots] = useState<{ key: string; top: number; message: string }[]>([])
  const [, redraw] = useState(0)
  useEffect(() => {
    const again = (): void => redraw((n) => n + 1)
    window.addEventListener('resize', again)
    return () => window.removeEventListener('resize', again)
  }, [])
  useLayoutEffect(() => {
    if (!root) return
    const next: { key: string; top: number; message: string }[] = []
    for (const [key, issue] of issues) {
      const el: HTMLElement | null = root.querySelector<HTMLElement>(`[data-key="${key}"], [data-pub-key="${key}"]`)
      if (!el) continue
      let y = 0
      for (let n: HTMLElement | null = el; n && n !== root; n = n.offsetParent instanceof HTMLElement ? n.offsetParent : null) y += n.offsetTop
      next.push({ key, top: Math.round(y + Math.min(el.offsetHeight, 22) / 2 - 4), message: issue.message })
    }
    setDots((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
  })
  return dots
}

function CoverView({ docId }: { docId: string }): JSX.Element | null {
  const data = useCoverData(docId)
  const selected = useDocs((st) => st.focused === docId && st.selected === COVER)
  const issues = useCoverIssues(docId)
  const [root, setRoot] = useState<HTMLElement | null>(null)
  const dots = useDots(root, issues)
  if (!data) return null
  const { style, rows } = data
  const values = valuesOf(data.meta)
  const layout = coverLayout(style)
  const v = (k: string): string => values.get(k) ?? ''
  const field = (k: string, className: string, as: 'div' | 'span' = 'div'): JSX.Element => <Field key={k} docId={docId} k={k} value={v(k)} style={style} className={className} as={as} issue={issues.get(k)} />
  const marks = dots.map((d) => <button key={d.key} type="button" className="lw-gmark" style={{ top: d.top }} data-issue-key={d.key} title={d.message} aria-label={d.message} onClick={() => goToField(docId, d.key, d.message)} />)
  const sel = selected ? ' lw-sel' : ''
  // A click on the cover selects it. Outside its fields it keeps the caret where it is: the cover's drawn lines are not
  // text, and the editor around them would otherwise take the click as a caret move.
  const down = (e: MouseEvent<HTMLElement>): void => {
    if (!(e.target as HTMLElement).closest('.lw-f')) e.preventDefault()
    selectCover(docId)
  }

  if (layout.kind === 'strip') {
    const note = layout.page.includes('date') ? "Not printed on the pages: the title runs in the footer and is the PDF's title, and the date dates the PDF." : "Not printed on the pages: the title runs in the footer and is the PDF's title."
    return (
      <header ref={setRoot} className={`lw-details${sel}`} data-cover={style.id} data-cover-kind="strip" onMouseDown={down}>
        <span className="cap">Document details</span>
        {layout.page.map((k) => (
          <div key={k} className="row">
            <span className="lab">{fieldDef(k, style).short ?? fieldDef(k, style).label}</span>
            {field(k, '', 'span')}
          </div>
        ))}
        <span className="note">{note}</span>
        {marks}
      </header>
    )
  }

  const brk = <div className="lw-cover-break" title="The cover is a page of its own" onMouseDown={(e) => e.preventDefault()} />
  if (layout.kind === 'guide') {
    const logo = v('cover_logo').trim()
    const path = info(docId)?.path ?? null
    return (
      <>
        <header ref={setRoot} className={`lw-cover${sel}`} data-cover="guide" data-cover-kind="guide" data-tag="Cover" onMouseDown={down}>
          {logo ? (
            <img className="lw-logo" src={path ? docUrl(path, logo) : ''} alt="" title="Cover logo: click it to choose another picture; Remove is in the Inspector." data-logo-add onClick={() => void pickLogo(docId)} />
          ) : (
            <button type="button" className="lw-logo-add" data-logo-add onClick={() => void pickLogo(docId)}>
              <ImagePlus />
              Add a cover logo
            </button>
          )}
          <CoverTitle docId={docId} value={v('cover_title')} style={style} issue={issues.get('cover_title')} />
          {field('cover_subtitle', 'cover-subtitle')}
          <div className="cover-band">Content</div>
          <Contents kind="guide" rows={rows} values={values} />
          <div className="cover-band">Status</div>
          {field('authority', 'authority')}
          {marks}
        </header>
        {brk}
      </>
    )
  }

  if (layout.kind === 'tg') {
    return (
      <>
        <header ref={setRoot} className={`lw-cover${sel}`} data-cover="training-guide" data-cover-kind="tg" data-tag="Cover" onMouseDown={down}>
          <PubHead docId={docId} values={values} />
          <div className="lw-page">
            {field('unit', 'cover-unit')}
            <CoverTitle docId={docId} value={v('cover_title')} style={style} issue={issues.get('cover_title')} />
            {field('cover_subtitle', 'cover-subtitle')}
            <div className="cover-head">Content</div>
            <Contents kind="tg" rows={rows} values={values} />
            <div className="cover-head">Authority and status</div>
            {field('authority', 'authority')}
          </div>
          {marks}
        </header>
        {brk}
      </>
    )
  }

  return (
    <header ref={setRoot} className={`lw-cover${sel}`} data-cover="memo" data-cover-kind="memo" data-tag="First page" onMouseDown={down}>
      <PubHead docId={docId} values={values} />
      <div className="lw-page">
        <div className="memo-office">
          {field('office_symbol', 'office-symbol', 'span')}
          {field('date', 'memo-date', 'span')}
        </div>
        <div className="memo-for">MEMORANDUM FOR RECORD</div>
        <div className="memo-subject">
          SUBJECT: {field('subject', 'lw-inline', 'span')}
        </div>
        <Contents kind="memo" rows={rows} values={values} />
      </div>
      {marks}
    </header>
  )
}

/** Draws the focused document's cover into its place at the top of the Draft (editor/cover.ts). */
export function CoverPortal({ id }: { id: string }): JSX.Element | null {
  const s = session(id)
  return s ? createPortal(<CoverView docId={id} />, s.cover) : null
}

// ---------------------------------------------------------------- the Inspector: the details that don't print on the cover

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`
const and = (list: string[]): string => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`)

function Signature({ docId, value, style, issue }: { docId: string; value: string; style: StyleManifest; issue?: Issue }): JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const parts = value.split('|').map((s) => s.trim())
  while (parts.length < 3) parts.push('')
  const write = (): void => {
    const got = box.current ? [...box.current.querySelectorAll<HTMLElement>('[data-key="signature"]')].map((el) => readField(el).trim()) : []
    while (got.length && !got[got.length - 1]) got.pop()
    setCoverFields(docId, { signature: got.join(' | ') }, 'signature')
  }
  const subs: [string, string][] = [['Name', 'JOHN A. SMITH'], ['Rank and unit', 'SSG, 1st Example Company'], ['Title', 'Training NCO']]
  return (
    <div className={issue ? 'insp-field lw-bad' : 'insp-field'} data-field-key="signature">
      <span className="cap">Signature</span>
      <div className="lw-sig" ref={box}>
        {subs.map(([sub, example], i) => (
          <div key={sub} className="lw-sig-part">
            <span className="sub">{sub}</span>
            <Field docId={docId} k="signature" value={parts[i] ?? ''} style={style} className="field lw-ce" label={`Signature: ${sub.toLowerCase()}`} hint={example} onValue={write} />
          </div>
        ))}
      </div>
      <span className="hint">{fieldDef('signature', style).help}</span>
      {issue && <span className="lw-msg">{issue.message}</span>}
    </div>
  )
}

function PanelField({ docId, k, values, style, issue }: { docId: string; k: string; values: Map<string, string>; style: StyleManifest; issue?: Issue }): JSX.Element {
  const d = fieldDef(k, style)
  const v = values.get(k) ?? ''
  const path = useDocs((st) => st.docs.find((x) => x.id === docId)?.path ?? null)
  if (k === 'release') {
    const rel = v === 'unit' ? 'unit' : 'public'
    return (
      <div className="insp-field" data-field-key="release">
        <span className="cap">Release</span>
        <span className="chip-group" role="group" aria-label="Release">
          {(['public', 'unit'] as const).map((r) => (
            <button
              key={r}
              type="button"
              className={rel === r ? 'chip lit' : 'chip'}
              aria-pressed={rel === r}
              data-release={r}
              onClick={() => (r === 'unit' ? v !== 'unit' && setCoverFields(docId, { release: 'unit' }) : values.has('release') && v !== 'public' && setCoverFields(docId, { release: 'public' }))}
            >
              {r === 'unit' ? 'Unit' : 'Public'}
            </button>
          ))}
        </span>
        <span className="hint">Public is checked for wording that makes a document look official; Unit is for documents that stay in the unit.</span>
        {issue && <span className="lw-msg">{issue.message}</span>}
      </div>
    )
  }
  if (k === 'cover_logo') {
    const logo = v.trim()
    const src = path && logo ? docUrl(path, logo) : ''
    return (
      <div className="insp-field" data-field-key="cover_logo">
        <span className="cap">Cover logo</span>
        <div className="lw-logo-box">
          <span className={src ? 'lw-logo-thumb' : 'lw-logo-thumb none'}>{src ? <img src={src} alt="" /> : <ImageIcon />}</span>
          <span className="lw-logo-name">{logo || 'No logo'}</span>
        </div>
        <span className="row-ctl">
          <button type="button" className="btn sm" data-logo-pick disabled={!path} title={path ? 'Pick a picture; one from outside the document folder is copied into figures/' : 'Save the document first: the picture is copied next to it.'} onClick={() => void pickLogo(docId)}>
            <ImagePlus />
            Choose picture
          </button>
          {logo && (
            <button type="button" className="btn sm" data-logo-remove onClick={() => setCoverFields(docId, { cover_logo: null })}>
              Remove
            </button>
          )}
        </span>
        <span className="hint">{path ? 'Printed above the cover title.' : 'Save the document first: the picture is copied next to it.'}</span>
      </div>
    )
  }
  if (k === 'contents') {
    const on = v.trim().toLowerCase() !== 'no'
    return (
      <div className="insp-field" data-field-key="contents">
        <span className="cap">Contents</span>
        <label className="lw-check">
          <input type="checkbox" data-contents-on checked={on} onChange={(e) => setCoverFields(docId, { contents: e.target.checked ? null : 'no' })} />
          List the headings under SUBJECT
        </label>
        <span className="hint">Prints CONTENTS with each numbered heading and appendix.</span>
      </div>
    )
  }
  if (k === 'signature') return <Signature docId={docId} value={v} style={style} issue={issue} />
  return (
    <div className={isEmptyIssue(issue) ? 'insp-field lw-bad' : 'insp-field'} data-field-key={k}>
      <span className="cap">{d.label}</span>
      <Field docId={docId} k={k} value={v} style={style} className="field lw-ce" issue={issue} hint={k === 'footer' ? memoFooterDefault(values.get('unit')) : undefined} />
      {d.help && <span className="hint">{d.help}</span>}
      {issue && <span className="lw-msg">{issue.message}</span>}
    </div>
  )
}

/** The Inspector when the cover is selected: what doesn't print on it, and the fields the style doesn't use. */
export function CoverPanel({ docId }: { docId: string }): JSX.Element | null {
  const data = useCoverData(docId)
  const issues = useCoverIssues(docId)
  if (!data) return null
  const { style } = data
  const values = valuesOf(data.meta)
  const layout = coverLayout(style)
  const doc = currentDoc(docId)
  const kept = doc ? keptFields(doc, style) : []
  const intro =
    layout.kind === 'strip'
      ? `${layout.page.includes('date') ? 'Title and date are' : 'The title is'} in Document details at the top of the page; these are the details that don't print.`
      : layout.kind === 'memo'
        ? "The first page's lines are typed on the page; these print elsewhere or not at all."
        : "The cover's lines are typed on the page; these are the details that don't print on it."
  const dropUnused = (): void => {
    const shown = new Set(shownFields(style))
    const fields: Record<string, null> = {}
    for (const e of data.meta) if (!INTERNAL_KEYS.has(e.key) && !shown.has(e.key) && isKnownField(e.key)) fields[e.key] = null
    setCoverFields(docId, fields)
    notify('ok', `Removed the ${plural(kept.length, 'field')} ${style.name} doesn't use; Ctrl+Z puts ${kept.length === 1 ? 'it' : 'them'} back.`)
  }
  return (
    <div className="inspector" data-inspector="cover">
      <p className="lw-intro">{intro}</p>
      {layout.panel.map((k) => (
        <PanelField key={k} docId={docId} k={k} values={values} style={style} issue={issues.get(k)} />
      ))}
      {kept.length > 0 && (
        <div className="lw-kept" data-kept>
          <span className="cap">Not used by {style.name}</span>
          <span className="hint">
            {and(kept.map((k) => fieldDef(k, style).label))} {kept.length === 1 ? 'stays' : 'stay'} in the file and {kept.length === 1 ? 'prints' : 'print'} again if the document goes back to a style that uses {kept.length === 1 ? 'it' : 'them'}.
          </span>
          <button type="button" className="btn sm" data-drop-unused onClick={dropUnused}>
            Remove {kept.length === 1 ? 'it' : 'them'}
          </button>
        </div>
      )}
    </div>
  )
}

/** What the Inspector and the formatting bar call the focused document's cover: Cover, First page or Document details. */
export function useCoverName(): string {
  const styleId = useDocs((st) => st.docs.find((d) => d.id === st.focused)?.styleId)
  return coverName(coverLayout(allStyles().find((s) => s.id === styleId) ?? PAPER_STYLE).kind)
}

// ---------------------------------------------------------------- going to a field (F8, a click on an issue or a dot)

function flash(el: Element | null): void {
  if (!el) return
  el.classList.remove('lw-flash')
  void (el as HTMLElement).offsetWidth
  el.classList.add('lw-flash')
  setTimeout(() => el.classList.remove('lw-flash'), 1400)
}

/**
 * Selects the cover of the document and puts the caret in a field: on the page when the cover prints it there, else in
 * the Inspector. A field that still asks a question gets the question selected, ready to be typed over.
 */
export function goToField(docId: string, key: string, message?: string): void {
  setPage('write')
  if (useDocs.getState().focused !== docId) focusDocument(docId)
  selectCover(docId)
  const doc = currentDoc(docId)
  const onPage = doc ? coverLayout(styleForDoc(doc)).page.includes(key) : false
  // Two frames: the Inspector draws the cover's fields once the cover is selected.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const s = session(docId)
      const page = s ? [...s.cover.querySelectorAll<HTMLElement>(`.lw-f[data-key="${key}"]`)] : []
      const panel = [...document.querySelectorAll<HTMLElement>(`[data-pane="inspector"] [data-inspector="cover"] .lw-f[data-key="${key}"]`)]
      const els = onPage && page.length ? page : panel.length ? panel : page
      if (!els.length) return
      const asked = message ? els.flatMap((el) => [...el.querySelectorAll<HTMLElement>('.lw-ask')]).find((c) => message.includes(`"${c.dataset.ask}"`)) : undefined
      const el = asked?.closest<HTMLElement>('.lw-f') ?? els.find((x) => message && x.dataset.askWhole && message.includes(`"${x.dataset.askWhole}"`)) ?? els[0]
      el.scrollIntoView({ block: 'center' })
      el.focus({ preventScroll: true })
      if (asked) selectNode(asked)
      else caretTo(el, el.textContent ? 'end' : 'start')
      flash(el)
    })
  )
}
