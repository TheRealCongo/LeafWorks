/**
 * The formatting bar: one row above the text in the Editor pane, for writers who don't know TG Markdown. Undo and Redo;
 * the paragraph style (Turn into); bold, italic, link, clear formatting; bullets and numbered paragraphs; insert table,
 * figure, page break, chapter (with appendix, Preface and Introduction) and symbol.
 *
 * Every button runs a registered command (blockCommands.ts; Undo and Redo in fileCommands.tsx), so each is also in
 * Ctrl K. Its tooltip names it, says what it does in plain words, gives its shortcut and, when it can't run where the
 * caret is, says why. Clicking keeps the caret in the text; Escape gives the focus back to it. TG has no fonts, sizes,
 * underline or colours (the style decides the look), so the bar has none either.
 */
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Redo2, Undo2, type LucideIcon } from 'lucide-react'
import { redoDepth, undoDepth } from '@tiptap/pm/history'
import type { Block } from '@shared/tg/model'
import type { TextBlockType } from '@shared/ops/docOps'
import { hasFormatting } from '../../editor/format'
import { COVER, session, useDocs, type Session } from '../../store/documents'
import { useCoverName } from './Cover'
import { notify } from '../../store/notices'
import { runCommand } from '../../ui/registry'
import { focusText } from './CommandStrip'
import { KIND_NAME, findBlockCommand, readCaret, runBlockCommand, useBlockUi, whyNot, type BlockCommand, type Caret } from './blockCommands'
import { PopMenu, type MenuItem } from './PopMenu'

/** What the bar shows about the caret. It redraws only when one of these changes, not on every key typed. */
interface BarState {
  caret: Caret | null
  bold: boolean
  italic: boolean
  link: boolean
  /** Any of TG's marks at the caret or in the selection: Clear formatting has something to clear. */
  formatted: boolean
  undo: boolean
  redo: boolean
}

function readBar(s: Session): BarState {
  const { editor } = s
  return {
    caret: readCaret(editor),
    bold: editor.isActive('bold'),
    italic: editor.isActive('italic'),
    link: editor.isActive('link'),
    formatted: hasFormatting(editor.state),
    undo: undoDepth(editor.state) > 0,
    redo: redoDepth(editor.state) > 0
  }
}

function useBarState(id: string | null): BarState | null {
  const [bar, setBar] = useState<BarState | null>(null)
  useEffect(() => {
    const s = session(id)
    if (!s) {
      setBar(null)
      return
    }
    let key = ''
    const read = (): void => {
      const next = readBar(s)
      const k = JSON.stringify(next)
      if (k === key) return
      key = k
      setBar(next)
    }
    read()
    s.editor.on('transaction', read)
    return () => {
      s.editor.off('transaction', read)
    }
  }, [id])
  return bar
}

/** The paragraph style menu: each choice with what it is and the Markdown typed at the start of a paragraph for it. */
const STYLES: { to: TextBlockType; detail: string; md?: string }[] = [
  { to: 'para', detail: 'Body text' },
  { to: 'band', detail: 'A heading bar that starts a section', md: '##' },
  { to: 'subhead', detail: 'A smaller heading inside a section', md: '###' },
  { to: 'bullet', detail: 'A point in a list', md: '-' },
  { to: 'note', detail: 'A note set apart from the text', md: '>' }
]

const styleName = (type: Block['type']): string => (type === 'band' ? 'Section band' : KIND_NAME[type])

/** The Chapter menu's commands, in order. The first two ask for a title (their dialog). */
const PARTS = ['write.insertChapter', 'write.insertAppendix', 'write.insertPreface', 'write.insertIntroduction']

/** Runs a command from the bar, or says why it can't run where the caret is. */
function press(c: BlockCommand, why: string | null): void {
  if (why) notify('warn', why)
  else void runBlockCommand(c)
}

export function FormatBar(): JSX.Element | null {
  const focused = useDocs((s) => s.focused)
  const bar = useBarState(focused)
  // With the cover selected the bar's commands wait (blockCommands.ts COVER_WHY), and the style says what is selected.
  const coverOn = useDocs((s) => s.selected === COVER)
  const coverName = useCoverName()
  const styleOpen = useBlockUi((s) => s.turnInto)
  const partsOpen = useBlockUi((s) => s.parts)
  const styleBtn = useRef<HTMLButtonElement>(null)
  const partsBtn = useRef<HTMLButtonElement>(null)
  // A click on a menu's own button closes it (the menu closes on that mousedown); this keeps the click from reopening it.
  const closed = useRef<{ which: string; at: number } | null>(null)
  const s = session(focused)
  if (!s || !bar) return null
  const { caret } = bar

  const button = (id: string, opts: { pressed?: boolean; label?: string; icon?: LucideIcon } = {}): JSX.Element => {
    const c = findBlockCommand(id)!
    const why = whyNot(c, caret, s)
    const Icon = opts.icon ?? c.icon
    return (
      <button
        key={id}
        type="button"
        className={opts.label ? 'btn' : 'iconbtn'}
        data-command={id}
        aria-label={c.label}
        aria-pressed={opts.pressed}
        aria-disabled={why ? true : undefined}
        data-why={why ?? undefined}
        data-keys={c.hint}
        data-what={c.what}
        onClick={() => press(c, why)}
      >
        <Icon />
        {opts.label && <span className="lbl lw-fmt-lbl">{opts.label}</span>}
      </button>
    )
  }

  const history = (id: 'edit.undo' | 'edit.redo'): JSX.Element => {
    const undo = id === 'edit.undo'
    const can = undo ? bar.undo : bar.redo
    const why = undo ? 'Nothing to undo yet.' : 'Nothing to redo.'
    const Icon = undo ? Undo2 : Redo2
    return (
      <button
        type="button"
        className="iconbtn"
        data-command={id}
        aria-label={undo ? 'Undo' : 'Redo'}
        aria-disabled={can ? undefined : true}
        data-why={can ? undefined : why}
        data-keys={undo ? 'Ctrl+Z' : 'Ctrl+Y'}
        data-what={undo ? 'Takes back the last change.' : 'Puts back what Undo took back.'}
        onClick={() => (can ? runCommand(id) : notify('warn', why))}
      >
        <Icon />
      </button>
    )
  }

  /** Opens or closes one of the two menus. */
  const toggle = (which: 'turnInto' | 'parts', why: string | null): void => {
    if (why) return void notify('warn', why)
    const open = useBlockUi.getState()[which]
    const just = closed.current
    if (!open && just?.which === which && performance.now() - just.at < 300) return
    useBlockUi.setState({ turnInto: which === 'turnInto' && !open, parts: which === 'parts' && !open, context: null })
  }
  const closeMenu = (which: 'turnInto' | 'parts') => (refocus: boolean) => {
    closed.current = { which, at: performance.now() }
    useBlockUi.setState(which === 'turnInto' ? { turnInto: false } : { parts: false })
    if (refocus) focusText()
  }
  const under = (el: HTMLElement | null): { x: number; y: number } => {
    const r = el?.getBoundingClientRect()
    return { x: r?.left ?? 0, y: (r?.bottom ?? 0) + 2 }
  }

  const turn = findBlockCommand('write.turnInto')!
  const turnWhy = whyNot(turn, caret, s)
  const styleItems: MenuItem[] = STYLES.map(({ to, detail, md }) => {
    const c = findBlockCommand(`write.turnInto.${to}`)!
    const same = caret?.type === to
    return { id: c.id, label: styleName(to), detail, hint: md, title: c.label, checked: same, blocked: same ? 'It is one already.' : null, run: () => void runBlockCommand(c) }
  })
  const partsCmd = findBlockCommand('write.insertPart')!
  const partsWhy = whyNot(partsCmd, caret, s)
  const partItems: MenuItem[] = PARTS.map((id, k) => {
    const c = findBlockCommand(id)!
    const name = c.label.replace(/^Insert (\w)/, (_m, ch: string) => ch.toUpperCase())
    return { id, label: k < 2 ? `${name}...` : name, detail: c.what, icon: c.icon, title: c.label, rule: k === 2, blocked: whyNot(c, caret, s), run: () => void runBlockCommand(c) }
  })

  return (
    <div
      className="lw-fmt-row"
      role="toolbar"
      aria-label="Formatting"
      data-format-bar
      // Clicking a button must not take the focus (and the caret) out of the text.
      onMouseDown={(e) => {
        if ((e.target as HTMLElement).closest('button')) e.preventDefault()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          focusText()
        }
      }}
    >
      <span className="lw-fmt-group">
        {history('edit.undo')}
        {history('edit.redo')}
      </span>
      <span className="lw-fmt-group">
        <button
          ref={styleBtn}
          type="button"
          className="btn lw-fmt-style"
          data-command="write.turnInto"
          aria-label={`Paragraph style: ${coverOn ? coverName : caret ? styleName(caret.type) : 'none'}`}
          aria-haspopup="menu"
          aria-expanded={styleOpen}
          aria-disabled={turnWhy ? true : undefined}
          data-why={turnWhy ?? undefined}
          data-what={turn.what}
          onClick={() => toggle('turnInto', turnWhy)}
        >
          <span className="lbl">{coverOn ? coverName : caret ? styleName(caret.type) : 'Paragraph'}</span>
          <ChevronDown className="lw-fmt-chev" />
        </button>
      </span>
      <span className="lw-fmt-group">
        {button('write.bold', { pressed: bar.bold })}
        {button('write.italic', { pressed: bar.italic })}
        {button('write.link', { pressed: bar.link })}
        {button('write.clearFormatting')}
      </span>
      <span className="lw-fmt-group">
        {button('write.bulletList', { pressed: caret?.type === 'bullet' })}
        {button('write.numbered', { pressed: !!caret?.numbered })}
        {button('write.bullet.levelUp')}
        {button('write.bullet.levelDown')}
      </span>
      <span className="lw-fmt-group">
        {button('write.insertTable', { label: 'Table' })}
        {button('write.insertFigure', { label: 'Picture' })}
        {button('write.insertPageBreak', { label: 'Page break' })}
        <button
          ref={partsBtn}
          type="button"
          className="btn"
          data-command="write.insertPart"
          aria-label={partsCmd.label}
          aria-haspopup="menu"
          aria-expanded={partsOpen}
          aria-disabled={partsWhy ? true : undefined}
          data-why={partsWhy ?? undefined}
          data-what={partsCmd.what}
          onClick={() => toggle('parts', partsWhy)}
        >
          <partsCmd.icon />
          <span className="lbl lw-fmt-lbl">{partsCmd.short}</span>
          <ChevronDown className="lw-fmt-chev" />
        </button>
        {button('write.insertSymbol')}
      </span>
      {styleOpen && !turnWhy && <PopMenu at={under(styleBtn.current)} label="Paragraph style" items={styleItems} onClose={closeMenu('turnInto')} />}
      {partsOpen && !partsWhy && <PopMenu at={under(partsBtn.current)} label="Insert a part" items={partItems} onClose={closeMenu('parts')} />}
    </div>
  )
}
