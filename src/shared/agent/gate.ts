import type { AgentMode } from '../api'
import type { ToolDef } from './tools'

/** What the Agents switch does with a tool call. */
export type GateResult = 'run' | 'suggest' | 'refuse'

/** Shown when a call is refused because Agents is Off. */
export const REFUSED_TEXT =
  'Agents are off in LeafWorks (status bar). Ask the user to switch them to Suggest or Edit.'

/** Shown when `save` is called in Suggest mode. */
export const SAVE_SUGGEST_TEXT = 'In Suggest mode the user decides when to save.'

/** Write tools that only create new files, so they follow the pdf-write row. */
const CREATES_FILES = new Set(['create_document', 'export_pdf'])

/**
 * What the Agents switch does with a call to this tool (docs/spec/agent-tools.md, "The Agents switch"):
 *
 * | Group              | Off     | Suggest               | Edit |
 * | read, pdf-read     | run     | run                   | run  |
 * | review             | refuse  | run                   | run  |
 * | write              | refuse  | suggest               | run  |
 * | pdf-write          | refuse  | run                   | run  |
 *
 * create_document and export_pdf follow the pdf-write row; save is refused in Suggest mode.
 */
export function gate(mode: AgentMode, tool: ToolDef): GateResult {
  switch (tool.group) {
    case 'read':
    case 'pdf-read':
      return 'run'
    case 'review':
      return mode === 'off' ? 'refuse' : 'run'
    case 'pdf-write':
      return mode === 'off' ? 'refuse' : 'run'
    case 'write':
      if (mode === 'off') return 'refuse'
      if (CREATES_FILES.has(tool.name)) return 'run'
      if (tool.name === 'save') return mode === 'suggest' ? 'refuse' : 'run'
      return mode === 'suggest' ? 'suggest' : 'run'
  }
}

/** The error text for a refused call, or null when the call is not refused. */
export function refusalText(mode: AgentMode, tool: ToolDef): string | null {
  if (gate(mode, tool) !== 'refuse') return null
  return mode === 'off' ? REFUSED_TEXT : SAVE_SUGGEST_TEXT
}
