// What an Agent panel run is told when a comment mentions an agent: the
// comment, the words it is about with their label, and where to answer. The answer is the reply tool, which posts as the
// agent's author, so it shows up in the thread like any other comment.
import type { QuoteAnchor } from './sidecar'

export interface MentionInput {
  /** The agents the comment names, such as ['claude']. */
  agents: string[]
  docName: string
  /** The id get_context lists for the open document: the reply tool's `doc`. */
  docId: string
  threadId: string
  author: string
  text: string
  anchor: QuoteAnchor | { document: true }
}

const MAX_QUOTE = 600

export function mentionPrompt(i: MentionInput): string {
  const names = i.agents.map((a) => `@${a}`).join(' and ')
  const quote = 'document' in i.anchor ? null : i.anchor.quote.length > MAX_QUOTE ? `${i.anchor.quote.slice(0, MAX_QUOTE - 3)}...` : i.anchor.quote
  const label = 'document' in i.anchor ? '' : (i.anchor.label ?? '')
  return [
    `${i.author} mentioned ${names} in a comment on ${i.docName}.`,
    `The comment: ${i.text}`,
    quote === null ? 'The comment is about the whole document.' : `The words it is about${label ? ` (paragraph ${label})` : ''}: "${quote}"`,
    `The document is ${i.docId} and the thread is ${i.threadId}.`,
    `Reply in this thread with reply() (doc "${i.docId}", thread "${i.threadId}"). Answer the comment in a sentence or two, and change the document only if the comment asks you to.`
  ].join('\n')
}
