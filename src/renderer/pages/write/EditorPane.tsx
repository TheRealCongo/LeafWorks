/**
 * The Write page's Editor pane: tabs for the open documents (TG and Word), the formatting bar for the kind of file in
 * front (the TG bar for .md, the Word bar for .docx), the changed-on-disk banner, the bar for a style LeafWorks doesn't
 * have, the find bar, and the focused
 * document's editor (Draft view, drawn in the house style's own colors; a Word document on its page).
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { FilePlus, FileText, FolderOpen, History, MessageSquarePlus, Search, X } from 'lucide-react'
import { DocTabs } from '../../ui/DocTabs'
import { Pane } from '../../ui/Pane'
import { closeDocument, focusDocument, keepMine, mergeFromDisk, reloadDocument, session, useDocs } from '../../store/documents'
import { openNewTgDocument, switchStyle } from '../../features/styleList'
import { CoverPortal } from './Cover'
import { closeWord, dismissWordBanner, focusWord, newWordDocument, reloadWordFromDisk, useWords, wordSession } from '../../store/words'
import { openHistory } from './HistoryDialog'
import { pickAndOpen } from './fileCommands'
import { CommentsDrawer } from '../../features/comments/CommentsDrawer'
import { MarginPins } from '../../features/comments/MarginPins'
import { BlockDialogs } from './BlockDialogs'
import { CommandStrip, EditorContextMenu, openEditorMenu } from './CommandStrip'
import { FindBar, openFind } from './FindReplace'
import { FormatBar } from './FormatBar'
import { WordBar } from './WordBar'
import { WordComments } from './WordComments'
import { WordMenu } from './WordMenu'
import { installWordCommands } from './wordCommands'
import { runCommand } from '../../ui/registry'
import { usePages } from '../../store/pages'
import { layoutSheets } from '../../word/printLayout'

export { openFind, useFindBar } from './FindReplace'

installWordCommands()

function WriteTabs(): JSX.Element | null {
  const docs = useDocs((s) => s.docs)
  const focused = useDocs((s) => s.focused)
  const words = useWords((s) => s.docs)
  const word = useWords((s) => s.focused)
  return (
    <DocTabs
      tabs={[...docs.map((d) => ({ id: d.id, name: d.name, path: d.path, dirty: d.dirty })), ...words.map((d) => ({ id: d.id, name: d.name, path: d.path, dirty: d.dirty }))]}
      focused={focused ?? word}
      onFocus={(id) => (wordSession(id) ? focusWord(id) : focusDocument(id))}
      onClose={(id) => void (wordSession(id) ? closeWord(id) : closeDocument(id))}
      label="Open documents"
      attr="data-doc-tab"
    />
  )
}

/** Adopts a Word document's page (its editor) into the pane, and lays its sheets out now that it can be measured. */
function WordHost({ id }: { id: string }): JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const shown = usePages((s) => s.page === 'write')
  useLayoutEffect(() => {
    const s = wordSession(id)
    const el = box.current
    if (!s || !el) return
    el.appendChild(s.host)
    return () => {
      if (s.host.parentElement === el) el.removeChild(s.host)
    }
  }, [id])
  useLayoutEffect(() => {
    const s = wordSession(id)
    if (s && shown) layoutSheets(s)
  }, [id, shown])
  return (
    <div
      ref={box}
      className="lw-word-host"
      data-word-host={id}
      onContextMenu={(e) => {
        // Only the page itself: the faint headers and footers on the sheets behind it are not the editor.
        const s = wordSession(id)
        if (s && (e.target as Element).closest?.('.lw-word-page') === s.editor.view.dom) openEditorMenu(e, s.editor.view)
      }}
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

/** Documents whose style bar was dismissed, while they are open. */
const styleBarDismissed = new Set<string>()

/**
 * The document names a style LeafWorks doesn't have (a Bifrost Press file names tfh-guide or tfh-memo), so it prints as
 * Paper: the bar offers the two styles those files were made for. Style in the top bar offers every style.
 */
function StyleBanner({ id }: { id: string }): JSX.Element | null {
  const unknown = useDocs((s) => s.docs.find((d) => d.id === id)?.unknownStyle ?? null)
  const [, redraw] = useState(0)
  if (!unknown || styleBarDismissed.has(id)) return null
  const memoFirst = /memo/i.test(unknown)
  return (
    <div className="banner warn" role="alert" data-banner="style">
      <span>LeafWorks doesn't have the {unknown} style this document names, so it prints as Paper; choose the style to print it in.</span>
      <button type="button" className={memoFirst ? 'btn sm' : 'btn sm primary'} data-banner-use="training-guide" onClick={() => switchStyle(id, 'training-guide', 'bar')}>
        Use Training Guide
      </button>
      <button type="button" className={memoFirst ? 'btn sm primary' : 'btn sm'} data-banner-use="memo" onClick={() => switchStyle(id, 'memo', 'bar')}>
        Use Memorandum
      </button>
      <button
        type="button"
        className="btn sm"
        data-banner-dismiss
        onClick={() => {
          styleBarDismissed.add(id)
          redraw((n) => n + 1)
        }}
      >
        Dismiss
      </button>
    </div>
  )
}

/** A Word document's file changed or went away on disk. There is no merge for Word: reload or keep yours. */
function WordBanner({ id }: { id: string }): JSX.Element | null {
  const banner = useWords((s) => s.docs.find((d) => d.id === id)?.banner ?? null)
  if (!banner) return null
  if (banner === 'deleted') {
    return (
      <div className="banner warn" role="alert" data-banner="deleted">
        <span>This file was deleted or moved on disk. Save to write it back, or close it.</span>
        <button type="button" className="btn sm" onClick={() => dismissWordBanner(id)}>
          Dismiss
        </button>
      </div>
    )
  }
  return (
    <div className="banner warn" role="alert" data-banner="changed">
      <span>This file changed on disk while you have unsaved changes. Reload keeps your version in History first.</span>
      <button type="button" className="btn sm" data-banner-action="reload" onClick={() => void reloadWordFromDisk(id)}>
        Reload
      </button>
      <button type="button" className="btn sm primary" data-banner-action="keep" onClick={() => dismissWordBanner(id)}>
        Keep mine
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
    <div
      ref={box}
      className="doc-scroll"
      data-editor-host={id}
      onContextMenu={(e) => {
        const s = session(id)
        // The cover's fields are not the text: its menu's commands would act on the text below.
        if (s && !(e.target as Element).closest?.('.lw-cover-wrap')) openEditorMenu(e, s.editor.view)
      }}
    >
      <MarginPins id={id} />
      <CoverPortal id={id} />
    </div>
  )
}

function Empty(): JSX.Element {
  return (
    <div className="placeholder empty-doc">
      <p>Open a document to write in it, or start a new one: a TG document (.md) or a Word document (.docx).</p>
      <div className="acts">
        <button type="button" className="btn primary" onClick={() => void pickAndOpen()}>
          <FolderOpen />
          Open
        </button>
        <button type="button" className="btn" data-empty-new onClick={() => openNewTgDocument()}>
          <FilePlus />
          New TG document
        </button>
        <button type="button" className="btn" data-new-word onClick={() => newWordDocument()}>
          <FileText />
          New Word document
        </button>
      </div>
      <p className="hint">You can also drop a .md or .docx file on the window.</p>
    </div>
  )
}

export function EditorPane(): JSX.Element {
  const focused = useDocs((s) => s.focused)
  const d = useDocs((s) => s.docs.find((x) => x.id === s.focused))
  const word = useWords((s) => s.focused)
  const w = useWords((s) => s.docs.find((x) => x.id === s.focused))
  const front = d ?? w
  return (
    <Pane
      id="editor"
      title="Editor"
      badge={front ? `${front.name}${front.dirty ? ' ●' : ''}` : undefined}
      actions={
        !d && w ? (
          <>
            <button type="button" className="iconbtn" aria-label="Add a comment" title="Add a comment on the selected words (Ctrl+Alt+M)" data-comment-add onMouseDown={(e) => e.preventDefault()} onClick={() => runCommand('review.addComment')}>
              <MessageSquarePlus />
            </button>
            <button type="button" className="iconbtn" aria-label="History" title={w.path ? 'History: earlier versions of this file' : 'Save the document first: history is kept for saved files.'} data-history disabled={!w.path} onClick={() => void openHistory(w.id)}>
              <History />
            </button>
          </>
        ) : (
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
        )
      }
    >
      <WriteTabs />
      {focused && <FormatBar />}
      {!focused && word && <WordBar />}
      {!focused && word && <WordBanner id={word} />}
      {!focused && word && <FindBar id={word} />}
      {focused && <Banner id={focused} />}
      {focused && <StyleBanner id={focused} />}
      {focused && <FindBar id={focused} />}
      {focused ? (
        <div className="editor-row">
          <EditorHost id={focused} />
          <CommentsDrawer />
        </div>
      ) : word ? (
        <div className="editor-row">
          <WordHost id={word} />
          <WordComments id={word} />
        </div>
      ) : (
        <Empty />
      )}
      <BlockDialogs />
      <EditorContextMenu />
      <WordMenu />
    </Pane>
  )
}
