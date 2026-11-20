// Who an agent is in a document: the name of the AI app that called, with the owner's name, as a comment or
// suggestion author (the same shape as Planner's).
import type { Author } from '../review/sidecar'

const COLORS: Record<string, string> = { claude: '#d97757', codex: '#10a37f', cursor: '#7a8cff', hermes: '#b18cff' }

/** "Claude Code" becomes {id: 'agent:claude', name: "Claude Code (Sam's agent)"}. */
export function agentAuthor(client: string, owner = ''): Author {
  const name = client.trim() || 'Agent'
  const key = name.toLowerCase().split(/[\s-]/)[0] || 'agent'
  return { id: `agent:${key}`, name: owner ? `${name} (${owner}'s agent)` : name, color: COLORS[key] ?? '#8a94a6', kind: 'agent' }
}

/** The person using Press, as the author of a decision on a suggestion. */
export function personAuthor(profile: { clientId: string; name: string; color: string }): Author {
  return { id: profile.clientId || 'me', name: profile.name || 'Me', color: profile.color, kind: 'person' }
}
