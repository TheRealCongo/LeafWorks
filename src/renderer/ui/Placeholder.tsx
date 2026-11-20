import type { ComponentType } from 'react'
import { Pane } from './Pane'
import type { IconProps, PaneDef } from './registry'

/** A pane body that says what will be there. */
export function Placeholder({ icon: Icon, text }: { icon?: ComponentType<IconProps>; text: string }): JSX.Element {
  return (
    <div className="placeholder">
      {Icon && <Icon />}
      <p>{text}</p>
    </div>
  )
}

/** A pane with its real name and a placeholder body, for the milestone that fills it to replace (same page and id). */
export function placeholderPane(p: {
  page: string
  id: string
  label: string
  order: number
  width?: number
  icon?: ComponentType<IconProps>
  text: string
}): PaneDef {
  function PlaceholderPane(): JSX.Element {
    return (
      <Pane id={p.id} title={p.label}>
        <Placeholder icon={p.icon} text={p.text} />
      </Pane>
    )
  }
  return { page: p.page, id: p.id, label: p.label, order: p.order, width: p.width, defaultVisible: true, Component: PlaceholderPane }
}
