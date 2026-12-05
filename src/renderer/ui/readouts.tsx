/** The panels behind the top-bar readouts: WORDS shows counts, DOC lists the open documents. */
import { FilePlus, FolderOpen } from 'lucide-react'
import { docCounts } from '@shared/counts'
import { currentDoc, focusDocument, useDocs } from '../store/documents'
import { openNewTgDocument } from '../features/styleList'
import { setPage } from '../store/pages'
import { useSelection } from '../store/selection'
import { pickAndOpen } from '../pages/write/fileCommands'

const n = (v: number): string => v.toLocaleString('en-US')

export function CountsPopover(): JSX.Element {
  const id = useDocs((s) => s.focused)
  // The counts follow the document: the word count is refreshed after each pause in typing.
  useDocs((s) => s.docs)
  const selected = useSelection((s) => s.words)
  const doc = id ? currentDoc(id) : null
  if (!doc) return <p className="hint">Open a document to count its words.</p>
  const c = docCounts(doc)
  const rows: [string, number][] = [
    ...(selected > 0 ? ([['Selected words', selected]] as [string, number][]) : []),
    ['Words', c.words],
    ['Characters', c.characters],
    ['Numbered paragraphs', c.paragraphs],
    ['Tables', c.tables],
    ['Figures', c.figures]
  ]
  return (
    <dl className="counts" data-counts>
      {rows.map(([label, v]) => (
        <div key={label} className="count-row">
          <dt>{label}</dt>
          <dd className="num" data-count={label.toLowerCase().replace(/ /g, '-')}>
            {n(v)}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** The open documents: click one to go to it. */
export function DocsPopover({ close }: { close: () => void }): JSX.Element {
  const docs = useDocs((s) => s.docs)
  const focused = useDocs((s) => s.focused)
  if (!docs.length) {
    return (
      <div className="docs-empty">
        <p className="hint">No documents are open.</p>
        <div className="acts">
          <button type="button" className="btn sm" onClick={() => (close(), void pickAndOpen())}>
            <FolderOpen />
            Open
          </button>
          <button type="button" className="btn sm" onClick={() => (close(), openNewTgDocument())}>
            <FilePlus />
            New
          </button>
        </div>
      </div>
    )
  }
  return (
    <ul className="docs" data-open-docs>
      {docs.map((d) => (
        <li key={d.id}>
          <button
            type="button"
            className={d.id === focused ? 'row lit' : 'row'}
            data-open-doc={d.id}
            title={d.path ?? 'Not saved yet'}
            onClick={() => {
              close()
              setPage('write')
              focusDocument(d.id)
            }}
          >
            <span>
              {d.name}
              {d.dirty ? ' ●' : ''}
            </span>
            <span className="path">{d.path ?? 'Not saved yet'}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}
