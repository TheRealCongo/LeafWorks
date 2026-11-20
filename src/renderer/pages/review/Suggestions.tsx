// Review › Suggestions: the open document's suggestions, with Accept and Reject one at a time, Accept all shown and
// Reject all shown for everyone, one author or one agent run, and the markup switch for the editor (#40). Accepting
// applies the stored Markdown through the same ops as any other edit, so it is one undo step.
import { Check, Link2, X } from 'lucide-react'
import type { Suggestion } from '@shared/review/sidecar'
import { matchesFilter, type SuggestionFilter } from '@shared/review/suggestions'
import { info, useDocs } from '../../store/documents'
import {
  KIND_LABEL, accept, acceptAll, attachToSelection, reject, rejectAll, setFilter, setMarkup, useSuggestions, type Markup
} from '../../store/suggestions'
import { Chip } from '../../ui/Chip'
import { Pane } from '../../ui/Pane'
import { Placeholder } from '../../ui/Placeholder'

const MARKUP: { id: Markup; label: string; title: string }[] = [
  { id: 'all', label: 'All', title: 'Show added words underlined and removed words struck through' },
  { id: 'simple', label: 'Simple', title: 'Show the text as if accepted, with a bar in the margin beside each change' },
  { id: 'none', label: 'None', title: 'Show the text as if every suggestion were accepted' },
  { id: 'original', label: 'Original', title: 'Show the text without the suggestions, as if rejected' }
]

const EMPTY: never[] = []
const time = (iso: string): string => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const short = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n - 3)}...` : t)

const filterKey = (f: SuggestionFilter): string => (f.by === 'all' ? 'all' : `${f.by}:${f.id}`)
function parseFilter(v: string): SuggestionFilter {
  if (v.startsWith('author:')) return { by: 'author', id: v.slice(7) }
  if (v.startsWith('run:')) return { by: 'run', id: v.slice(4) }
  return { by: 'all' }
}

/** The authors and agent runs in the list, for the filter. */
function choices(list: Suggestion[]): { value: string; label: string }[] {
  const authors = new Map<string, string>()
  const runs = new Map<string, string>()
  for (const s of list) {
    authors.set(s.author.id, s.author.name)
    if (s.runId && !runs.has(s.runId)) runs.set(s.runId, `Run of ${time(s.createdAt)} by ${s.author.name}`)
  }
  return [
    { value: 'all', label: 'Everyone' },
    ...[...authors].map(([id, name]) => ({ value: `author:${id}`, label: name })),
    ...[...runs].map(([id, label]) => ({ value: `run:${id}`, label }))
  ]
}

function MarkupSwitch(): JSX.Element {
  const markup = useSuggestions((s) => s.markup)
  return (
    <span className="chip-group" role="group" aria-label="Markup">
      {MARKUP.map((m) => (
        <Chip key={m.id} lit={markup === m.id} data-markup={m.id} title={m.title} onClick={() => setMarkup(m.id)}>
          {m.label}
        </Chip>
      ))}
    </span>
  )
}

export function SuggestionsPane(): JSX.Element {
  const focused = useDocs((s) => s.focused)
  const path = useDocs((s) => s.docs.find((d) => d.id === s.focused)?.path ?? null)
  const list = useSuggestions((s) => (focused ? s.lists[focused] : undefined)) ?? EMPTY
  const placed = useSuggestions((s) => (focused ? s.placed[focused] : undefined)) ?? EMPTY
  const filter = useSuggestions((s) => s.filter)
  const current = useSuggestions((s) => s.current)

  const order = new Map(placed.map((p, k) => [p.id, k]))
  const live = list.filter((s) => (s.status === 'open' || s.status === 'detached') && matchesFilter(s, filter)).sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9))
  const open = list.filter((s) => s.status === 'open')
  const decided = list.filter((s) => (s.status === 'accepted' || s.status === 'rejected') && matchesFilter(s, filter)).slice(-5).reverse()

  const item = (s: Suggestion): JSX.Element => {
    const detached = s.status === 'detached'
    const done = s.status === 'accepted' || s.status === 'rejected'
    return (
      <div key={s.id} className={['sugg', done ? 'done' : '', s.id === current ? 'current' : ''].filter(Boolean).join(' ')} data-suggestion={s.id} data-status={s.status} style={{ ['--sugg-color' as string]: s.author.color }}>
        <div className="meta">
          <span className="kind">{KIND_LABEL[s.kind]}</span>
          <span className="who">{s.author.name}</span>
          {detached && <span className="warn">Detached: its words are gone</span>}
          {done && s.decided && <span>{`${s.status === 'accepted' ? 'Accepted' : 'Rejected'} by ${s.decided.by.name}, ${time(s.decided.at)}`}</span>}
        </div>
        {s.anchor.quote && <div className="quote">{short(s.anchor.quote, 160)}</div>}
        {s.markdown && <div className="md">{short(s.markdown, 600)}</div>}
        {s.note && <div className="meta">{s.note}</div>}
        {!done && focused && (
          <div className="acts">
            <button type="button" className="btn sm primary" data-suggestion-accept disabled={detached} title={detached ? 'Attach it to the words it belongs to first' : undefined} onClick={() => void accept(focused, s.id)}>
              <Check />
              Accept
            </button>
            <button type="button" className="btn sm" data-suggestion-reject onClick={() => void reject(focused, s.id)}>
              <X />
              Reject
            </button>
            {detached && (
              <button type="button" className="btn sm" data-suggestion-attach title="Select the words in Write first" onClick={() => void attachToSelection(focused, s.id)}>
                <Link2 />
                Attach to selection
              </button>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <Pane id="suggestions" title="Suggestions" badge={open.length || undefined}>
      {!focused || !path ? (
        <Placeholder text={focused ? `Save ${info(focused)?.name ?? 'the document'} to keep suggestions for it.` : 'Open a document to see the changes suggested for it.'} />
      ) : list.length === 0 ? (
        <Placeholder text="No suggestions. With Agents on Suggest, an AI app's edits to this document arrive here for you to accept or reject." />
      ) : (
        <>
          <div className="sugg-tools">
            <MarkupSwitch />
            <select className="field" aria-label="Show suggestions from" data-suggestion-filter value={filterKey(filter)} onChange={(e) => setFilter(parseFilter(e.target.value))}>
              {choices(list).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            <div className="acts">
              <button type="button" className="btn sm primary" data-accept-shown disabled={!live.some((s) => s.status === 'open')} onClick={() => void acceptAll(focused)}>
                <Check />
                Accept all shown
              </button>
              <button type="button" className="btn sm" data-reject-shown disabled={!live.length} onClick={() => void rejectAll(focused)}>
                <X />
                Reject all shown
              </button>
            </div>
          </div>
          <div className="suggestions">
            {live.map(item)}
            {decided.length > 0 && <div className="section-head pad-head">Decided</div>}
            {decided.map(item)}
          </div>
        </>
      )}
    </Pane>
  )
}
