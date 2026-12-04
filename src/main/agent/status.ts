// What Settings › Agents shows: the server, the Agents mode and BaseWorks' connector. Status only: BaseWorks'
// AI APPS page connects AI apps to Press, and Press never writes an AI app's config. No Electron imports.
import type { AgentMode, AgentStatus } from '@shared/api'
import { SERVER_NAME } from '@shared/agent/tools'
import type { SuiteSettings } from '../suite/suiteSettings'

/**
 * What the tab offers for connecting AI apps:
 *   connect       BaseWorks and its connector are both known: a button that opens BaseWorks' AI APPS page
 *   update-suite  the connector is known but BaseWorks' path is not: an older BaseWorks, so say to update it
 *   setup         neither: a setup to copy for an AI app
 */
export type ConnectorState = 'connect' | 'update-suite' | 'setup'

export function connectorState(s: SuiteSettings): ConnectorState {
  if (s.ConnectorPath && s.SuitePath) return 'connect'
  if (s.ConnectorPath) return 'update-suite'
  return 'setup'
}

export interface Snippets {
  json: string
  toml: string
  http: string
}

const toml = (s: string): string => JSON.stringify(s)

/**
 * The setup to copy for an AI app BaseWorks does not know. JSON and TOML run `LeafWorks.exe mcp`, which finds Press
 * by agent.json and starts it when a tool is used. The HTTP one is for apps that call a URL; it holds no key, the
 * token is in agent.json.
 */
export function setupSnippets(exe: string, port: number | null, agentFile: string): Snippets {
  const entry = { command: exe, args: ['mcp'] }
  return {
    json: JSON.stringify({ mcpServers: { [SERVER_NAME]: entry } }, null, 2),
    toml: [`[mcp_servers.${SERVER_NAME}]`, `command = ${toml(exe)}`, 'args = ["mcp"]', 'startup_timeout_sec = 30', 'tool_timeout_sec = 180'].join('\n'),
    http: JSON.stringify(
      {
        mcpServers: {
          [SERVER_NAME]: { type: 'http', url: `http://127.0.0.1:${port ?? 47841}/mcp`, headers: { Authorization: `Bearer <the token in ${agentFile}>` } }
        }
      },
      null,
      2
    )
  }
}

export function agentStatus(o: {
  port: number | null
  mode: AgentMode
  suite: SuiteSettings
  exe: string
  agentFile: string
}): AgentStatus {
  const connector = connectorState(o.suite)
  return {
    server: { listening: o.port !== null, port: o.port, agentFile: o.agentFile },
    mode: o.mode,
    connector,
    suitePath: connector === 'connect' ? (o.suite.SuitePath ?? null) : null,
    // Also with BaseWorks: an AI app it doesn't list connects through `LeafWorks.exe mcp` too (docs/spec/agent-tools.md).
    setup: setupSnippets(o.exe, o.port, o.agentFile)
  }
}
