// The Tools pane: five bands of tools, the notes list, the Forms tab and the Redact tab.
import { useEffect, useMemo, useState } from 'react'
import { Check, Reply, RotateCcw, Trash } from 'lucide-react'
import { Pane } from '../../ui/Pane'
import { authorName, removeMarks, transform, usePdfs, type PdfDoc } from '../../store/pdfs'
import { noteThreads, replyToNote, setNoteState, type PdfNote } from '@shared/review/pdfNotes'
import { promptText } from '../../ui/dialogs'
import { setUi, usePdfUi } from '../../store/pdfUi'
import { FormPane } from './FormPane'
import { RedactPane } from './RedactPane'
import { BANDS, TOOLS, runTool, whyNot } from './toolCommands'
import { fileNotes, KIND_LABEL, pendingNotes, type Note } from './notes'
import { useBridge } from './viewerBridge'

// ---------------------------------------------------------------- notes

function NotesList({ d }: { d: PdfDoc }): JSX.Element {
  const bridge = useBridge((s) => s.current)
  const [stored, setStored] = useState<Note[]>([])
  const [sort, setSort] = useState<'page' | 'author' | 'date'>('page')
  const [author, setAuthor] = useState('')
  const [kind, setKind] = useState('')
  const mine = bridge && bridge.id === d.id ? bridge : null

  useEffect(() => {
    setStored([])
    if (!mine) return
    let live = true
    void fileNotes(mine, () => live, (n) => setStored((cur) => [...cur, ...n])).catch(() => undefined)
    return () => {
      live = false
    }
  }, [mine, d.version])

  // Replies and review states are records about a note, not notes of their own: they are folded into the thread.
  const { all, threads } = useMemo(() => {
    const fileNotes = stored.filter((n) => n.ref)
    const asNotes: PdfNote[] = fileNotes.map((n) => ({ id: n.ref as string, page: n.page, kind: n.kind, author: n.author, text: n.text, date: n.date, quote: '', replyTo: n.replyTo ?? null, state: null, rect: null }))
    const states = new Map<string, string>()
    for (const n of [...fileNotes].sort((a, b) => a.date.localeCompare(b.date))) if (n.state && n.replyTo) states.set(n.replyTo, n.state)
    const records = new Set(fileNotes.filter((n) => n.state && n.replyTo).map((n) => n.ref))
    const list = asNotes.filter((n) => !records.has(n.id)).map((n) => ({ ...n, state: states.get(n.id) ?? null }))
    const byRef = new Map(fileNotes.map((n) => [n.ref, n]))
    const threads = noteThreads(list).map((t) => ({ ...t, note: byRef.get(t.note.id) as Note, replies: t.replies.map((r) => byRef.get(r.id) as Note) }))
    const plain = stored.filter((n) => !n.ref)
    const roots = [...threads.map((t) => t.note), ...plain, ...pendingNotes(d.pending)]
    return { all: roots, threads: new Map(threads.map((t) => [t.note.key, t])) }
  }, [stored, d.pending])

  const reply = async (n: Note): Promise<void> => {
    if (!n.ref) return
    const text = await promptText('Reply to the note', `Your reply to ${n.author || 'the note'}`, '', { confirmLabel: 'Reply' })
    if (text === null || !text.trim()) return
    await transform(d.id, 'Reply', (bytes) => replyToNote(bytes, n.ref as string, text, authorName()), { cancellable: false })
  }
  const resolve = async (n: Note, done: boolean): Promise<void> => {
    if (!n.ref) return
    await transform(d.id, done ? 'Resolve note' : 'Reopen note', (bytes) => setNoteState(bytes, n.ref as string, done, authorName()), { cancellable: false })
  }
  const authors = [...new Set(all.map((n) => n.author).filter(Boolean))].sort()
  const kinds = [...new Set(all.map((n) => KIND_LABEL[n.kind] ?? n.kind))].sort()
  const shown = all
    .filter((n) => (!author || n.author === author) && (!kind || (KIND_LABEL[n.kind] ?? n.kind) === kind))
    .sort((a, b) => (sort === 'author' ? a.author.localeCompare(b.author) || a.page - b.page : sort === 'date' ? a.date.localeCompare(b.date) : a.page - b.page))

  return (
    <div className="tools-tab" data-notes-tab>
      <div className="row">
        <select className="field" aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
          <option value="page">Sort by page</option>
          <option value="author">Sort by author</option>
          <option value="date">Sort by date</option>
        </select>
        <select className="field" aria-label="Author" value={author} onChange={(e) => setAuthor(e.target.value)}>
          <option value="">Any author</option>
          {authors.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        <select className="field" aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">Any kind</option>
          {kinds.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
      </div>
      {shown.length === 0 ? (
        <p className="hint">{all.length === 0 ? 'No notes or markup in this PDF yet.' : 'Nothing matches the filter.'}</p>
      ) : (
        <ul className="mark-list" data-notes-list>
          {shown.map((n) => {
            const t = threads.get(n.key)
            return (
              <li key={n.key} data-note-kind={n.kind} data-note-ref={n.ref} data-note-state={t?.resolved ? 'resolved' : n.ref ? 'open' : undefined}>
                <button type="button" className="go" onClick={() => mine && (mine.viewer.currentPageNumber = n.page)}>
                  <span className="num">p. {n.page}</span>
                  <span className="who">{n.author || 'Unknown'}</span>
                  <span className="cap">{KIND_LABEL[n.kind] ?? n.kind}</span>
                  {t?.resolved && <span className="cap resolved">Resolved</span>}
                  {n.text && <span className="body">{n.text}</span>}
                </button>
                {n.markId && (
                  <button type="button" className="iconbtn" aria-label="Remove" title="Remove" onClick={() => removeMarks(d.id, [n.markId as string])}>
                    <Trash />
                  </button>
                )}
                {n.ref && !d.locked && (
                  <span className="note-acts">
                    <button type="button" className="iconbtn" data-note-reply aria-label="Reply" title="Reply to this note" onClick={() => void reply(n)}>
                      <Reply />
                    </button>
                    <button type="button" className="iconbtn" data-note-resolve={t?.resolved ? 'reopen' : 'resolve'} aria-label={t?.resolved ? 'Reopen' : 'Resolve'} title={t?.resolved ? 'Reopen this note' : 'Resolve this note'} onClick={() => void resolve(n, !t?.resolved)}>
                      {t?.resolved ? <RotateCcw /> : <Check />}
                    </button>
                  </span>
                )}
                {t && t.replies.length > 0 && (
                  <ul className="replies" data-note-replies>
                    {t.replies.map((r) => (
                      <li key={r.key} data-note-reply-of={n.ref}>
                        <button type="button" className="go" onClick={() => mine && (mine.viewer.currentPageNumber = r.page)}>
                          <span className="who">{r.author || 'Unknown'}</span>
                          <span className="body">{r.text}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <div className="row">
        <button type="button" className="btn sm" data-summarize-notes onClick={() => runTool('summarize-notes')}>
          Summarize notes
        </button>
        <button type="button" className="btn sm" data-import-notes onClick={() => runTool('import-notes')}>
          Import notes from copies
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- the bands

function Bands({ d }: { d: PdfDoc | undefined }): JSX.Element {
  return (
    <div className="tools-tab" data-tools-bands>
      {BANDS.map((band) => (
        <section key={band} className="band" data-band={band}>
          <div className="band-title">{band}</div>
          <div className="tool-grid">
            {TOOLS.filter((t) => t.band === band).map((t) => {
              const why = whyNot(t, d)
              return (
                <button key={t.id} type="button" className="tool" data-tool-id={t.id} disabled={!!why} title={why ?? t.label} onClick={() => runTool(t.id)}>
                  <t.icon />
                  <span>{t.label}</span>
                </button>
              )
            })}
          </div>
        </section>
      ))}
    </div>
  )
}

export function ToolsPane(): JSX.Element {
  const focused = usePdfs((s) => s.focused)
  const d = usePdfs((s) => s.docs.find((x) => x.id === focused))
  const tab = usePdfUi((s) => s.toolsTab)
  const tabs: { id: typeof tab; label: string }[] = [
    { id: 'tools', label: 'Tools' },
    { id: 'notes', label: 'Notes' },
    { id: 'forms', label: 'Forms' },
    { id: 'redact', label: 'Redact' }
  ]
  const active = d ? tab : 'tools'
  return (
    <Pane id="tools" title="Tools">
      <div className="ptabs" role="tablist" aria-label="Tools pane">
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={active === t.id} disabled={!d && t.id !== 'tools'} className={active === t.id ? 'tab lit' : 'tab'} data-tools-tab={t.id} onClick={() => setUi({ toolsTab: t.id })}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="tools-scroll">
        {active === 'tools' && <Bands d={d} />}
        {d && active === 'notes' && <NotesList d={d} />}
        {d && active === 'forms' && <FormPane d={d} />}
        {d && active === 'redact' && <RedactPane d={d} />}
      </div>
    </Pane>
  )
}
