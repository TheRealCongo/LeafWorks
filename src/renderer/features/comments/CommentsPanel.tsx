/**
 * The Comments panel: the threads of the open document by filter, a comment box for each draft, reply, edit, resolve,
 * Copy link, and the Detached list with its re-attach button. It is shown beside the editor (Ctrl+Shift+M) and, with the
 * same content, as Review › Threads.
 */
import { useEffect, useRef, useState } from 'react'
import { Check, Link2, MessageSquarePlus, Pencil, Reply, RotateCcw, Trash, Unlink } from 'lucide-react'
import type { Draft } from '@shared/review/drafts'
import { mentionText, type Mentionable } from '@shared/review/threads'
import type { Comment, Thread } from '@shared/review/sidecar'
import { session, useDocs } from '../../store/documents'
import {
  addComment, copyLink, deleteOwn, dropDraft, me, mentionables, post, reattach, resolve, revealThread, selectThread, startEdit, startReply, typeDraft,
  useReview, visibleThreads, type DocReview, type Filter
} from '../../store/review'
import { Chip } from '../../ui/Chip'
import './comments.css'

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'open', label: 'Open' },
  { id: 'mine', label: 'Mine' },
  { id: 'mentions', label: 'Mentions' },
  { id: 'agents', label: 'Agents' },
  { id: 'resolved', label: 'Resolved' }
]

function ago(iso: string, now = Date.now()): string {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ''
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 45) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  return d < 7 ? `${d} d ago` : new Date(t).toLocaleDateString()
}

/** A comment's text with the @mentions marked. */
function Words({ text, known }: { text: string; known: Mentionable[] }): JSX.Element {
  const names = new Set(known.map((k) => k.name.toLowerCase()))
  const parts = text.split(/(@"[^"]+"|@[A-Za-z0-9_-]+)/g)
  return (
    <>
      {parts.map((p, i) => (p.startsWith('@') && names.has(p.replace(/^@"?|"$/g, '').toLowerCase()) ? <span key={i} className="mention">{p}</span> : p))}
    </>
  )
}

/** The text box of a draft with the @mention list under it. */
function DraftBox({ docId, draft, label, autoFocus }: { docId: string; draft: Draft; label: string; autoFocus: boolean }): JSX.Element {
  const box = useRef<HTMLTextAreaElement>(null)
  const [caret, setCaret] = useState(0)
  const [pick, setPick] = useState(0)
  const known = mentionables(docId)
  useEffect(() => {
    if (autoFocus) box.current?.focus()
  }, [autoFocus])

  const before = draft.text.slice(0, caret)
  const m = /(^|[\s(])@([A-Za-z0-9_-]*)$/.exec(before)
  const offered = m ? known.filter((k) => k.name.toLowerCase().startsWith(m[2].toLowerCase()) && !draft.text.toLowerCase().includes(mentionText(k.name).toLowerCase())).slice(0, 6) : []
  const take = (k: Mentionable): void => {
    if (!m) return
    const start = before.length - m[2].length - 1
    const next = `${draft.text.slice(0, start)}${mentionText(k.name)} ${draft.text.slice(caret)}`
    typeDraft(docId, draft.id, next)
    const at = start + mentionText(k.name).length + 1
    requestAnimationFrame(() => {
      box.current?.focus()
      box.current?.setSelectionRange(at, at)
      setCaret(at)
    })
  }

  return (
    <div className="draft" data-draft={draft.kind}>
      <textarea
        ref={box}
        className="field"
        aria-label={label}
        placeholder={label}
        rows={3}
        value={draft.text}
        onChange={(e) => {
          typeDraft(docId, draft.id, e.target.value)
          setCaret(e.target.selectionStart)
          setPick(0)
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onKeyDown={(e) => {
          if (offered.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault()
            setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : offered.length - 1)) % offered.length)
          } else if (offered.length && (e.key === 'Enter' || e.key === 'Tab') && !e.ctrlKey) {
            e.preventDefault()
            take(offered[pick % offered.length])
          } else if (e.key === 'Enter' && e.ctrlKey) {
            e.preventDefault()
            post(docId, draft.id)
          }
        }}
      />
      {offered.length > 0 && (
        <ul className="mentions" role="listbox" aria-label="People to mention">
          {offered.map((k, i) => (
            <li key={k.id} role="option" aria-selected={i === pick % offered.length} data-mention={k.name} className={i === pick % offered.length ? 'lit' : ''} onMouseDown={(e) => (e.preventDefault(), take(k))}>
              @{k.name}
              {k.kind === 'agent' && <span className="cap">agent</span>}
            </li>
          ))}
        </ul>
      )}
      <div className="acts">
        <button type="button" className="btn sm primary" data-post disabled={!draft.text.trim()} title="Post (Ctrl+Enter)" onClick={() => post(docId, draft.id)}>
          {draft.kind === 'edit' ? 'Save' : 'Post'}
        </button>
        <button type="button" className="btn sm" data-discard onClick={() => dropDraft(docId, draft.id)}>
          Discard
        </button>
        <span className="hint">Ctrl+Enter posts. Nothing is saved until you post.</span>
      </div>
    </div>
  )
}

function CommentView({ docId, t, c, r, focusDraft }: { docId: string; t: Thread; c: Comment; r: DocReview; focusDraft: string | null }): JSX.Element {
  const mine = c.author.id === me().id
  const editing = r.drafts.find((d) => d.kind === 'edit' && d.commentId === c.id)
  return (
    <li className="comment" data-comment={c.id} data-author={c.author.name}>
      <div className="who">
        <span className="dot" style={{ background: c.author.color }} aria-hidden />
        <span className="name">{c.author.name}</span>
        {c.author.kind === 'agent' && <span className="cap">agent</span>}
        <span className="when" title={c.createdAt}>
          {ago(c.createdAt)}
          {c.editedAt ? ', edited' : ''}
        </span>
        {mine && !editing && (
          <span className="own">
            <button type="button" className="iconbtn" aria-label="Edit comment" title="Edit" data-edit onClick={() => startEdit(docId, t.id, c.id)}>
              <Pencil />
            </button>
            <button type="button" className="iconbtn" aria-label="Delete comment" title="Delete" data-delete onClick={() => deleteOwn(docId, t.id, c.id)}>
              <Trash />
            </button>
          </span>
        )}
      </div>
      {editing ? <DraftBox docId={docId} draft={editing} label="Edit the comment" autoFocus={focusDraft === editing.id} /> : <p className="text"><Words text={c.text} known={mentionables(docId)} /></p>}
    </li>
  )
}

function ThreadCard({ docId, t, r, detached, selected, focusDraft }: { docId: string; t: Thread; r: DocReview; detached: boolean; selected: boolean; focusDraft: string | null }): JSX.Element {
  const reply = r.drafts.find((d) => d.kind === 'reply' && d.threadId === t.id)
  const quote = 'document' in t.anchor ? 'The whole document' : t.anchor.quote
  const label = 'document' in t.anchor ? undefined : t.anchor.label
  return (
    <li className={['thread', selected ? 'selected' : '', t.resolved ? 'resolved' : '', detached ? 'detached' : ''].filter(Boolean).join(' ')} data-thread-card={t.id} data-detached={detached || undefined}>
      <button type="button" className="quote" data-go onClick={() => (detached ? selectThread(t.id) : revealThread(t.id))} title={detached ? 'The words this comment was about are gone' : 'Go to these words'}>
        <span className="q">{quote.length > 140 ? `${quote.slice(0, 137)}...` : quote}</span>
        {label && <span className="cap">{label}</span>}
      </button>
      <ul className="comments">
        {t.comments
          .filter((c) => !c.deleted)
          .map((c) => (
            <CommentView key={c.id} docId={docId} t={t} c={c} r={r} focusDraft={focusDraft} />
          ))}
      </ul>
      {t.resolved && (
        <p className="resolved-by">
          Resolved by {t.resolved.by.name}, {ago(t.resolved.at)}
        </p>
      )}
      {reply && <DraftBox docId={docId} draft={reply} label="Reply" autoFocus={focusDraft === reply.id} />}
      <div className="acts">
        {!reply && !t.resolved && (
          <button type="button" className="btn sm" data-reply onClick={() => startReply(docId, t.id)}>
            <Reply />
            Reply
          </button>
        )}
        <button type="button" className="btn sm" data-resolve={t.resolved ? 'reopen' : 'resolve'} onClick={() => resolve(docId, t.id, !t.resolved)}>
          {t.resolved ? <RotateCcw /> : <Check />}
          {t.resolved ? 'Reopen' : 'Resolve'}
        </button>
        <button type="button" className="btn sm" data-copy-link onClick={() => void copyLink(docId, t.id)}>
          <Link2 />
          Copy link
        </button>
        {detached && (
          <button type="button" className="btn sm" data-reattach title="Select the new words in the document, then attach" onClick={() => reattach(docId, t.id)}>
            <Unlink />
            Attach to selection
          </button>
        )}
      </div>
    </li>
  )
}

export function CommentsPanel(): JSX.Element {
  const docId = useDocs((s) => s.focused)
  const r = useReview((s) => (docId ? s.docs[docId] : undefined))
  const filter = useReview((s) => s.filter)
  const selected = useReview((s) => s.selected)
  const focusDraft = useReview((s) => s.focusDraft)
  if (!docId || !r) return <p className="hint comments-empty">Open a document to see its comments.</p>
  const mineId = me().id
  const { shown, detached, counts } = visibleThreads(r, filter, mineId)
  const byId = new Map(r.threads.map((t) => [t.id, t]))
  const newDrafts = r.drafts.filter((d) => d.kind === 'thread')
  const canComment = !!session(docId)

  return (
    <div className="comments-panel" data-comments-panel>
      <div className="filters" role="toolbar" aria-label="Show comments">
        {FILTERS.map((f) => (
          <Chip key={f.id} lit={filter === f.id} data-filter={f.id} onClick={() => useReview.setState({ filter: f.id })}>
            {f.label}
            <span className="n">{counts[f.id]}</span>
          </Chip>
        ))}
        <button type="button" className="iconbtn" data-add-comment aria-label="Add a comment" title="Add a comment on the selected words (Ctrl+Alt+M)" disabled={!canComment} onClick={() => addComment()}>
          <MessageSquarePlus />
        </button>
      </div>
      <ul className="threads">
        {newDrafts.map((d) => (
          <li key={d.id} className="thread new" data-thread-card="draft">
            <p className="quote-new">
              <span className="q">{'anchor' in d && 'quote' in d.anchor ? d.anchor.quote.slice(0, 140) : 'The whole document'}</span>
              {'anchor' in d && 'quote' in d.anchor && d.anchor.label && <span className="cap">{d.anchor.label}</span>}
            </p>
            <DraftBox docId={docId} draft={d} label="Write a comment" autoFocus={focusDraft === d.id} />
          </li>
        ))}
        {shown.map((id) => (
          <ThreadCard key={id} docId={docId} t={byId.get(id)!} r={r} detached={false} selected={selected === id} focusDraft={focusDraft} />
        ))}
        {detached.length > 0 && (
          <li className="detached-head" data-detached-head>
            <span className="cap">Detached</span>
            <span className="hint">The words these comments were about are gone from the document.</span>
          </li>
        )}
        {detached.map((id) => (
          <ThreadCard key={id} docId={docId} t={byId.get(id)!} r={r} detached selected={selected === id} focusDraft={focusDraft} />
        ))}
      </ul>
      {!newDrafts.length && !shown.length && !detached.length && (
        <p className="hint comments-empty">{filter === 'resolved' ? 'No resolved comments.' : 'No comments here. Select some words and press Ctrl+Alt+M to add one.'}</p>
      )}
    </div>
  )
}
