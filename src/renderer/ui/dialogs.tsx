// Modal, promptText and confirmDialog in the console look; the popup follows ClipWorks' popup() and prompt2()
// (src/core.js).
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { create } from 'zustand'
import { newId } from '@shared/ids'

/** Open modals, innermost last. Escape closes only the innermost; shortcuts pause while any is open. */
const openModals: string[] = []

export function modalOpen(): boolean {
  return openModals.length > 0
}

export interface ModalProps {
  title: string
  onClose: () => void
  children: ReactNode
  /** Buttons along the bottom, right-aligned. */
  actions?: ReactNode
  /** Extra controls in the head, before the close button (such as tabs). */
  head?: ReactNode
  wide?: boolean
  className?: string
  scrimClassName?: string
}

export function Modal({ title, onClose, children, actions, head, wide, className, scrimClassName }: ModalProps): JSX.Element {
  const titleId = useId()
  const ref = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  // What had focus before the modal opened gets it back afterwards.
  const [before] = useState(() => document.activeElement as HTMLElement | null)

  useEffect(() => {
    const id = newId('m_')
    openModals.push(id)
    // React has already focused an autoFocus control; otherwise start on the first one.
    if (!ref.current?.contains(document.activeElement)) {
      ref.current?.querySelector<HTMLElement>('input, select, textarea, button:not(.close)')?.focus()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (openModals[openModals.length - 1] !== id) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close.current()
      } else if (e.key === 'Enter' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && e.target instanceof HTMLButtonElement) {
        // Enter runs the main action even when the focus is on a row of the dialog's list (History): the row is picked
        // by a click, and Enter then means "go ahead". A focused button in the actions row still does its own thing.
        const box = ref.current
        const main = box?.querySelector<HTMLButtonElement>('.acts .btn.primary:not(:disabled)')
        if (main && box?.querySelector('.body')?.contains(e.target) && !e.target.closest('.acts')) {
          e.preventDefault()
          e.stopPropagation()
          main.click()
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    const mine = ref.current
    return () => {
      window.removeEventListener('keydown', onKey, true)
      openModals.splice(openModals.indexOf(id), 1)
      // The focus goes back to where it was, unless the choice made in the dialog already put it somewhere else.
      const now = document.activeElement
      if (!now || now === document.body || mine?.contains(now)) before?.focus?.()
    }
  }, [before])

  return (
    <div
      className={['popup-scrim', scrimClassName ?? ''].filter(Boolean).join(' ')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div ref={ref} className={['popup', wide ? 'wide' : '', className ?? ''].filter(Boolean).join(' ')} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="pane-head">
          <span className="title" id={titleId}>
            {title}
          </span>
          {head}
          <span className="grow" />
          <button type="button" className="iconbtn close" aria-label="Close" title="Close" onClick={onClose}>
            <X />
          </button>
        </div>
        <div className="body">{children}</div>
        {actions && <div className="acts">{actions}</div>}
      </div>
    </div>
  )
}

type Pending =
  | { id: string; kind: 'prompt'; title: string; label: string; value: string; confirmLabel: string; password: boolean; resolve: (v: string | null) => void }
  | { id: string; kind: 'confirm'; title: string; message: string; confirmLabel: string; danger: boolean; resolve: (v: boolean) => void }
  | { id: string; kind: 'choose'; title: string; message: string; choices: Choice[]; resolve: (v: string | null) => void }

/** One button of chooseDialog. The first `primary` choice gets the focus. */
export interface Choice {
  id: string
  label: string
  primary?: boolean
  danger?: boolean
}

const useDialogs = create<{ list: Pending[] }>(() => ({ list: [] }))

function finish(id: string): void {
  useDialogs.setState((s) => ({ list: s.list.filter((d) => d.id !== id) }))
}

/**
 * Asks for a line of text. Resolves with the trimmed text, or null when cancelled or left empty. The main button says
 * what it does (`confirmLabel`, a verb such as Rename or Insert); `password` hides what is typed.
 */
export function promptText(
  title: string,
  label: string,
  value = '',
  opts: string | { confirmLabel?: string; password?: boolean } = {}
): Promise<string | null> {
  const o = typeof opts === 'string' ? { confirmLabel: opts } : opts
  const confirmLabel = o.confirmLabel ?? 'Apply'
  const password = o.password === true
  return new Promise((resolve) => {
    useDialogs.setState((s) => ({ list: [...s.list, { id: newId('d_'), kind: 'prompt', title, label, value, confirmLabel, password, resolve }] }))
  })
}

/** Asks a yes-or-no question. Resolves true only when the user confirms. */
export function confirmDialog(opts: { title: string; message: string; confirmLabel?: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    useDialogs.setState((s) => ({
      list: [
        ...s.list,
        { id: newId('d_'), kind: 'confirm', title: opts.title, message: opts.message, confirmLabel: opts.confirmLabel ?? 'Confirm', danger: !!opts.danger, resolve }
      ]
    }))
  })
}

function PromptDialog({ d }: { d: Extract<Pending, { kind: 'prompt' }> }): JSX.Element {
  const [text, setText] = useState(d.value)
  const done = (v: string | null): void => {
    finish(d.id)
    d.resolve(v === null ? null : v.trim() || null)
  }
  return (
    <Modal
      title={d.title}
      onClose={() => done(null)}
      actions={
        <>
          <button type="button" className="btn" onClick={() => done(null)}>
            Cancel
          </button>
          <button type="button" className="btn primary" onClick={() => done(text)}>
            {d.confirmLabel}
          </button>
        </>
      }
    >
      <label className="hue">
        {d.label}
        <input
          className="field"
          type={d.password ? 'password' : 'text'}
          value={text}
          autoFocus
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') done(text)
          }}
        />
      </label>
    </Modal>
  )
}

function ConfirmDialog({ d }: { d: Extract<Pending, { kind: 'confirm' }> }): JSX.Element {
  const done = (v: boolean): void => {
    finish(d.id)
    d.resolve(v)
  }
  return (
    <Modal
      title={d.title}
      onClose={() => done(false)}
      actions={
        <>
          <button type="button" className="btn" onClick={() => done(false)}>
            Cancel
          </button>
          <button type="button" className={d.danger ? 'btn primary danger' : 'btn primary'} autoFocus onClick={() => done(true)}>
            {d.confirmLabel}
          </button>
        </>
      }
    >
      <p>{d.message}</p>
    </Modal>
  )
}

/** Asks a question with several answers (Save / Don't save, Reload / Keep mine / Merge). Resolves with the chosen id, or null when closed. */
export function chooseDialog(opts: { title: string; message: string; choices: Choice[] }): Promise<string | null> {
  return new Promise((resolve) => {
    useDialogs.setState((s) => ({ list: [...s.list, { id: newId('d_'), kind: 'choose', title: opts.title, message: opts.message, choices: opts.choices, resolve }] }))
  })
}

function ChooseDialog({ d }: { d: Extract<Pending, { kind: 'choose' }> }): JSX.Element {
  const done = (v: string | null): void => {
    finish(d.id)
    d.resolve(v)
  }
  const focus = d.choices.find((c) => c.primary)?.id
  return (
    <Modal
      title={d.title}
      onClose={() => done(null)}
      actions={
        <>
          {d.choices.map((c) => (
            <button
              key={c.id}
              type="button"
              className={['btn', c.primary ? 'primary' : '', c.danger ? 'danger' : ''].filter(Boolean).join(' ')}
              autoFocus={c.id === focus}
              data-choice={c.id}
              onClick={() => done(c.id)}
            >
              {c.label}
            </button>
          ))}
        </>
      }
    >
      <p>{d.message}</p>
    </Modal>
  )
}

/** Draws the dialogs promptText, confirmDialog and chooseDialog open. Mounted once by App. */
export function DialogHost(): JSX.Element {
  const list = useDialogs((s) => s.list)
  return (
    <>
      {list.map((d) =>
        d.kind === 'prompt' ? <PromptDialog key={d.id} d={d} /> : d.kind === 'confirm' ? <ConfirmDialog key={d.id} d={d} /> : <ChooseDialog key={d.id} d={d} />
      )}
    </>
  )
}
