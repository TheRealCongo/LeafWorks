// Settings › PDF.
import { updateSettings, useSettings } from '../../store/settings'
import { Toggle } from '../../ui/Toggle'

/** Turns PDF/A for Export PDF on or off (Settings › PDF and the Export pane share it). */
export function setArchive(on: boolean): void {
  const { archive: _old, ...rest } = useSettings.getState().settings.pdf
  void _old
  updateSettings({ pdf: on ? { ...rest, archive: true } : rest })
}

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
      <Toggle label="Export PDF writes PDF/A (for archiving)" on={pdf.archive === true} onChange={setArchive} />
      <p className="hint">PDF/A-2u keeps a file readable the same way for decades: fonts inside, colours fixed, no outside links. It applies to documents and Word documents.</p>
    </div>
  )
}
