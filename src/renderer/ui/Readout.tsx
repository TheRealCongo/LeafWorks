import { useRef, useState } from 'react'
import type { ReadoutDef } from './registry'
import { Popover } from './Popover'

/**
 * A top-bar readout: a small caption over a value. Values are drawn in Spline Sans Mono. A readout with an `onClick` or a
 * `Popover` is a button: it acts when clicked, or shows its panel under it.
 */
export function Readout({ def }: { def: ReadoutDef }): JSX.Element {
  const v = def.useValue()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  const { text, tone, title } = typeof v === 'string' ? { text: v, tone: undefined, title: undefined } : v
  const cls = ['val', def.mono ? 'mono' : '', tone ?? ''].filter(Boolean).join(' ')
  const body = (
    <>
      <span className="cap">{def.label}</span>
      <span className={cls} title={title ?? (def.onClick || def.Popover ? undefined : text)}>
        {text}
      </span>
    </>
  )
  if (!def.onClick && !def.Popover) {
    return (
      <div className="readout" data-readout={def.id}>
        {body}
      </div>
    )
  }
  return (
    <div className="readout-slot">
      <button
        ref={ref}
        type="button"
        className={open ? 'readout act lit' : 'readout act'}
        data-readout={def.id}
        title={def.action}
        aria-haspopup={def.Popover ? 'true' : undefined}
        aria-expanded={def.Popover ? open : undefined}
        onClick={() => (def.Popover ? setOpen((o) => !o) : def.onClick?.())}
      >
        {body}
      </button>
      {open && def.Popover && (
        <Popover anchor={ref} label={def.action ?? def.label} onClose={() => setOpen(false)}>
          <def.Popover close={() => setOpen(false)} />
        </Popover>
      )}
    </div>
  )
}
