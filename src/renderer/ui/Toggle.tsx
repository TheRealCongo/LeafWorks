export interface ToggleProps {
  label: string
  on: boolean
  onChange: (on: boolean) => void
  disabled?: boolean
}

/** Studio's on/off row: the label on the left, ON or OFF on the right. */
export function Toggle({ label, on, onChange, disabled }: ToggleProps): JSX.Element {
  return (
    <button type="button" className={on ? 'toggle on' : 'toggle'} role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}>
      <span>{label}</span>
      <span className="state">{on ? 'On' : 'Off'}</span>
    </button>
  )
}
