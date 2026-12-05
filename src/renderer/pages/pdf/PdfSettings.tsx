// Settings › PDF.
import { updateSettings, useSettings } from '../../store/settings'
import type { Tool } from '../../store/pdfUi'
import { Toggle } from '../../ui/Toggle'

/** The PDF viewer's single-letter tool keys, in the order its tool bar shows them. The viewer and this tab both read it. */
export const TOOL_KEYS: Record<string, Tool> = { H: 'highlight', N: 'note', T: 'text', E: 'edittext', D: 'ink', S: 'signature', R: 'redact' }

/** The label of the tool-keys switch, naming every key. */
export const toolKeysLabel = (): string => `Single-letter tool keys in the PDF viewer (${Object.keys(TOOL_KEYS).join(', ')})`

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
        label={toolKeysLabel()}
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
