import { useMemo, useState } from 'react'
import { FileText, Hash, Search } from 'lucide-react'
import { create } from 'zustand'
import { Modal } from './dialogs'
import { paletteRows, type PaletteRow } from './paletteRows'
import { commandAvailable, keysText, runCommand, useRegistry } from './registry'
import { currentDoc, revealBlock, useDocs } from '../store/documents'
import { setPage } from '../store/pages'
import { useSettings } from '../store/settings'
import { openPaths } from '../pages/write/fileCommands'

const usePalette = create<{ open: boolean }>(() => ({ open: false }))

export function openPalette(): void {
  usePalette.setState({ open: true })
}

export function closePalette(): void {
  usePalette.setState({ open: false })
}

/** The command palette (Ctrl+K or Alt+Q): type to filter, arrows to choose, Enter to run. It also finds recent files and places in the document. */
export function Palette(): JSX.Element | null {
  const open = usePalette((s) => s.open)
  if (!open) return null
  return <PaletteBody />
}

function runRow(row: PaletteRow | undefined): void {
  if (!row) return
  closePalette()
  if (row.kind === 'command') runCommand(row.command.id)
  else if (row.kind === 'file') void openPaths([row.path])
  else {
    setPage('write')
    revealBlock(row.target.id)
  }
}

function PaletteBody(): JSX.Element {
  const rec = useRegistry((s) => s.commands)
  const recent = useSettings((s) => s.settings.recent)
  const focused = useDocs((s) => s.focused)
  const [query, setQuery] = useState('')
  const [sel, setSel] = useState(0)
  const rows = useMemo(
    () => paletteRows({ query, commands: Object.values(rec).filter(commandAvailable), recent, doc: focused ? currentDoc(focused) : null }),
    [rec, recent, focused, query]
  )
  const index = Math.min(sel, Math.max(0, rows.length - 1))

  return (
    <Modal title="Commands" onClose={closePalette} className="palette" scrimClassName="palette-scrim">
      <div className="search">
        <Search />
        <input
          className="field"
          placeholder="Type a command, a file, or a place such as 3-12"
          aria-label="Command"
          value={query}
          autoFocus
          onChange={(e) => {
            setQuery(e.target.value)
            setSel(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setSel(Math.min(index + 1, rows.length - 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setSel(Math.max(index - 1, 0))
            } else if (e.key === 'Enter') {
              e.preventDefault()
              runRow(rows[index])
            }
          }}
        />
      </div>
      <div className="list" role="listbox" aria-label="Commands">
        {rows.length === 0 && <div className="empty">Nothing matches “{query}”.</div>}
        {rows.map((r, i) => (
          <div key={r.key} role="presentation">
            {(i === 0 || rows[i - 1].section !== r.section) && (
              <div className="group" role="presentation" data-palette-group={r.section}>
                {r.section}
              </div>
            )}
            <button
              type="button"
              role="option"
              aria-selected={i === index}
              className={i === index ? 'item sel' : 'item'}
              data-command={r.kind === 'command' ? r.command.id : undefined}
              data-palette-row={r.kind}
              ref={i === index ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
              onMouseEnter={() => setSel(i)}
              onClick={() => runRow(r)}
            >
              {r.kind === 'file' && <FileText />}
              {r.kind === 'goto' && <Hash />}
              {r.kind === 'command' && <span className="grow">{r.command.label}</span>}
              {r.kind === 'command' && keysText(r.command) && <span className="kbd">{keysText(r.command)}</span>}
              {r.kind === 'file' && (
                <>
                  <span>{r.name}</span>
                  <span className="grow detail">{r.folder}</span>
                </>
              )}
              {r.kind === 'goto' && (
                <>
                  <span>{r.target.label}</span>
                  <span className="grow detail">{r.target.detail}</span>
                </>
              )}
            </button>
          </div>
        ))}
      </div>
    </Modal>
  )
}
