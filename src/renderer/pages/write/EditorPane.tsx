/**
 * The Write page's Editor pane: tabs for the open documents, the changed-on-disk banner, the find bar, and the
 * focused document's editor (Draft view, drawn in the house style's own colors).
 */
import { useLayoutEffect, useRef } from 'react'
import { FilePlus, FolderOpen, History, MessageSquarePlus, Search, X } from 'lucide-react'
import { DocTabs } from '../../ui/DocTabs'
import { Pane } from '../../ui/Pane'
import { closeDocument, focusDocument, keepMine, mergeFromDisk, reloadDocument, session, useDocs, newDocument } from '../../store/documents'
import { openHistory } from './HistoryDialog'
import { pickAndOpen } from './fileCommands'
import { CommentsDrawer } from '../../features/comments/CommentsDrawer'
import { MarginPins } from '../../features/comments/MarginPins'
import { BlockDialogs } from './BlockDialogs'
import { CommandStrip, EditorContextMenu, openEditorMenu } from './CommandStrip'
import { FindBar, openFind } from './FindReplace'
import { runCommand } from '../../ui/registry'

export { openFind, useFindBar } from './FindReplace'

function WriteTabs(): JSX.Element | null {
  const docs = useDocs((s) => s.docs)
  const focused = useDocs((s) => s.focused)
  return (
    <DocTabs
      tabs={docs.map((d) => ({ id: d.id, name: d.name, path: d.path, dirty: d.dirty }))}
      focused={focused}
      onFocus={focusDocument}
      onClose={(id) => void closeDocument(id)}
      label="Open documents"
      attr="data-doc-tab"
    />
  )
}

function Banner({ id }: { id: string }): JSX.Element | null {
  const banner = useDocs((s) => s.docs.find((d) => d.id === id)?.banner ?? null)
  if (!banner) return null
  if (banner.kind === 'deleted') {
    return (
      <div className="banner warn" role="alert" data-banner="deleted">
        <span>This file was deleted or moved on disk. Save to write it back, or close it.</span>
        <button type="button" className="btn sm" onClick={() => keepMine(id)}>
          Dismiss
        </button>
      </div>
    )
  }
  return (
    <div className="banner warn" role="alert" data-banner="changed">
      <span>This file changed on disk while you have unsaved changes.</span>
      <button type="button" className="btn sm" data-banner-action="reload" onClick={() => void reloadDocument(id, banner.theirs)}>
        Reload
      </button>
      <button type="button" className="btn sm" data-banner-action="keep" onClick={() => keepMine(id)}>
        Keep mine
      </button>
      <button type="button" className="btn sm primary" data-banner-action="merge" onClick={() => void mergeFromDisk(id)}>
        Merge
      </button>
    </div>
  )
}

/** Adopts the focused session's editor element. */
function EditorHost({ id }: { id: string }): JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const s = session(id)
    const el = box.current
    if (!s || !el) return
    el.appendChild(s.host)
    return () => {
      if (s.host.parentElement === el) el.removeChild(s.host)
    }
  }, [id])
  return (
    <div ref={box} className="doc-scroll" data-editor-host={id} onContextMenu={(e) => openEditorMenu(e, id)}>
      <MarginPins id={id} />
    </div>
  )
}

function Empty(): JSX.Element {
  return (
    <div className="placeholder empty-doc">
      <p>Open a TG document to write in it, or start a new one.</p>
      <div className="acts">
        <button type="button" className="btn primary" onClick={() => void pickAndOpen()}>
          <FolderOpen />
          Open
        </button>
        <button type="button" className="btn" onClick={() => newDocument()}>
          <FilePlus />
          New
        </button>
      </div>
      <p className="hint">You can also drop a .md file on the window.</p>
    </div>
  )
}

export function EditorPane(): JSX.Element {
  const focused = useDocs((s) => s.focused)
  const d = useDocs((s) => s.docs.find((x) => x.id === s.focused))
  return (
    <Pane
      id="editor"
      title="Editor"
      badge={d ? `${d.name}${d.dirty ? ' ●' : ''}` : undefined}
      actions={
        d && (
          <>
            <CommandStrip />
            <button type="button" className="iconbtn" aria-label="Add a comment" title="Add a comment on the selected words (Ctrl+Alt+M)" data-comment-add onMouseDown={(e) => e.preventDefault()} onClick={() => runCommand('review.addComment')}>
              <MessageSquarePlus />
            </button>
            <button type="button" className="iconbtn" aria-label="Find and replace" title="Find and replace (Ctrl+F, Ctrl+H)" onClick={() => openFind(false)}>
              <Search />
            </button>
            <button type="button" className="iconbtn" aria-label="History" title="History: snapshots of this document" data-history disabled={!d.path} onClick={() => void openHistory(d.id)}>
              <History />
            </button>
          </>
        )
      }
    >
      <WriteTabs />
      {focused && <Banner id={focused} />}
      {focused && <FindBar id={focused} />}
      {focused ? (
        <div className="editor-row">
          <EditorHost id={focused} />
          <CommentsDrawer />
        </div>
      ) : (
        <Empty />
      )}
      <BlockDialogs />
      <EditorContextMenu />
    </Pane>
  )
}
