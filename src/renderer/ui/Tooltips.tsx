import { useEffect, useState } from 'react'
import { commandAvailable, keysText, useRegistry } from './registry'

/** How long the pointer rests on a command before its tooltip shows. Keyboard focus shows it at once. */
export const TOOLTIP_DELAY_MS = 500

/** The elements that get a tooltip: anything marked with the command it runs. */
export const COMMAND_SELECTOR = '[data-command], [data-file-action]'

/** Buttons that name their command with `data-file-action` instead of `data-command` (the bottom bar's NEW, OPEN and EXPORT). */
const ACTION_COMMANDS: Record<string, string> = { new: 'file.new', open: 'file.open', export: 'proof.export' }

export function commandIdOf(el: HTMLElement): string | null {
  return el.dataset.command ?? ACTION_COMMANDS[el.dataset.fileAction ?? ''] ?? null
}

interface Tip {
  el: HTMLElement
  label: string
  keys: string
  /** What it does, in plain words, when the element says (`data-what`). */
  what: string
  /** Set when the control is disabled: why. */
  why: string
  left: number
  top: number
  above: boolean
}

function isDisabled(el: HTMLElement): boolean {
  return el.matches(':disabled, [aria-disabled="true"]')
}

/**
 * What a tooltip says for an element: the command's label and shortcut, what it does, and why it is disabled when it is.
 * A shortcut only the editor knows (Ctrl+B, Tab) isn't registered, so the element names it in `data-keys`; `data-what`
 * says what the command does, and `data-why` why it can't run at the caret.
 */
export function tipFor(el: HTMLElement): Pick<Tip, 'label' | 'keys' | 'what' | 'why'> {
  const id = commandIdOf(el)
  const c = id ? useRegistry.getState().commands[id] : undefined
  const label = c?.label ?? el.dataset.title ?? el.getAttribute('aria-label') ?? el.textContent?.trim() ?? ''
  let why = ''
  if (isDisabled(el) || (c && !commandAvailable(c))) why = el.dataset.why ?? c?.why ?? 'It is not available right now.'
  return { label, keys: (c ? keysText(c) : '') || el.dataset.keys || '', what: el.dataset.what ?? '', why }
}

function place(el: HTMLElement): Pick<Tip, 'left' | 'top' | 'above'> {
  const r = el.getBoundingClientRect()
  const half = 150
  const left = Math.max(half + 8, Math.min(r.left + r.width / 2, window.innerWidth - half - 8))
  const above = r.bottom + 70 > window.innerHeight
  return { left, top: above ? r.top - 6 : r.bottom + 6, above }
}

/**
 * The shared tooltip for command buttons: the command's label and shortcut, after the pointer has rested on it for
 * 500 ms or at once when the keyboard focuses it. A disabled command says why. It replaces the browser's own `title`
 * tooltip on those elements. Mounted once by App.
 */
export function Tooltips(): JSX.Element | null {
  const [tip, setTip] = useState<Tip | null>(null)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    /** The element the tooltip is showing for, or is waiting to show for. */
    let current: HTMLElement | null = null
    const find = (e: Event): HTMLElement | null => {
      const el = e.target instanceof Element ? e.target.closest<HTMLElement>(COMMAND_SELECTOR) : null
      // The palette lists commands; its rows already show their shortcut.
      return el && !el.closest('.palette') ? el : null
    }
    const hide = (): void => {
      if (timer) clearTimeout(timer)
      timer = null
      current?.removeAttribute('aria-describedby')
      current = null
      setTip(null)
    }
    const show = (el: HTMLElement): void => {
      hide()
      current = el
      el.setAttribute('aria-describedby', 'press-tooltip')
      setTip({ el, ...tipFor(el), ...place(el) })
    }
    const over = (e: MouseEvent): void => {
      const el = find(e)
      if (!el || el === current) return
      // The browser's own tooltip would show beside ours.
      const title = el.getAttribute('title')
      if (title) {
        el.dataset.title = title
        el.removeAttribute('title')
        if (!el.getAttribute('aria-label') && !el.textContent?.trim()) el.setAttribute('aria-label', title)
      }
      hide()
      current = el
      timer = setTimeout(() => show(el), TOOLTIP_DELAY_MS)
    }
    const out = (e: MouseEvent): void => {
      const el = find(e)
      if (el && el === current && !(e.relatedTarget instanceof Node && el.contains(e.relatedTarget))) hide()
    }
    const focus = (e: FocusEvent): void => {
      const el = find(e)
      if (el && el.matches(':focus-visible')) show(el)
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && current) hide()
    }
    document.addEventListener('mouseover', over)
    document.addEventListener('mouseout', out)
    document.addEventListener('mousedown', hide)
    document.addEventListener('focusin', focus)
    document.addEventListener('focusout', hide)
    document.addEventListener('keydown', key)
    window.addEventListener('scroll', hide, true)
    return () => {
      hide()
      document.removeEventListener('mouseover', over)
      document.removeEventListener('mouseout', out)
      document.removeEventListener('mousedown', hide)
      document.removeEventListener('focusin', focus)
      document.removeEventListener('focusout', hide)
      document.removeEventListener('keydown', key)
      window.removeEventListener('scroll', hide, true)
    }
  }, [])

  if (!tip) return null
  return (
    <div id="press-tooltip" className={tip.above ? 'tooltip above' : 'tooltip'} role="tooltip" style={{ left: tip.left, top: tip.top }}>
      <span className="tip-label">{tip.label}</span>
      {tip.keys && <span className="kbd">{tip.keys}</span>}
      {tip.what && <span className="tip-what">{tip.what}</span>}
      {tip.why && <span className="tip-why">{tip.why}</span>}
    </div>
  )
}
