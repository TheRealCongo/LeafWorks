/**
 * The style list: the built-in styles and the user's own, each with its name, what it is for and its page. New TG
 * document asks for a style with it, and the Style readout opens it to change the style of the document in front.
 * Library > Styles' "Use for this document" and the bar for a style LeafWorks doesn't have switch the same way.
 * A switch is one undo step (src/shared/styles/switch.ts says what it writes).
 */
import { useState, type KeyboardEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { Check } from 'lucide-react'
import { setMeta } from '@shared/ops/docOps'
import { BUILTIN_STYLES, PAPER_STYLE, allStyles, styleForDoc, unknownStyleOf, type StyleManifest } from '@shared/styles/manifest'
import { emptyRequired, newDocMeta, styleFields, switchNotice } from '@shared/styles/switch'
import { apply, currentDoc, info, newDocument, session, useDocs } from '../store/documents'
import { notify } from '../store/notices'
import { setPage } from '../store/pages'
import { Modal } from '../ui/dialogs'
import { useStyles } from './styles'

const pt = (n: number): string => `${Math.round(n * 100) / 100}`

/** The page in one line: size and margins in inches, and whether the style has a cover. */
export function pageLine(s: StyleManifest): string {
  const m = s.page.margin
  const all = [m.top, m.right, m.bottom, m.left]
  const inches = all.every((v) => v === m.top) ? `${pt(m.top / 72)} in margins` : `margins ${all.map((v) => pt(v / 72)).join(' / ')} in`
  return `${s.page.size === 'a4' ? 'A4' : 'Letter'}, ${inches}${s.structure.cover ? ', cover' : ''}`
}

/** Every style a document can be given: built in, then the user's own (as last read from their folder). */
function useStyleChoices(): { builtin: readonly StyleManifest[]; user: StyleManifest[] } {
  const listing = useStyles((s) => s.listing)
  return { builtin: BUILTIN_STYLES, user: (listing?.user ?? []).map((e) => e.style) }
}

/** Up and down move between the rows of the list. */
function moveFocus(e: KeyboardEvent<HTMLElement>): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  const rows = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-pick]')]
  const at = rows.indexOf(document.activeElement as HTMLButtonElement)
  const next = rows[(at + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]
  e.preventDefault()
  next?.focus()
}

/**
 * The styles as a list to pick from. `onPick` runs on a click (or Enter); `onFocusRow`, when given, runs as the focus
 * moves to a row, so the pick follows the keys; `onActivate` runs on a double click.
 */
export function StyleList({ selected, onPick, onFocusRow, onActivate }: { selected: string | null; onPick: (id: string) => void; onFocusRow?: (id: string) => void; onActivate?: (id: string) => void }): JSX.Element {
  const { builtin, user } = useStyleChoices()
  const row = (s: StyleManifest): JSX.Element => (
    <li key={s.id}>
      <button
        type="button"
        className="style-row"
        role="option"
        aria-selected={s.id === selected}
        data-pick={s.id}
        autoFocus={s.id === selected}
        onClick={() => onPick(s.id)}
        onFocus={() => onFocusRow?.(s.id)}
        onDoubleClick={() => onActivate?.(s.id)}
      >
        <span className="style-text">
          <span className="style-name">{s.name}</span>
          <span className="style-what">{s.description}</span>
          <span className="style-page">{pageLine(s)}</span>
        </span>
        <Check className="lw-tick" />
      </button>
    </li>
  )
  return (
    <div className="lw-pick" role="listbox" aria-label="Styles" onKeyDown={moveFocus}>
      <h3>Built in</h3>
      <ul>{builtin.map(row)}</ul>
      {user.length > 0 && (
        <>
          <h3>Yours</h3>
          <ul>{user.map(row)}</ul>
        </>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- switching

/**
 * Gives a document another style, as one undo step, and says what is still needed. `from` is where the switch was made:
 * from Library > Styles the notice names the document and offers to show its cover.
 */
export function switchStyle(docId: string, styleId: string, from: 'top' | 'library' | 'bar' = 'top'): void {
  const doc = currentDoc(docId)
  const to = allStyles().find((s) => s.id === styleId)
  if (!doc || !to) return
  if (!unknownStyleOf(doc) && styleForDoc(doc).id === styleId) return
  const r = apply(docId, (d) => setMeta(d, styleFields(d, to)))
  if (!r) return
  const n = switchNotice(to.name, emptyRequired(r.doc, to).length, from === 'library' ? (info(docId)?.name ?? null) : null)
  notify(n.kind, n.text, from === 'library' ? { label: 'Show the cover', run: () => setPage('write') } : undefined)
}

/** The Style readout's panel: the list, with the style the document in front prints in ticked. */
export function StylePopover({ close }: { close: () => void }): JSX.Element {
  const focused = useDocs((s) => s.focused)
  const d = useDocs((s) => s.docs.find((x) => x.id === s.focused))
  if (!focused || !d) return <p className="hint lw-pick-none">Open a TG document to choose its style.</p>
  return (
    <div className="lw-style-pick" data-style-pick>
      {d.unknownStyle && <p className="lw-pick-note">This document names the {d.unknownStyle} style, which LeafWorks doesn't have, so it prints as Paper until you pick one.</p>}
      <StyleList
        selected={d.unknownStyle ? null : d.styleId}
        onPick={(id) => {
          close()
          switchStyle(focused, id)
        }}
      />
    </div>
  )
}

// ---------------------------------------------------------------- New TG document

/** A new TG document in this style, on the Write page with the caret in the cover's first line. Returns its id. */
export function createTgDocument(styleId: string): string {
  const style = allStyles().find((s) => s.id === styleId) ?? PAPER_STYLE
  const id = newDocument('', newDocMeta(style))
  setPage('write')
  // Two frames: the Editor pane draws the cover once the document is in front.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const first = session(id)?.cover.querySelector<HTMLElement>('.lw-f')
      if (first) first.focus()
      else session(id)?.editor.commands.focus('start')
    })
  )
  return id
}

function NewTgDialog({ onClose }: { onClose: () => void }): JSX.Element {
  const [pick, setPick] = useState('paper')
  const create = (id: string): void => {
    onClose()
    createTgDocument(id)
  }
  return (
    <Modal
      title="New TG document"
      wide
      className="lw-new"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-new-create onClick={() => create(pick)}>
            Create
          </button>
        </>
      }
    >
      <p>Pick a style for the new document: it sets the cover and the look of the pages, and Style in the top bar changes it later.</p>
      <StyleList selected={pick} onPick={setPick} onFocusRow={setPick} onActivate={create} />
    </Modal>
  )
}

/** New TG document: asks for the style first. */
export function openNewTgDocument(): void {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  root.render(
    <NewTgDialog
      onClose={() => {
        root.unmount()
        host.remove()
      }}
    />
  )
}
