/**
 * Library › Recent: the files opened lately, newest first, with the starred ones on top. Click a row to open it. A star
 * keeps a file at the top; the cross takes it off this list (never off the disk). A filter shows All, Documents, PDFs
 * or Starred. A file that is no longer there is dimmed and has a Remove button.
 */
import { useEffect, useMemo, useState } from 'react'
import { FileText, PackageOpen, Star, X } from 'lucide-react'
import type { Settings } from '@shared/api'
import { Pane } from '../../ui/Pane'
import { Chip } from '../../ui/Chip'
import { usePages } from '../../store/pages'
import { updateSettings, useSettings } from '../../store/settings'
import { openPaths, pickAndImport, pickAndOpen } from '../write/fileCommands'
import { RECENT_FILTERS, visibleRecent, type RecentFilter } from './recentView'

type Recent = Settings['recent']

function when(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const days = Math.floor((Date.now() - d.getTime()) / 86400000)
  return days < 1 ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString()
}

const nameOf = (p: string): string => p.split(/[\\/]/).pop() || p

function setRecent(recent: Recent): void {
  updateSettings({ recent })
}

/** Which of the listed files are on disk, checked each time the Library page comes up and when the list changes. */
function useMissing(recent: Recent): Set<string> {
  const onLibrary = usePages((s) => s.page === 'library')
  const key = recent.map((r) => r.path).join('\n')
  const [missing, setMissing] = useState<Set<string>>(new Set())
  useEffect(() => {
    if (!onLibrary) return
    let live = true
    void Promise.all(recent.map(async (r) => [r.path, await window.press.files.exists(r.path).catch(() => true)] as const)).then((all) => {
      if (live) setMissing(new Set(all.filter(([, ok]) => !ok).map(([p]) => p)))
    })
    return () => {
      live = false
    }
    // `key` stands for the list of paths.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, onLibrary])
  return missing
}

export function RecentPane(): JSX.Element {
  const recent = useSettings((s) => s.settings.recent)
  const [filter, setFilter] = useState<RecentFilter>('all')
  const missing = useMissing(recent)
  const rows = useMemo(() => visibleRecent(recent, filter), [recent, filter])
  const pin = (path: string): void =>
    setRecent(
      recent.map((r) => {
        if (r.path !== path) return r
        const { pinned, ...rest } = r
        return pinned ? rest : { ...rest, pinned: true }
      })
    )
  const remove = (path: string): void => setRecent(recent.filter((r) => r.path !== path))

  return (
    <Pane
      id="recent"
      title="Recent"
      badge={recent.length ? String(recent.length) : undefined}
      actions={
        <>
          {recent.length > 0 && (
            <span className="chip-row" role="group" aria-label="Show">
              {RECENT_FILTERS.map((f) => (
                <Chip key={f.id} lit={filter === f.id} data-recent-filter={f.id} onClick={() => setFilter(f.id)}>
                  {f.label}
                </Chip>
              ))}
            </span>
          )}
          <button type="button" className="iconbtn" data-library-action="import-package" aria-label="Import a package" title="Import a .leafworks package" onClick={() => void pickAndImport()}>
            <PackageOpen />
          </button>
        </>
      }
    >
      {recent.length === 0 ? (
        <div className="placeholder">
          <FileText />
          <p>Documents and PDFs you open are listed here.</p>
          <button type="button" className="btn" onClick={() => void pickAndOpen()}>
            Open
          </button>
        </div>
      ) : rows.length === 0 ? (
        <div className="placeholder">
          <FileText />
          <p>{filter === 'starred' ? 'Nothing is starred. Star a file to keep it at the top.' : filter === 'pdf' ? 'No PDFs in the list yet.' : 'No documents in the list yet.'}</p>
          <button type="button" className="btn" data-recent-filter="all" onClick={() => setFilter('all')}>
            Show all
          </button>
        </div>
      ) : (
        <ul className="recent" data-recent>
          {rows.map((r) => {
            const gone = missing.has(r.path)
            return (
              <li key={r.path} className={['recent-item', gone ? 'missing' : '', r.pinned ? 'pinned' : ''].filter(Boolean).join(' ')} data-recent-item={r.path}>
                <button
                  type="button"
                  className="row"
                  title={gone ? `${r.path} isn't there any more` : r.path}
                  data-recent-path={r.path}
                  disabled={gone}
                  onClick={() => void openPaths([r.path])}
                >
                  <span>{nameOf(r.path)}</span>
                  <span className="when num">{when(r.openedAt)}</span>
                  <span className="path">{r.path}</span>
                </button>
                {gone ? (
                  <button type="button" className="btn sm" data-recent-remove={r.path} onClick={() => remove(r.path)}>
                    Remove
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className={r.pinned ? 'iconbtn lit' : 'iconbtn'}
                      data-recent-pin={r.path}
                      aria-pressed={!!r.pinned}
                      aria-label={r.pinned ? `Unstar ${nameOf(r.path)}` : `Star ${nameOf(r.path)}`}
                      title={r.pinned ? 'Starred: stays at the top. Click to unstar.' : 'Star: keep at the top'}
                      onClick={() => pin(r.path)}
                    >
                      <Star className={r.pinned ? 'filled' : undefined} />
                    </button>
                    <button
                      type="button"
                      className="iconbtn"
                      data-recent-remove={r.path}
                      aria-label={`Remove ${nameOf(r.path)} from the list`}
                      title="Remove from this list (the file stays on disk)"
                      onClick={() => remove(r.path)}
                    >
                      <X />
                    </button>
                  </>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Pane>
  )
}
