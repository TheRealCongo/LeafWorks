/**
 * History: the document's snapshots. Click one to preview it read-only; Restore puts it back as one undo step. A Word
 * document's history is the file as it was before each save or reload; Restore puts that version in the tab, unsaved,
 * and keeps the version that was open in History first.
 */
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { HistoryEntry } from '@shared/api'
import { Modal } from '../../ui/dialogs'
import { info, listHistory, restoreSnapshot } from '../../store/documents'
import { notify } from '../../store/notices'
import { listWordHistory, restoreWordCopy, wordCopyText, wordInfo } from '../../store/words'

const REASONS: Record<HistoryEntry['reason'], string> = {
  save: 'Saved',
  timer: 'Unsaved changes (every 10 minutes)',
  'before-reload': 'Before a reload or a restore',
  'before-agent': 'Before an agent run',
  'before-save': 'Before saving over the original',
  recovery: 'Recovered after LeafWorks stopped'
}

function when(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString()
}

function HistoryDialog({ id, onClose }: { id: string; onClose: () => void }): JSX.Element {
  const [list, setList] = useState<HistoryEntry[] | null>(null)
  const [pick, setPick] = useState<HistoryEntry | null>(null)
  const [text, setText] = useState<string>('')
  const word = !!wordInfo(id)
  const path = (word ? wordInfo(id)?.path : info(id)?.path) ?? null

  useEffect(() => {
    void (word ? listWordHistory(id) : listHistory(id)).then(setList).catch(() => setList([]))
  }, [id, word])

  useEffect(() => {
    if (!pick || !path) return
    void (word ? wordCopyText(id, pick.file) : window.press.history.read(path, pick.file)).then(setText).catch(() => setText("This snapshot can't be read."))
  }, [pick, path, id, word])

  return (
    <Modal
      title="History"
      wide
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="btn primary"
            data-history-restore
            disabled={!pick}
            onClick={() => {
              if (!pick) return
              if (word) {
                void restoreWordCopy(id, pick.file).then((ok) => {
                  if (!ok) return
                  notify('ok', 'That version is back. It is not saved yet; the version you had is in History.')
                  onClose()
                })
                return
              }
              void restoreSnapshot(id, pick.file).then(() => {
                notify('ok', 'Snapshot restored. It is not saved yet; Ctrl+Z puts your version back.')
                onClose()
              })
            }}
          >
            Restore
          </button>
        </>
      }
    >
      <div className="history">
        <ul className="history-list" data-history-list>
          {list === null && <li className="hint">Loading…</li>}
          {list?.length === 0 && <li className="hint">{word ? 'No earlier versions yet. LeafWorks keeps the file as it was each time you save over it.' : 'No snapshots yet. LeafWorks takes one every time you save.'}</li>}
          {list?.map((e) => (
            <li key={e.file}>
              <button type="button" className={pick?.file === e.file ? 'row lit' : 'row'} data-history-entry={e.file} onClick={() => setPick(e)}>
                <span className="num">{when(e.at)}</span>
                <span>{REASONS[e.reason] ?? e.reason}</span>
                <span className="num faint">{(e.bytes / 1024).toFixed(1)} KB</span>
              </button>
            </li>
          ))}
        </ul>
        <pre className="history-preview" aria-label="Snapshot preview">
          {pick ? text : 'Pick a snapshot to see it here.'}
        </pre>
      </div>
    </Modal>
  )
}

/** Opens the History dialog for a document. */
export function openHistory(id: string): void {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const close = (): void => {
    root.unmount()
    host.remove()
  }
  root.render(<HistoryDialog id={id} onClose={close} />)
}
