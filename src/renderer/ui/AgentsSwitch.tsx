import { Bot } from 'lucide-react'
import type { AgentMode } from '@shared/api'
import { updateSettings, useSettings } from '../store/settings'
import { Chip } from './Chip'

export const AGENT_MODES: { mode: AgentMode; label: string }[] = [
  { mode: 'off', label: 'Off' },
  { mode: 'suggest', label: 'Suggest' },
  { mode: 'edit', label: 'Edit' }
]

export function setAgentMode(mode: AgentMode): void {
  const agents = useSettings.getState().settings.agents
  updateSettings({ agents: { ...agents, mode } })
}

/**
 * The Agents switch in the bottom bar. Off: AI apps can read but not write or comment. Suggest: their edits become
 * suggestions. Edit: their edits are made. Main reads the setting on every call, so a change applies at once.
 */
export function AgentsSwitch(): JSX.Element {
  const mode = useSettings((s) => s.settings.agents.mode)
  return (
    <span className="chip-group" role="group" aria-label="Agents">
      <span className="cap">
        <Bot />
        Agents
      </span>
      {AGENT_MODES.map((m) => (
        <Chip key={m.mode} lit={mode === m.mode} data-agents={m.mode} title={`Agents: ${m.label.toLowerCase()}`} onClick={() => setAgentMode(m.mode)}>
          {m.label}
        </Chip>
      ))}
    </span>
  )
}
