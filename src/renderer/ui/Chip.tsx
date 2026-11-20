import type { ButtonHTMLAttributes, ReactNode } from 'react'

export interface ChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  lit?: boolean
  icon?: ReactNode
}

/** A small toggle button; `lit` when it's the current choice. */
export function Chip({ lit, icon, children, className, ...rest }: ChipProps): JSX.Element {
  return (
    <button type="button" className={['chip', lit ? 'lit' : '', className ?? ''].filter(Boolean).join(' ')} aria-pressed={lit} {...rest}>
      {icon}
      {children}
    </button>
  )
}
