// A new comment that mentions @claude or @codex starts an Agent panel run. The run uses the runner chosen in the Agent panel and reaches Press through its own server, so the Agents
// switch applies as to any other call: with Agents off nothing is started, because the reply would be refused.
import { mentionedAgents } from '@shared/review/threads'
import { mentionPrompt } from '@shared/review/mentionPrompt'
import { useAgentDock } from '../agent/AgentPanel'
import { startRun } from '../agent/runs'
import { info, session } from '../../store/documents'
import { notify } from '../../store/notices'
import { onCommentPosted, reviewOf, writeThreadsNow, type PostedComment } from '../../store/review'
import { useSettings } from '../../store/settings'

async function runForComment(p: PostedComment): Promise<void> {
  const thread = reviewOf(p.docId)?.threads.find((t) => t.id === p.threadId)
  const comment = thread?.comments.find((c) => c.id === p.commentId)
  if (!thread || !comment) return
  const agents = mentionedAgents(comment)
  if (!agents.length) return
  if (useSettings.getState().settings.agents.mode === 'off') {
    notify('info', `Agents are off, so ${agents.map((a) => `@${a}`).join(' and ')} cannot answer. Switch them to Suggest or Edit in the status bar, then ask again.`)
    return
  }
  if (!session(p.docId)?.path) {
    notify('info', 'Save the document first: an agent answers in the comment file beside it.')
    return
  }
  // The agent reads the thread from the file, so the comment has to be written before the run starts.
  await writeThreadsNow(p.docId)
  useAgentDock.setState({ open: true })
  await startRun(
    mentionPrompt({
      agents,
      docName: info(p.docId)?.name ?? 'the document',
      docId: p.docId,
      threadId: thread.id,
      author: comment.author.name,
      text: comment.text,
      anchor: thread.anchor
    })
  )
}

export function installMentionRuns(): void {
  onCommentPosted((p) => void runForComment(p))
}
