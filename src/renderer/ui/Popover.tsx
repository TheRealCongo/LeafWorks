import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'

export interface PopoverProps {
  /** The button the popover hangs from. It stays out of "click outside". */
  anchor: RefObject<HTMLElement | null>
  label: string
  onClose: () => void
  children: ReactNode
}

/**
 * A small panel under a button, for a quick look (the WORDS counts, the open documents). It is not a dialog: nothing
 * is dimmed and the page stays usable. Escape, a click anywhere else, or choosing something closes it, and the focus
 * goes back to the button.
 */
export function Popover({ anchor, label, onClose, children }: PopoverProps): JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)

  useLayoutEffect(() => {
    const a = anchor.current?.getBoundingClientRect()
    const w = box.current?.offsetWidth ?? 240
    if (!a) return
    setAt({ left: Math.max(8, Math.min(a.left, window.innerWidth - w - 8)), top: a.bottom + 4 })
  }, [anchor])

  useEffect(() => {
    box.current?.focus({ preventScroll: true })
    const a = anchor.current
    const away = (e: MouseEvent): void => {
      if (e.target instanceof Node && (box.current?.contains(e.target) || a?.contains(e.target))) return
      close.current()
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close.current()
      a?.focus()
    }
    window.addEventListener('mousedown', away, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('mousedown', away, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [anchor])

  return (
    <div ref={box} className="popover" role="group" aria-label={label} tabIndex={-1} style={at ? { left: at.left, top: at.top } : { visibility: 'hidden' }}>
      {children}
    </div>
  )
}
