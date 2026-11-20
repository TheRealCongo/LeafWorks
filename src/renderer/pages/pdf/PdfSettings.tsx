// Settings › PDF.
import { updateSettings, useSettings } from '../../store/settings'
import { Toggle } from '../../ui/Toggle'

export function PdfSettingsTab(): JSX.Element {
  const pdf = useSettings((s) => s.settings.pdf)
  const keysOn = pdf.toolKeys !== false
  return (
    <div className="stack">
      <Toggle
        label="Single-letter tool keys in the PDF viewer (H, N, T, D, S, R)"
        on={keysOn}
        onChange={(on) => {
          const { toolKeys: _old, ...rest } = pdf
          void _old
          updateSettings({ pdf: on ? rest : { ...rest, toolKeys: false } })
        }}
      />
      <p className="hint">Turn these off if a screen reader reads the letters as commands. Tools stay available from the Tools pane and Ctrl+K.</p>
    </div>
  )
}
