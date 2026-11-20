import type { InputHTMLAttributes, ReactNode } from 'react'

/** A labelled settings row: the label on the left, the control on the right. */
export function Field({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <label className="row">
      <span>{label}</span>
      {children}
    </label>
  )
}

/** A text box in the Spine look. `num` right-aligns it in Spline Sans Mono. */
export function TextInput({ num, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { num?: boolean }): JSX.Element {
  return <input type="text" className={['field', num ? 'num' : '', className ?? ''].filter(Boolean).join(' ')} {...rest} />
}
