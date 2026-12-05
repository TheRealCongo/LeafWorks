/**
 * The Word bar: the formatting row above a Word document's page (the TG bar's place, FormatBar.tsx, for .md). Undo and
 * Redo; the paragraph style, font and size; bold, italic, underline, strikethrough, superscript, subscript, font
 * colour, highlight and clear formatting; alignment and line spacing; bullets, numbering and indent; insert table,
 * picture, page break, link and symbol; and, with the cursor in a table, the row and column tools.
 *
 * Every button runs a registered command (wordCommands.ts); its tooltip names it, says what it does, gives its
 * shortcut and, when it can't run, says why. Clicking keeps the caret in the text; Escape gives the focus back to it.
 */
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Baseline, Highlighter, ListChevronsUpDown, PencilLine, Ruler } from 'lucide-react'
import type { Editor } from '@tiptap/core'
import { paragraphStyleChoices, styleLabel } from '../../word/docx'
import { firstParagraph, inTable, markValue, selectedParagraphStyles, setLineSpacing, setParagraphStyle, setWordMark } from '../../word/commands'
import { HIGHLIGHTS } from '../../word/schema'
import { hasTrackedChanges } from '../../word/changes'
import { selectedPicture } from '../../word/pictureSize'
import { setWordPage, useWords, wordSession, type WordSession } from '../../store/words'
import { Modal } from '../../ui/dialogs'
import { notify } from '../../store/notices'
import { WordStyleDialog } from './WordStyleDialog'
import { PopMenu, type MenuItem } from './PopMenu'
import { MENUS, WORD_COMMANDS, findWordCommand, runWordCommand } from './wordCommands'
import './word.css'

const FONTS = [
  'Arial', 'Aptos', 'Calibri', 'Calibri Light', 'Cambria', 'Candara', 'Century Gothic', 'Consolas', 'Constantia', 'Corbel', 'Courier New', 'Franklin Gothic Medium',
  'Garamond', 'Georgia', 'Impact', 'Lucida Console', 'Palatino Linotype', 'Segoe UI', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana'
]
const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72]
const SPACINGS = [1, 1.15, 1.5, 2, 2.5, 3]
/** The font colours offered: dark to light, then strong colours. */
const COLOURS = ['000000', '404040', '7F7F7F', 'BFBFBF', 'FFFFFF', 'C00000', 'FF0000', 'FFC000', 'FFFF00', '92D050', '00B050', '00B0F0', '0070C0', '002060', '7030A0', '1F3864', '833C0B', '375623', '806000', '595959']

/** The effective font and size at the caret, as the page draws them (a style's, or the run's own). */
function drawnAt(editor: Editor): { font: string; size: number } {
  try {
    const { node } = editor.view.domAtPos(editor.state.selection.from)
    const el = (node.nodeType === 3 ? node.parentElement : (node as HTMLElement)) ?? editor.view.dom
    const cs = getComputedStyle(el)
    return { font: cs.fontFamily.split(',')[0].replace(/['"]/g, '').trim(), size: Math.round(parseFloat(cs.fontSize) * 0.75 * 2) / 2 }
  } catch {
    return { font: '', size: 11 }
  }
}

/** Redraws the bar when what it shows changes: on every transaction, compared by a key. */
function useBarKey(s: WordSession | undefined): number {
  const [n, setN] = useState(0)
  useEffect(() => {
    if (!s) return
    let key = ''
    const read = (): void => {
      const { state } = s.editor
      const p = firstParagraph(state)
      const k = JSON.stringify([
        state.selection.from,
        state.selection.to,
        // Every selected paragraph's style, so the list shows Mixed, or stops showing it, as they change.
        selectedParagraphStyles(state),
        p?.attrs.align,
        p?.attrs.numId,
        p?.attrs.spacingLine,
        state.storedMarks?.map((m) => m.type.name + JSON.stringify(m.attrs)),
        state.doc.content.size,
        // Modify style changes the font and size the bar shows at the caret.
        state.doc.attrs.styleEdits
      ])
      if (k === key) return
      key = k
      setN((x) => x + 1)
    }
    read()
    s.editor.on('transaction', read)
    return () => {
      s.editor.off('transaction', read)
    }
  }, [s])
  return n
}

export function WordBar(): JSX.Element | null {
  const focused = useWords((st) => st.focused)
  const s = wordSession(focused)
  useBarKey(s)
  const [menu, setMenu] = useState<null | { id: string; at: { x: number; y: number } }>(null)
  const [colour, setColour] = useState('C00000')
  const [marker, setMarker] = useState('yellow')
  const [size, setSize] = useState<string | null>(null)
  const [pageOpen, setPageOpen] = useState(false)
  const [styleOpen, setStyleOpen] = useState<string | null>(null)
  const anchors = useRef(new Map<string, HTMLElement>())
  // A style picked in the list with the keys (arrows, typing its name) leaves the keyboard in the list, so the next keys
  // keep choosing instead of landing in the page; Enter goes back to the text.
  const keyPick = useRef(false)

  useEffect(() => {
    const open = (e: Event): void => {
      const id = (e as CustomEvent<string>).detail
      const el = anchors.current.get(id === 'word.fontColor' ? 'word.fontColorMenu' : id === 'word.highlight' ? 'word.highlightMenu' : id)
      const r = el?.getBoundingClientRect()
      if (id === 'word.pageSetup') return setPageOpen(true)
      if (id === 'word.modifyStyle') return openStyle()
      if (id === 'word.fontColor' || id === 'word.highlight') return void apply(id)
      setMenu({ id, at: { x: r?.left ?? 0, y: (r?.bottom ?? 0) + 2 } })
    }
    window.addEventListener('lw-word-menu', open)
    return () => window.removeEventListener('lw-word-menu', open)
  })
  if (!s) return null
  const { editor } = s
  const state = editor.state
  const para = firstParagraph(state)
  const drawn = drawnAt(editor)

  const refocus = (): void => void editor.view.focus()
  const styles = s.styles
  /** Modify style, for the style of the paragraph at the cursor. */
  function openStyle(): void {
    const id = (firstParagraph(editor.state)?.attrs.style as string | null) ?? styles.defaultPara
    if (!id || !styles.byId.has(id)) return void notify('warn', "This paragraph's style isn't defined in the document, so it can't be changed. Pick a style from the list first.")
    setStyleOpen(id)
  }
  function apply(id: string, value?: string): void {
    if (id === 'word.fontColor') setWordMark(editor, 'textColor', (value ?? colour) === 'auto' ? null : { color: value ?? colour })
    if (id === 'word.highlight') setWordMark(editor, 'highlight', (value ?? marker) === 'none' ? null : { color: value ?? marker })
  }

  const button = (id: string): JSX.Element => {
    const c = findWordCommand(id)!
    const why = c.why?.(s) ?? null
    return (
      <button
        key={id}
        type="button"
        className="iconbtn"
        data-command={id}
        aria-label={c.label}
        aria-pressed={c.on ? c.on(s) : undefined}
        aria-disabled={why ? true : undefined}
        data-why={why ?? undefined}
        data-keys={c.hint}
        data-what={c.what}
        onClick={() => void runWordCommand(c)}
      >
        <c.icon />
      </button>
    )
  }
  const menuButton = (id: string, child: JSX.Element, extra: { className?: string; style?: React.CSSProperties } = {}): JSX.Element => {
    const m = MENUS.find((x) => x.id === id)!
    return (
      <button
        type="button"
        className={`iconbtn ${extra.className ?? ''}`}
        style={extra.style}
        data-command={id}
        aria-label={m.label}
        data-what={m.what}
        aria-haspopup={id.endsWith('Menu') || id === 'word.lineSpacing' ? 'menu' : undefined}
        ref={(el) => {
          if (el) anchors.current.set(id, el)
        }}
        onClick={(e) => {
          if (id === 'word.pageSetup') return setPageOpen(true)
          if (id === 'word.modifyStyle') return openStyle()
          if (id === 'word.fontColor' || id === 'word.highlight') return apply(id)
          if (menu?.id === id) return setMenu(null)
          const r = e.currentTarget.getBoundingClientRect()
          setMenu({ id, at: { x: r.left, y: r.bottom + 2 } })
        }}
      >
        {child}
      </button>
    )
  }

  // ---- the style, font and size fields
  // Paragraphs in different styles show the list as Mixed, so picking any style, even the first one's, applies to all.
  const mixed = new Set(selectedParagraphStyles(state).map((id) => id ?? s.styles.defaultPara)).size > 1
  const styleId = mixed ? '' : ((para?.attrs.style as string | null) ?? s.styles.defaultPara ?? '')
  const choices = paragraphStyleChoices(s.styles, styleId || null)
  // A style the list doesn't offer (one the file doesn't define, as on a paragraph pasted from another document, or one
  // that isn't a paragraph style) shows by its id, not as the first entry.
  const offered = [...choices.quick, ...choices.more].some((d) => d.id === styleId)
  const unlisted = styleId && !offered ? `${styleId} (${s.styles.byId.has(styleId) ? 'not a paragraph style' : 'not in this document'})` : null
  const fontMark = markValue(state, 'fontFamily', 'font') as string | null
  const font = fontMark ?? drawn.font
  const fonts = [...new Set([...FONTS, ...s.styles.fonts, ...(s.styles.minorFont ? [s.styles.minorFont] : []), ...(s.styles.majorFont ? [s.styles.majorFont] : []), ...(font ? [font] : [])])].sort((a, b) => a.localeCompare(b))
  const sizeMark = markValue(state, 'fontSize', 'size') as number | null
  const shownSize = size ?? String(sizeMark ?? drawn.size)
  const applySize = (text: string): void => {
    setSize(null)
    const v = Number(text.replace(',', '.'))
    if (!(v >= 1 && v <= 1638)) return
    setWordMark(editor, 'fontSize', { size: Math.round(v * 2) / 2 })
  }
  const spacing = typeof para?.attrs.spacingLine === 'number' && (para.attrs.spacingRule ?? 'auto') === 'auto' ? Number(para.attrs.spacingLine) / 240 : null

  // ---- the menus
  let menuEl: JSX.Element | null = null
  if (menu?.id === 'word.lineSpacing') {
    const items: MenuItem[] = SPACINGS.map((v) => ({ id: `word.lineSpacing.${v}`, label: v.toFixed(v === 1.15 ? 2 : 1), checked: spacing !== null && Math.abs(spacing - v) < 0.01, run: () => void setLineSpacing(editor, v) }))
    menuEl = <PopMenu at={menu.at} label="Line spacing" items={items} onClose={(again) => (setMenu(null), again && refocus())} />
  } else if (menu?.id === 'word.fontColorMenu' || menu?.id === 'word.highlightMenu') {
    const forText = menu.id === 'word.fontColorMenu'
    menuEl = (
      <ColourGrid
        at={menu.at}
        title={forText ? 'Font colour' : 'Highlight colour'}
        none={forText ? 'Automatic' : 'No colour'}
        colours={forText ? COLOURS.map((c) => ({ id: c, name: `#${c}`, css: `#${c}` })) : HIGHLIGHTS}
        onPick={(id) => {
          setMenu(null)
          if (forText) {
            if (id !== 'auto') setColour(id)
            apply('word.fontColor', id)
          } else {
            if (id !== 'none') setMarker(id)
            apply('word.highlight', id)
          }
        }}
        onClose={() => (setMenu(null), refocus())}
        noneId={forText ? 'auto' : 'none'}
      />
    )
  }
  const tableTools = inTable(state)
  // Picture size shows while a picture is selected, as the table tools do in a table.
  const pictureTools = !!selectedPicture(state)
  // Accept and Reject show while the document has tracked changes.
  const changes = hasTrackedChanges(state.doc)

  return (
    <>
    <div
      className="lw-fmt-row lw-word-bar"
      role="toolbar"
      aria-label="Word formatting"
      data-word-bar
      onMouseDown={(e) => {
        if ((e.target as HTMLElement).closest('button')) e.preventDefault()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !(e.target as HTMLElement).closest('.popmenu')) {
          e.preventDefault()
          refocus()
        }
      }}
    >
      <span className="lw-fmt-group">
        {button('word.undo')}
        {button('word.redo')}
      </span>
      <span className="lw-fmt-group">
        <select
          className="lw-word-field lw-word-style"
          data-command="word.style"
          data-word-field="style"
          aria-label="Paragraph style"
          data-what="The paragraph's style. The document's quick styles come first, then every other style it defines."
          value={styleId}
          onMouseDown={() => (keyPick.current = false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') return refocus()
            const browse = ['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)
            if (browse || (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey)) keyPick.current = true
          }}
          onChange={(e) => {
            const v = e.target.value
            if (v) setParagraphStyle(editor, v === s.styles.defaultPara ? null : v, !keyPick.current)
            keyPick.current = false
          }}
        >
          {!styleId && (
            <option value="" disabled hidden>
              {mixed ? 'Mixed' : 'No style'}
            </option>
          )}
          {unlisted && (
            <option value={styleId} disabled>
              {unlisted}
            </option>
          )}
          {choices.quick.map((d) => (
            <option key={d.id} value={d.id}>
              {styleLabel(d)}
            </option>
          ))}
          {choices.more.length > 0 && (
            <optgroup label="More styles">
              {choices.more.map((d) => (
                <option key={d.id} value={d.id}>
                  {styleLabel(d)}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        {menuButton('word.modifyStyle', <PencilLine />)}
      </span>
      <span className="lw-fmt-group">
        <select
          className="lw-word-field lw-word-font"
          data-command="word.font"
          data-word-field="font"
          aria-label="Font"
          data-what="The font of the selected words."
          value={font}
          style={{ fontFamily: font ? `'${font}'` : undefined }}
          onChange={(e) => setWordMark(editor, 'fontFamily', { font: e.target.value })}
        >
          {fonts.map((f) => (
            <option key={f} value={f} style={{ fontFamily: `'${f}'` }}>
              {f}
            </option>
          ))}
        </select>
        <input
          className="lw-word-field lw-word-size num"
          data-command="word.size"
          data-word-field="size"
          aria-label="Font size"
          data-what="Points. Type a size from 1 to 1638 and press Enter, or pick one."
          list="lw-word-sizes"
          value={shownSize}
          onChange={(e) => {
            setSize(e.target.value)
            // A size picked from the list applies at once; a typed one on Enter or when the field is left.
            if ((e.nativeEvent as InputEvent).inputType === 'insertReplacementText' || (e.nativeEvent as InputEvent).inputType === undefined) applySize(e.target.value)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              applySize(e.currentTarget.value)
            }
          }}
          onBlur={(e) => size !== null && applySize(e.currentTarget.value)}
        />
        <datalist id="lw-word-sizes">
          {SIZES.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
      </span>
      <span className="lw-fmt-group">
        {['word.bold', 'word.italic', 'word.underline', 'word.strike', 'word.superscript', 'word.subscript'].map(button)}
        {menuButton('word.fontColor', <Baseline />, { className: 'lw-word-swatch', style: { ['--swatch' as string]: `#${colour}` } })}
        {menuButton('word.fontColorMenu', <ChevronDown />, { className: 'lw-word-drop' })}
        {menuButton('word.highlight', <Highlighter />, { className: 'lw-word-swatch', style: { ['--swatch' as string]: HIGHLIGHTS.find((h) => h.id === marker)?.css ?? '#ffff00' } })}
        {menuButton('word.highlightMenu', <ChevronDown />, { className: 'lw-word-drop' })}
        {button('word.clearFormatting')}
      </span>
      <span className="lw-fmt-group">
        {['word.alignLeft', 'word.alignCenter', 'word.alignRight', 'word.justify'].map(button)}
        {menuButton('word.lineSpacing', <ListChevronsUpDown />)}
      </span>
      <span className="lw-fmt-group">{['word.bullets', 'word.numbering', 'word.indentLess', 'word.indentMore'].map(button)}</span>
      <span className="lw-fmt-group">{['word.insertTable', 'word.insertPicture', 'word.pageBreak', 'word.link', 'word.insertSymbol', 'word.toc'].map(button)}</span>
      <span className="lw-fmt-group">{menuButton('word.pageSetup', <Ruler />)}</span>
      {tableTools && (
        <span className="lw-fmt-group lw-word-table-tools" aria-label="Table">
          <span className="cap">Table</span>
          {['word.rowAbove', 'word.rowBelow', 'word.colLeft', 'word.colRight', 'word.deleteRow', 'word.deleteColumn', 'word.mergeCells', 'word.splitCell'].map(button)}
        </span>
      )}
      {pictureTools && (
        <span className="lw-fmt-group lw-word-table-tools" aria-label="Picture" data-word-picture-tools>
          <span className="cap">Picture</span>
          {button('word.pictureSize')}
        </span>
      )}
      <span className="lw-fmt-group">{button('word.trackChanges')}</span>
      {changes && (
        <span className="lw-fmt-group lw-word-table-tools" aria-label="Tracked changes" data-word-changes>
          <span className="cap">Changes</span>
          {['word.acceptChange', 'word.rejectChange', 'word.acceptAll', 'word.rejectAll'].map(button)}
        </span>
      )}
      {menuEl}
    </div>
    {pageOpen && <PageSetupDialog s={s} onClose={() => (setPageOpen(false), refocus())} />}
    {styleOpen && <WordStyleDialog s={s} id={styleOpen} onClose={() => (setStyleOpen(null), refocus())} />}
    </>
  )
}

/** A grid of colours to pick from, with "Automatic" (or "No colour") first. */
function ColourGrid({ at, title, none, noneId, colours, onPick, onClose }: { at: { x: number; y: number }; title: string; none: string; noneId: string; colours: { id: string; name: string; css: string }[]; onPick: (id: string) => void; onClose: () => void }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('button')?.focus()
    const away = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest?.('[data-command$="Menu"]')) onClose()
    }
    window.addEventListener('mousedown', away, true)
    return () => window.removeEventListener('mousedown', away, true)
  }, [onClose])
  return (
    <div
      ref={ref}
      className="lw-word-palette"
      role="menu"
      aria-label={title}
      style={{ left: at.x, top: at.y }}
      onMouseDown={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <span className="cap">{title}</span>
      <button type="button" role="menuitem" className="lw-word-none" data-colour={noneId} onClick={() => onPick(noneId)}>
        {none}
      </button>
      <div className="lw-word-swatches">
        {colours.map((c) => (
          <button key={c.id} type="button" role="menuitem" className="lw-word-sw" title={c.name} aria-label={c.name} data-colour={c.id} style={{ background: c.css }} onClick={() => onPick(c.id)} />
        ))}
      </div>
    </div>
  )
}

const PAPER = [
  { id: 'letter', name: 'Letter (8.5 x 11 in)', w: 12240, h: 15840 },
  { id: 'legal', name: 'Legal (8.5 x 14 in)', w: 12240, h: 20160 },
  { id: 'a4', name: 'A4 (210 x 297 mm)', w: 11906, h: 16838 },
  { id: 'a5', name: 'A5 (148 x 210 mm)', w: 8391, h: 11906 }
]
const MARGINS = [
  { id: 'normal', name: 'Normal: 1 in all round', top: 1440, bottom: 1440, left: 1440, right: 1440 },
  { id: 'narrow', name: 'Narrow: 0.5 in', top: 720, bottom: 720, left: 720, right: 720 },
  { id: 'moderate', name: 'Moderate: 1 in, sides 0.75 in', top: 1440, bottom: 1440, left: 1080, right: 1080 },
  { id: 'wide', name: 'Wide: 1 in, sides 2 in', top: 1440, bottom: 1440, left: 2880, right: 2880 }
]

/** Page setup: paper size, orientation and margins, with what the document has now picked. */
function PageSetupDialog({ s, onClose }: { s: WordSession; onClose: () => void }): JSX.Element {
  const p = s.page
  const short = Math.min(p.width, p.height)
  const long = Math.max(p.width, p.height)
  const [paper, setPaper] = useState(PAPER.find((x) => Math.abs(x.w - short) < 30 && Math.abs(x.h - long) < 30)?.id ?? 'custom')
  const [landscape, setLandscape] = useState(p.width > p.height)
  const [margins, setMargins] = useState(MARGINS.find((m) => m.top === p.top && m.bottom === p.bottom && m.left === p.left && m.right === p.right)?.id ?? 'custom')
  const apply = (): void => {
    const size = PAPER.find((x) => x.id === paper) ?? { w: short, h: long }
    const m = MARGINS.find((x) => x.id === margins) ?? p
    setWordPage(s, { width: landscape ? size.h : size.w, height: landscape ? size.w : size.h, top: m.top, bottom: m.bottom, left: m.left, right: m.right })
    onClose()
  }
  const field = (label: string, hook: string, value: string, set: (v: string) => void, options: { id: string; name: string }[]): JSX.Element => (
    <label className="lw-form-field">
      <span className="cap">{label}</span>
      <select className="field" data-page={hook} value={value} onChange={(e) => set(e.target.value)}>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </label>
  )
  return (
    <Modal
      title="Page setup"
      onClose={onClose}
      className="lw-form-dialog"
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-dialog-ok onClick={apply}>
            Apply
          </button>
        </>
      }
    >
      {field('Paper', 'paper', paper, setPaper, [...PAPER, ...(paper === 'custom' ? [{ id: 'custom', name: `As it is (${(short / 1440).toFixed(2)} x ${(long / 1440).toFixed(2)} in)` }] : [])])}
      {field('Orientation', 'orientation', landscape ? 'landscape' : 'portrait', (v) => setLandscape(v === 'landscape'), [{ id: 'portrait', name: 'Portrait' }, { id: 'landscape', name: 'Landscape' }])}
      {field('Margins', 'margins', margins, setMargins, [...MARGINS, ...(margins === 'custom' ? [{ id: 'custom', name: 'As they are' }] : [])])}
      <p className="fine">Saved into the document with the next save; Word and the PDF use them.</p>
    </Modal>
  )
}

export const WORD_COMMAND_IDS = WORD_COMMANDS.map((c) => c.id)
