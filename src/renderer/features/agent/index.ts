// Agents in the window: the bridge that runs main's tool calls on open documents, the Agent panel (Ctrl+J) and
// Settings › Agents (status only).
import './agent.css'
import { registerCommand, registerSettingsTab } from '../../ui/registry'
import { AgentsTab } from './AgentsTab'
import { toggleAgentPanel } from './AgentPanel'
import { registerAgentBridge } from './executor'
import { wireRuns } from './runs'

export function registerAgents(): void {
  registerSettingsTab({ id: 'agents', label: 'Agents', order: 30, Component: AgentsTab })
  registerCommand({ id: 'agent.panel', label: 'Agent: ask Claude Code, Codex or another agent', keys: 'Ctrl+J', run: toggleAgentPanel })
  registerCommand({ id: 'agent.settings', label: 'Agents: server and AI apps', run: () => void import('../../ui/SettingsPopup').then((m) => m.openSettings('agents')) })
  wireRuns()
  registerAgentBridge()
}
