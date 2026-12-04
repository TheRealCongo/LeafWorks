import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { LucideIcon } from 'lucide-react'
import { Check } from 'lucide-react'

export interface MenuItem {
  /** The command's id, shown as data-command. */
  id: string
  label: string
  /** The shortcut, drawn on the right. */
  hint?: string
  /** A second line under the label, in small type: what the choice is. */
  detail?: string
  icon?: LucideIcon
  /** The current choice in a list of choices. */
  checked?: boolean
  /** Why it can't be chosen now. */
  blocked?: string | null
  /** The tooltip (the command's own label when it differs from the one shown). */
  title?: string
  /** A rule above this item. */
  rule?: boolean
  run: () => void
}

/**
 * A small menu at a point: the strip's Turn into list and the editor's right-click menu. Arrow keys move, Enter
 * chooses, Escape closes and gives the focus back to the text. A choice that can't be made is grayed and says why.
 */
export function PopMenu({ at, items, label, onClose }: { at: { x: number; y: number }; items: MenuItem[]; label: string; onClose: (refocus: boolean) => void }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState(at)

  // Keep the menu on screen.
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect()
    if (!r) return
    setPos({ x: Math.max(4, Math.min(at.x, window.innerWidth - r.width - 4)), y: Math.max(4, Math.min(at.y, window.innerHeight - r.height - 4)) })
  }, [at.x, at.y])

  useEffect(() => {
    const buttons = ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')
    ;(buttons && buttons.length ? buttons[0] : ref.current)?.focus()
    const away = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) onClose(false)
    }
    window.addEventListener('mousedown', away, true)
    return () => window.removeEventListener('mousedown', away, true)
  }, [onClose])

  const move = (dir: 1 | -1 | 'first' | 'last'): void => {
    const list = [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? [])]
    if (!list.length) return
    const at = list.indexOf(document.activeElement as HTMLElement)
    const next = dir === 'first' ? 0 : dir === 'last' ? list.length - 1 : (at + dir + list.length) % list.length
    list[next].focus()
  }

  return (
    <div
      ref={ref}
      className="popmenu"
      role="menu"
      aria-label={label}
      tabIndex={-1}
      style={{ left: pos.x, top: pos.y }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onClose(true)
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          move(e.key === 'ArrowDown' ? 1 : -1)
        } else if (e.key === 'Home' || e.key === 'End') {
          e.preventDefault()
          move(e.key === 'Home' ? 'first' : 'last')
        } else if (e.key === 'Tab') {
          e.preventDefault()
          onClose(true)
        }
      }}
    >
      {items.map((it) => (
        <div key={it.id} role="none">
          {it.rule && <div className="rule" role="separator" />}
          <button
            type="button"
            role="menuitem"
            className="item"
            data-command={it.id}
            aria-disabled={it.blocked ? true : undefined}
            aria-checked={it.checked}
            title={it.blocked ? `${it.title ?? it.label}. ${it.blocked}` : (it.title ?? it.label)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (it.blocked) return
              onClose(true)
              it.run()
            }}
          >
            <span className="lead">{it.checked ? <Check /> : it.icon ? <it.icon /> : null}</span>
            <span className="grow">
              {it.label}
              {it.detail && <span className="detail">{it.detail}</span>}
            </span>
            {it.hint && <span className="kbd">{it.hint}</span>}
          </button>
        </div>
      ))}
    </div>
  )
}
