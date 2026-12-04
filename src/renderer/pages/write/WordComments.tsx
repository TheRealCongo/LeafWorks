/**
 * The comments of the Word document in front, beside its page: each thread with the words it is about, who wrote each
 * comment and when, the replies under it, and Resolved ones faded. Click a thread to go to its words; Reply, Resolve and
 * Reopen work as in Word, and Add a comment (Ctrl+Alt+M) comments on the selected words. What is added or changed here
 * is written into the file's own comment parts when it is saved (store/words.ts).
 */
import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { Check, MessageSquare, MessageSquarePlus, Reply, RotateCcw, X } from 'lucide-react'
import { commentQuote, commentRanges, commentThreads, pickComment } from '../../word/comments'
import type { WordComment } from '../../word/docx'
import { addWordComment, focusedWord, replyWordComment, setWordCommentDone, useWords, wordSession } from '../../store/words'
import { notify } from '../../store/notices'

/** Per document: the list hidden by its close button, and the comment being written (new, on a range, or a reply). */
const useCommentUi = create<{ hidden: Record<string, boolean>; draft: { docId: string; kind: 'new'; from: number; to: number } | { docId: string; kind: 'reply'; thread: string } | null }>(() => ({ hidden: {}, draft: null }))

/** Add a comment (Ctrl+Alt+M) on the words selected in the Word document in front. */
export function startWordComment(): void {
  const s = focusedWord()
  if (!s) return
  const { from, to } = s.editor.state.selection
  if (to <= from) {
    notify('warn', 'Select the words the comment is about first.')
    return
  }
  useCommentUi.setState((st) => ({ hidden: { ...st.hidden, [s.id]: false }, draft: { docId: s.id, kind: 'new', from, to } }))
}

/** Word writes a comment's date as local wall-clock time with a "Z" on the end: it is shown as written. */
function when(date: string): string {
  const d = new Date(date.replace(/Z$/i, ''))
  return Number.isNaN(d.getTime()) ? date : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

function One({ c }: { c: WordComment }): JSX.Element {
  return (
    <li className="comment" data-word-comment={c.id}>
      <div className="who">
        <span className="dot" aria-hidden />
        <span className="name">{c.author || 'Unknown'}</span>
        <span className="when">{when(c.date)}</span>
      </div>
      <p className="text">{c.text}</p>
    </li>
  )
}

/** The text box for a new comment or a reply: Post (Ctrl+Enter) or Discard. */
function Draft({ label, onPost }: { label: string; onPost: (text: string) => boolean }): JSX.Element {
  const [text, setText] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => box.current?.focus(), [])
  const post = (): void => {
    if (onPost(text)) useCommentUi.setState({ draft: null })
  }
  return (
    <div className="draft" data-word-draft>
      <textarea ref={box} className="field" aria-label={label} placeholder={label} rows={3} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.ctrlKey && (e.preventDefault(), post())} />
      <div className="acts">
        <button type="button" className="btn sm primary" data-post disabled={!text.trim()} title="Post (Ctrl+Enter)" onClick={post}>
          Post
        </button>
        <button type="button" className="btn sm" data-discard onClick={() => useCommentUi.setState({ draft: null })}>
          Discard
        </button>
      </div>
    </div>
  )
}

export function WordComments({ id }: { id: string }): JSX.Element | null {
  // Drawn again whenever the document's info changes (each edit, a comment added or resolved): quotes follow the text.
  useWords((st) => st.docs.find((d) => d.id === id))
  const hidden = useCommentUi((st) => !!st.hidden[id])
  const draft = useCommentUi((st) => (st.draft?.docId === id ? st.draft : null))
  const [picked, setPicked] = useState<string | null>(null)
  const s = wordSession(id)
  if (!s || hidden || (!s.comments.length && !draft)) return null
  const doc = s.editor.state.doc
  const ranges = commentRanges(doc)
  const threads = commentThreads(s.comments)
  const go = (cid: string): void => {
    setPicked(cid)
    pickComment(s.editor.view, cid)
    const r = ranges.get(cid)
    if (r) s.editor.chain().focus().setTextSelection(r).scrollIntoView().run()
  }
  return (
    <aside className="comments-drawer" data-word-comments aria-label="Comments">
      <div className="drawer-head">
        <span className="cap">Comments</span>
        <span className="hint">{threads.length}</span>
        <button type="button" className="iconbtn" data-word-comment-add aria-label="Add a comment" title="Add a comment on the selected words (Ctrl+Alt+M)" onMouseDown={(e) => e.preventDefault()} onClick={startWordComment}>
          <MessageSquarePlus />
        </button>
        <button type="button" className="iconbtn" aria-label="Hide the comments" title="Hide the comments for this document" onClick={() => (pickComment(s.editor.view, null), useCommentUi.setState((st) => ({ hidden: { ...st.hidden, [id]: true }, draft: null })))}>
          <X />
        </button>
      </div>
      <div className="comments-panel">
        <ul className="threads">
          {draft?.kind === 'new' && (
            <li className="thread new" data-word-thread="draft">
              <p className="quote-new">
                <span className="q">{doc.textBetween(draft.from, Math.min(draft.to, doc.content.size), ' ', ' ').slice(0, 140)}</span>
              </p>
              <Draft label="Write a comment" onPost={(text) => addWordComment(id, text, draft)} />
            </li>
          )}
          {threads.map((t) => {
            const quote = commentQuote(doc, t.first.id)
            const done = t.first.done
            const replying = draft?.kind === 'reply' && draft.thread === t.first.id
            return (
              <li key={t.first.id} className={['thread', picked === t.first.id ? 'selected' : '', done ? 'resolved' : ''].filter(Boolean).join(' ')} data-word-thread={t.first.id}>
                <button type="button" className="quote" data-go onClick={() => go(t.first.id)} title={ranges.has(t.first.id) ? 'Go to these words' : 'The words this comment was about are gone'}>
                  <MessageSquare />
                  <span className="q">{quote ? (quote.length > 140 ? `${quote.slice(0, 137)}...` : quote) : 'Its words are gone'}</span>
                </button>
                <ul className="comments">
                  <One c={t.first} />
                  {t.replies.map((r) => (
                    <One key={r.id} c={r} />
                  ))}
                </ul>
                {done && <p className="resolved-by">Resolved</p>}
                {replying && <Draft label="Reply" onPost={(text) => replyWordComment(id, t.first.id, text)} />}
                <div className="acts">
                  {!replying && !done && ranges.has(t.first.id) && (
                    <button type="button" className="btn sm" data-reply onClick={() => useCommentUi.setState({ draft: { docId: id, kind: 'reply', thread: t.first.id } })}>
                      <Reply />
                      Reply
                    </button>
                  )}
                  <button type="button" className="btn sm" data-resolve={done ? 'reopen' : 'resolve'} onClick={() => setWordCommentDone(id, t.first.id, !done)}>
                    {done ? <RotateCcw /> : <Check />}
                    {done ? 'Reopen' : 'Resolve'}
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      </div>
    </aside>
  )
}
