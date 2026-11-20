// Small pieces the Tools dialogs share.
import type { ReactNode } from 'react'
import { Terminal } from 'lucide-react'
import { PdfError } from '@shared/pdf/errors'
import { notify } from '../../../store/notices'
import { pdfDoc, type PdfDoc } from '../../../store/pdfs'

export function Row({ label, children, hint }: { label: string; children: ReactNode; hint?: string }): JSX.Element {
  return (
    <label className="hue dlg-row">
      <span>{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  )
}

/**
 * "Copy command": puts the `LeafWorks.exe pdf ...` line that does what the dialog is set up to do on the
 * clipboard, to run on other files or in a script (#84). `line` is read when the button is pressed.
 */
export function CopyCommand({ line }: { line: () => string | Promise<string> }): JSX.Element {
  const copy = async (): Promise<void> => {
    try {
      await window.press.pdf.copyText(await line())
      notify('ok', 'Command copied. Paste it into a terminal to run it on other files.')
    } catch (e) {
      reportError('LeafWorks could not copy the command', e)
    }
  }
  return (
    <button type="button" className="btn copy-command" data-copy-command title="Copy the command line that does this" onClick={() => void copy()}>
      <Terminal />
      Copy command
    </button>
  )
}

/** The PDF a dialog works on; closes the dialog's content when it has gone. */
export function docOf(id: string): PdfDoc | undefined {
  return pdfDoc(id)
}

/** The file name without `.pdf`. */
export const baseName = (name: string): string => name.replace(/\.pdf$/i, '')

/** Says what went wrong, in the words of the error when it is one of ours. */
export function reportError(what: string, e: unknown): void {
  const text = e instanceof PdfError ? e.message : e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)
  notify('error', `${what}: ${text}`)
}

/**
 * In a test run a test can set `globalThis.__pressPdfDelayMs` to make the long PDF jobs (merge, split, extract, redact)
 * take that long, so the progress chip and Cancel can be checked. It does nothing in a normal run.
 */
export async function testDelay(signal: AbortSignal): Promise<void> {
  const g = globalThis as unknown as { __pressTest?: boolean; __pressPdfDelayMs?: number }
  if (!g.__pressTest || !g.__pressPdfDelayMs) return
  const end = Date.now() + g.__pressPdfDelayMs
  while (Date.now() < end && !signal.aborted) await new Promise((r) => setTimeout(r, 50))
}

/** `1-3, 5` as typed, with stray spaces taken out. */
export const cleanRange = (s: string): string => s.replace(/\s+/g, '').replace(/;/g, ',')
