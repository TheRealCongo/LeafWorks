/**
 * The command strip: one row of buttons in the Editor pane head that follows the block at the caret, as the Inspector
 * does. Paragraph: new paragraph after, Turn into, Insert reference. Table: rows and columns. Figure: replace image,
 * width. Part: header words. Bullet: level up and down. Each button is a registered command (see blockCommands.ts),
 * so it is also in the palette, and the right-click menu lists the same ones. Escape returns the focus to the text.
 */
import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Selection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import type { SpellingHit } from '@shared/api'
import { TEXT_BLOCK_TYPES } from '@shared/ops/docOps'
import { session, useDocs } from '../../store/documents'
import {
  BLOCK_COMMANDS, GLOBAL_COMMANDS, KIND_NAME, TURN_INTO, blockedReason, findBlockCommand, installBlockCommands, readCaret, runBlockCommand, useBlockUi,
  type BlockCommand, type Caret, type SpellHit
} from './blockCommands'
import { PopMenu, type MenuItem } from './PopMenu'

installBlockCommands()

const sameCaret = (a: Caret | null, b: Caret | null): boolean => JSON.stringify(a) === JSON.stringify(b)

/** The block under the focused document's caret, kept current as the writer types and moves. */
function useCaret(id: string | null): Caret | null {
  const [caret, setCaret] = useState<Caret | null>(null)
  useEffect(() => {
    const s = session(id)
    if (!s) {
      setCaret(null)
      return
    }
    const read = (): void => setCaret((prev) => {
      const next = readCaret(s.editor)
      return sameCaret(prev, next) ? prev : next
    })
    read()
    s.editor.on('transaction', read)
    return () => {
      s.editor.off('transaction', read)
    }
  }, [id])
  return caret
}

export const shortcutOf = (c: BlockCommand): string | undefined => c.keys ?? c.hint
const titleOf = (c: BlockCommand): string => (shortcutOf(c) ? `${c.label} (${shortcutOf(c)})` : c.label)

/** Gives the focus back to the focused document's text. */
export function focusText(): void {
  session(useDocs.getState().focused)?.editor.view.focus()
}

const TURN_ITEMS = (caret: Caret | null): MenuItem[] =>
  TEXT_BLOCK_TYPES.map((to, k) => {
    const c = TURN_INTO[k]
    const label = KIND_NAME[to]
    return { id: c.id, label, title: c.label, checked: caret?.type === to, blocked: caret?.type === to ? 'It is one already.' : null, run: () => void runBlockCommand(c) }
  })

export function CommandStrip(): JSX.Element | null {
  const focused = useDocs((s) => s.focused)
  // The strip redraws when the document is saved (Replace image needs a path).
  useDocs((s) => s.docs.find((d) => d.id === s.focused)?.path)
  const caret = useCaret(focused)
  const turnOpen = useBlockUi((s) => s.turnInto)
  const trigger = useRef<HTMLButtonElement>(null)
  const s = session(focused)
  if (!s || !caret) return null
  const list = BLOCK_COMMANDS.filter((c) => c.appliesTo(caret))
  if (!list.length) return null
  const rect = trigger.current?.getBoundingClientRect()

  return (
    <div
      className="cmd-strip"
      role="toolbar"
      aria-label={`Commands for the ${KIND_NAME[caret.type].toLowerCase()} at the cursor`}
      data-strip={caret.type}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          focusText()
        }
      }}
    >
      <span className="cap">{KIND_NAME[caret.type]}</span>
      {list.map((c) => {
        const why = blockedReason(c, caret, s)
        const common = {
          type: 'button' as const,
          'data-command': c.id,
          'aria-label': c.label,
          title: why ? `${titleOf(c)}. ${why}` : titleOf(c),
          'aria-disabled': why ? true : undefined,
          className: [c.short ? 'btn sm' : 'iconbtn', why ? 'blocked' : ''].filter(Boolean).join(' '),
          // Clicking a button must not take the focus (and the caret) out of the text.
          onMouseDown: (e: React.MouseEvent) => e.preventDefault()
        }
        if (c.id === 'write.turnInto') {
          return (
            <span key={c.id} className="turn">
              <button
                {...common}
                ref={trigger}
                aria-haspopup="menu"
                aria-expanded={turnOpen}
                onClick={() => useBlockUi.setState({ turnInto: !turnOpen, context: null })}
              >
                <c.icon />
                <span className="lbl">{c.short}</span>
                <ChevronDown />
              </button>
              {turnOpen && rect && (
                <PopMenu
                  at={{ x: rect.left, y: rect.bottom + 2 }}
                  label="Turn into"
                  items={TURN_ITEMS(caret)}
                  onClose={(refocus) => {
                    useBlockUi.setState({ turnInto: false })
                    if (refocus) focusText()
                  }}
                />
              )}
            </span>
          )
        }
        return (
          <button key={c.id} {...common} onClick={() => void runBlockCommand(c)}>
            <c.icon />
            {c.short && <span className="lbl">{c.short}</span>}
          </button>
        )
      })}
    </div>
  )
}

/** The editor's right-click menu: the commands for the block under the pointer, then the ones for the whole document. */
export function EditorContextMenu(): JSX.Element | null {
  const at = useBlockUi((s) => s.context)
  const focused = useDocs((s) => s.focused)
  const s = session(focused)
  if (!at || !s) return null
  const caret = readCaret(s.editor)
  const item = (c: BlockCommand, rule = false): MenuItem => ({
    id: c.id,
    label: c.label,
    hint: shortcutOf(c),
    icon: c.icon,
    blocked: blockedReason(c, caret, s),
    rule,
    run: () => void runBlockCommand(c)
  })
  const own = BLOCK_COMMANDS.filter((c) => c.appliesTo(caret) && c.id !== 'write.turnInto').map((c) => item(c))
  const turn = caret && findBlockCommand('write.turnInto')!.appliesTo(caret) ? TURN_INTO.filter((c) => c.appliesTo(caret)).map((c, k) => ({ ...item(c, k === 0 && own.length > 0), icon: undefined })) : []
  const rest = GLOBAL_COMMANDS.filter((c) => c.id !== 'write.hexToCharacter').map((c, k) => item(c, k === 0))
  const spelling = at.spell ? spellingItems(s, at.spell) : []
  if (spelling.length && own.length) own[0] = { ...own[0], rule: true }
  return (
    <PopMenu
      at={at}
      label="Editor commands"
      items={[...spelling, ...own, ...turn, ...rest]}
      onClose={(refocus) => {
        useBlockUi.setState({ context: null })
        if (refocus) focusText()
      }}
    />
  )
}

const WORD_CHAR = /[\p{L}\p{M}'\u2019]/u

/**
 * The misspelt word under the pointer, if the checker's `answer` names one: its range in the editor, and the
 * suggestions. Raw blocks and anything marked spellcheck=false are left alone, as the system checker leaves them.
 */
function spellHitAt(view: EditorView, x: number, y: number, answer: SpellingHit): SpellHit | null {
  if (!answer.word) return null
  const range = document.caretRangeFromPoint?.(x, y)
  const node = range?.startContainer
  if (!node || node.nodeType !== Node.TEXT_NODE || !view.dom.contains(node)) return null
  if (node.parentElement?.closest('[spellcheck="false"]')) return null
  const text = node.textContent ?? ''
  let a = range.startOffset
  let b = range.startOffset
  while (a > 0 && WORD_CHAR.test(text[a - 1])) a--
  while (b < text.length && WORD_CHAR.test(text[b])) b++
  const word = text.slice(a, b).replace(/^['’]+|['’]+$/g, '')
  if (word.length < 2) return null
  const lead = text.slice(a, b).indexOf(word)
  // The checker named the word under the pointer; the same word must be what the page finds there.
  if (word !== answer.word.replace(/^['’]+|['’]+$/g, '')) return null
  const from = view.posAtDOM(node, a + lead)
  return { word, from, to: from + word.length, suggestions: answer.suggestions }
}

/** A right-click on the editor, waiting for the checker's answer from the main process before the menu opens. */
let waiting: { x: number; y: number; docId: string; timer: number } | null = null
let listening = false
/** The answer comes in a few milliseconds; if it never does, the menu opens without spelling items. */
const ANSWER_WAIT_MS = 250

function showEditorMenu(answer: SpellingHit | null): void {
  const w = waiting
  if (!w) return
  waiting = null
  window.clearTimeout(w.timer)
  const view = session(w.docId)?.editor.view
  let spell: SpellHit | null = null
  if (view && answer) {
    try {
      spell = spellHitAt(view, w.x, w.y, answer)
    } catch {
      spell = null
    }
  }
  useBlockUi.setState({ context: { x: w.x, y: w.y, ...(spell ? { spell } : {}) }, turnInto: false })
}

/** Opens the right-click menu where the pointer is, with the caret moved to the block under it unless it is inside the selection. */
export function openEditorMenu(e: React.MouseEvent, docId: string): void {
  const s = session(docId)
  if (!s) return
  if (!listening) {
    listening = true
    window.press.spelling.onHit((answer) => showEditorMenu(answer))
  }
  const view = s.editor.view
  const hit = view.posAtCoords({ left: e.clientX, top: e.clientY })
  const { from, to } = view.state.selection
  if (hit && (hit.pos < from || hit.pos > to)) view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(hit.pos))))
  // The event is left alone, so that the browser asks the system checker about the word under the pointer.
  if (waiting) window.clearTimeout(waiting.timer)
  waiting = { x: e.clientX, y: e.clientY, docId, timer: window.setTimeout(() => showEditorMenu(null), ANSWER_WAIT_MS) }
}

/** The spelling part of the right-click menu: the suggestions, then Add to dictionary. */
function spellingItems(s: NonNullable<ReturnType<typeof session>>, hit: SpellHit): MenuItem[] {
  const replace = (word: string): void => {
    const view = s.editor.view
    // The word is checked again: an edit since the menu opened leaves it alone.
    if (view.state.doc.textBetween(hit.from, hit.to) !== hit.word) return
    view.dispatch(view.state.tr.insertText(word, hit.from, hit.to))
    view.focus()
  }
  const out: MenuItem[] = hit.suggestions.length
    ? hit.suggestions.map((w, k) => ({ id: `spelling.suggestion.${k}`, label: w, title: `Replace "${hit.word}" with "${w}"`, run: () => replace(w) }))
    : [{ id: 'spelling.none', label: 'No suggestions', blocked: 'The spell checker has no suggestion for this word.', run: () => {} }]
  out.push({ id: 'spelling.add', label: 'Add to dictionary', title: `Add "${hit.word}" to the dictionary`, run: () => void window.press.spelling.add(hit.word) })
  return out
}
