/**
 * Review › Compare: two versions of the document side by side, block by block. Either side is the current text, the
 * file on disk, a History snapshot, git HEAD (when git has the file) or any other .md file. Moved blocks are linked,
 * changed blocks show the words that changed, a click goes to the block in Write, and "Copy to the right" brings a
 * left block into the current document (one undo step). A snapshot offers Restore: the current text is snapshotted
 * first, then replaced as one undo step (#44). "Turn into suggestions" makes each difference between the current text and
 * the other version a suggestion in the open document, by a name typed in a dialog (#41); the text changes only as
 * they are accepted.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowRight, Combine, History as HistoryIcon, Link2, RefreshCw } from 'lucide-react'
import type { HistoryEntry } from '@shared/api'
import { deleteBlocks, insertMarkdown, replaceBlocks } from '@shared/ops/docOps'
import { blockLabels } from '@shared/tg/numbering'
import { newId } from '@shared/ids'
import { blockPlainText } from '@shared/review/blockText'
import { compareAuthor, compareDocs, suggestFromCompare, type CompareRow, type WordDiff } from '@shared/review/compare'
import type { Block, PressDoc } from '@shared/tg/model'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { promptText } from '../../ui/dialogs'
import { Pane } from '../../ui/Pane'
import { apply, currentDoc, currentText, info, listHistory, restoreSnapshot, revealBlock, session, useDocs } from '../../store/documents'
import { notify } from '../../store/notices'
import { setPage, usePages } from '../../store/pages'

type SourceId = 'current' | 'disk' | 'git' | 'file' | `snap:${string}`

interface Loaded {
  doc: PressDoc
  /** True for the open document itself: its blocks can be gone to and changed. */
  live: boolean
  label: string
}

const REASONS: Record<HistoryEntry['reason'], string> = {
  save: 'saved',
  timer: 'unsaved changes',
  'before-reload': 'before a reload',
  'before-agent': 'before an agent run',
  'before-save': 'before saving over the original',
  recovery: 'recovered'
}

const when = (iso: string): string => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString()
}

async function load(docId: string, src: SourceId, file: string | null, snaps: HistoryEntry[]): Promise<Loaded | string> {
  const path = info(docId)?.path ?? null
  if (src === 'current') {
    const doc = currentDoc(docId)
    return doc ? { doc, live: true, label: 'Current text' } : 'Open a document first.'
  }
  if (!path) return 'Save the document first: the other versions belong to its file.'
  try {
    if (src === 'disk') return { doc: parseTg((await window.press.files.read(path)).text, path), live: false, label: 'File on disk' }
    if (src === 'git') {
      const text = await window.press.review.gitHead(path)
      return text === null ? 'Git has no earlier version of this file: it is not in a repository, or not committed yet.' : { doc: parseTg(text, path), live: false, label: 'Last commit (git HEAD)' }
    }
    if (src === 'file') {
      if (!file) return 'Pick a .md file to compare with.'
      return { doc: parseTg((await window.press.files.read(file)).text, file), live: false, label: file.split(/[\\/]/).pop() ?? file }
    }
    const entry = snaps.find((e) => `snap:${e.file}` === src)
    if (!entry) return 'That snapshot is gone.'
    return { doc: parseTg(await window.press.history.read(path, entry.file), path), live: false, label: `Snapshot, ${when(entry.at)}` }
  } catch (e) {
    return e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)
  }
}

function Words({ pieces, side }: { pieces: WordDiff[]; side: 'left' | 'right' }): JSX.Element {
  return (
    <>
      {pieces
        .filter((p) => p.kind === 'same' || p.kind === (side === 'left' ? 'removed' : 'added'))
        .map((p, i) => (p.kind === 'same' ? <span key={i}>{p.text}</span> : <mark key={i} className={p.kind}>{p.text}</mark>))}
    </>
  )
}

function Cell({ block, labels, pieces, side }: { block: Block | undefined; labels: Map<string, string>; pieces?: WordDiff[]; side: 'left' | 'right' }): JSX.Element {
  if (!block) return <div className="cell empty" aria-hidden />
  const label = labels.get(block.id)
  return (
    <div className="cell" data-block={block.id}>
      <span className="cap">
        {block.type}
        {label ? ` ${label}` : ''}
      </span>
      <p>{pieces ? <Words pieces={pieces} side={side} /> : blockPlainText(block)}</p>
    </div>
  )
}

/** The block as TG Markdown on its own, for copying it into another document. */
function blockMarkdown(from: PressDoc, block: Block): string {
  return serializeTg({ ...from, metaSrc: null, meta: [], blocks: [{ ...block, gapAfter: 0 }], finalNewline: false }).trim()
}

export function ComparePane(): JSX.Element {
  const docId = useDocs((s) => s.focused)
  const path = useDocs((s) => s.docs.find((d) => d.id === s.focused)?.path ?? null)
  const [left, setLeft] = useState<SourceId>('disk')
  const [right, setRight] = useState<SourceId>('current')
  const [leftFile, setLeftFile] = useState<string | null>(null)
  const [rightFile, setRightFile] = useState<string | null>(null)
  const [snaps, setSnaps] = useState<HistoryEntry[]>([])
  const [hasGit, setHasGit] = useState(false)
  const [all, setAll] = useState(false)
  const [version, setVersion] = useState(0)
  // The pane stays mounted while another page is shown. It reads History and the file when its page comes on screen,
  // so the list holds the snapshots taken in the meantime and the current side is the text as it is now.
  const onScreen = usePages((s) => s.page === 'review')
  const [state, setState] = useState<{ l: Loaded; r: Loaded } | string>('Pick two versions to compare.')

  useEffect(() => {
    if (!onScreen) return
    if (!docId || !path) {
      setSnaps([])
      setHasGit(false)
      return
    }
    void listHistory(docId).then(setSnaps).catch(() => setSnaps([]))
    void window.press.review.gitHead(path).then((t) => setHasGit(t !== null)).catch(() => setHasGit(false))
  }, [docId, path, version, onScreen])

  useEffect(() => {
    if (!onScreen) return
    if (!docId) {
      setState('Open a document to compare its versions.')
      return
    }
    let live = true
    void Promise.all([load(docId, left, leftFile, snaps), load(docId, right, rightFile, snaps)]).then(([l, r]) => {
      if (!live) return
      setState(typeof l === 'string' ? l : typeof r === 'string' ? r : { l, r })
    })
    return () => {
      live = false
    }
  }, [docId, left, right, leftFile, rightFile, snaps, version, onScreen])

  const rows = useMemo(() => (typeof state === 'string' ? [] : compareDocs(state.l.doc, state.r.doc)), [state])
  const maps = useMemo(() => {
    if (typeof state === 'string') return null
    return {
      lb: new Map(state.l.doc.blocks.map((b) => [b.id, b])),
      rb: new Map(state.r.doc.blocks.map((b) => [b.id, b])),
      ll: blockLabels(state.l.doc),
      rl: blockLabels(state.r.doc)
    }
  }, [state])

  const choose = useCallback(async (side: 'left' | 'right', value: string): Promise<void> => {
    if (value === 'file') {
      const picked = await window.press.review.pickDoc()
      if (!picked) return
      if (side === 'left') setLeftFile(picked)
      else setRightFile(picked)
    }
    if (side === 'left') setLeft(value as SourceId)
    else setRight(value as SourceId)
  }, [])

  const options = (file: string | null): JSX.Element => (
    <>
      <option value="current">Current text (unsaved changes too)</option>
      <option value="disk">File on disk</option>
      {hasGit && <option value="git">Last commit (git HEAD)</option>}
      {snaps.map((e) => (
        <option key={e.file} value={`snap:${e.file}`}>
          Snapshot, {when(e.at)} ({REASONS[e.reason]})
        </option>
      ))}
      <option value="file">{file ? `Another file: ${file.split(/[\\/]/).pop()}` : 'Another .md file...'}</option>
    </>
  )

  const shown = rows.filter((r) => all || r.kind !== 'same')
  const hidden = rows.length - shown.length
  const rightLive = typeof state !== 'string' && state.r.live
  const snapshotSide = (s: SourceId): HistoryEntry | undefined => (s.startsWith('snap:') ? snaps.find((e) => `snap:${e.file}` === s) : undefined)
  const restorable = snapshotSide(left) ?? snapshotSide(right)

  const go = (row: CompareRow): void => {
    if (typeof state === 'string') return
    const id = state.r.live ? row.right : state.l.live ? row.left : undefined
    if (!id) return
    setPage('write')
    revealBlock(id, docId)
  }

  /** Makes the current document's block the same as the left one: replaced, added back, or removed. */
  const copyRight = (row: CompareRow): void => {
    if (typeof state === 'string' || !docId || !maps || !state.r.live) return
    const leftBlock = row.left ? maps.lb.get(row.left) : undefined
    let ok = false
    if (row.kind === 'added' && row.right) ok = !!apply(docId, (d) => deleteBlocks(d, { id: row.right as string }, null))
    else if (leftBlock && row.right) ok = !!apply(docId, (d) => replaceBlocks(d, { id: row.right as string }, null, blockMarkdown(state.l.doc, leftBlock)))
    else if (leftBlock) {
      // A block the current text lacks goes back after the block that now stands before it.
      const at = rows.findIndex((x) => x === row)
      const before = rows.slice(0, at).reverse().find((x) => x.right)?.right
      const md = blockMarkdown(state.l.doc, leftBlock)
      ok = !!apply(docId, (d) => (before ? insertMarkdown(d, { id: before }, 'after', md) : insertMarkdown(d, 'start', 'before', md)))
    }
    if (ok) setVersion((v) => v + 1)
  }

  /** The side that is not the current text, when exactly one side is: its differences are what become suggestions. */
  const otherSide = typeof state === 'string' ? null : state.r.live && !state.l.live ? state.l : state.l.live && !state.r.live ? state.r : null
  const differs = rows.some((r) => r.kind !== 'same')
  const suggestWhy = otherSide === null ? 'Put the current text on one side and another version on the other.' : !differs ? 'The two versions are the same.' : ''

  const turnIntoSuggestions = async (): Promise<void> => {
    const open = docId ? currentDoc(docId) : null
    if (!docId || !path || !otherSide || !open) return
    const name = await promptText('Turn into suggestions', 'Make the suggestions in the name of', otherSide.label, 'Make suggestions')
    if (!name) return
    const author = compareAuthor(name)
    const made = suggestFromCompare(open, otherSide.doc, { author, now: new Date().toISOString(), newId: () => newId() })
    if (!made.length) {
      notify('info', 'The current text is the same as that version now, so there is nothing to suggest.')
      return
    }
    try {
      await window.press.review.addSuggestions(path, made)
      notify('ok', `${made.length} ${made.length === 1 ? 'suggestion' : 'suggestions'} from ${author.name} added. The text changes as you accept them.`)
    } catch (e) {
      notify('error', e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    }
  }

  const restore = async (): Promise<void> => {
    if (!docId || !restorable) return
    const p = session(docId)?.path
    const text = currentText(docId)
    if (p && text !== null) await window.press.history.snapshot(p, text, 'timer').catch(() => undefined)
    await restoreSnapshot(docId, restorable.file)
    notify('ok', 'Snapshot restored. It is not saved yet; Ctrl+Z puts your version back, and it is kept in History too.')
    setVersion((v) => v + 1)
  }

  return (
    <Pane
      id="compare"
      title="Compare"
      actions={
        <button type="button" className="iconbtn" aria-label="Compare again" title="Compare again" onClick={() => setVersion((v) => v + 1)}>
          <RefreshCw />
        </button>
      }
    >
      <div className="compare" data-compare>
        <div className="compare-pick">
          <label>
            <span className="cap">Left</span>
            <select className="field" data-compare-side="left" value={left} onChange={(e) => void choose('left', e.target.value)}>
              {options(leftFile)}
            </select>
          </label>
          <label>
            <span className="cap">Right</span>
            <select className="field" data-compare-side="right" value={right} onChange={(e) => void choose('right', e.target.value)}>
              {options(rightFile)}
            </select>
          </label>
          <label className="row-check">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
            <span>Show unchanged blocks</span>
          </label>
          <button type="button" className="btn sm" data-compare-suggest disabled={!!suggestWhy} title={suggestWhy || 'Makes each difference a suggestion in the open document. The text changes only as you accept them.'} onClick={() => void turnIntoSuggestions()}>
            <Combine />
            Turn into suggestions
          </button>
          {restorable && (
            <button type="button" className="btn sm primary" data-compare-restore title="Takes a snapshot of the current text first, then replaces it with this snapshot (one undo step)" onClick={() => void restore()}>
              <HistoryIcon />
              Restore this snapshot
            </button>
          )}
        </div>
        {typeof state === 'string' ? (
          <p className="hint" data-compare-message>{state}</p>
        ) : (
          <>
            <p className="hint" data-compare-summary>
              {rows.filter((r) => r.kind !== 'same').length === 0
                ? 'The two versions are the same.'
                : `${rows.filter((r) => r.kind === 'changed').length} changed, ${rows.filter((r) => r.kind === 'added').length} added, ${rows.filter((r) => r.kind === 'removed').length} removed, ${rows.filter((r) => r.kind === 'moved').length} moved.`}
              {hidden > 0 ? ` ${hidden} unchanged ${hidden === 1 ? 'block is' : 'blocks are'} hidden.` : ''}
            </p>
            <div className="compare-head">
              <span className="cap">{state.l.label}</span>
              <span className="cap">{state.r.label}</span>
            </div>
            <ul className="compare-rows">
              {shown.map((row, i) => {
                const lb = row.left && maps ? maps.lb.get(row.left) : undefined
                const rb = row.right && maps ? maps.rb.get(row.right) : undefined
                const canGo = state.r.live ? !!row.right : state.l.live ? !!row.left : false
                return (
                  <li key={`${row.left ?? ''}/${row.right ?? ''}/${i}`} className={`crow ${row.kind}`} data-row={row.kind} data-left={row.left} data-right={row.right}>
                    <div className="kind">
                      <span className="cap">{row.kind}</span>
                      {row.kind === 'moved' && <Link2 aria-label="This block moved: the two sides are the same block" />}
                    </div>
                    <button type="button" className="sides" disabled={!canGo} data-go title={canGo ? 'Go to this block in Write' : 'Put the current text on one side to go to a block'} onClick={() => go(row)}>
                      <Cell block={lb} labels={maps?.ll ?? new Map()} pieces={row.words} side="left" />
                      <Cell block={rb} labels={maps?.rl ?? new Map()} pieces={row.words} side="right" />
                    </button>
                    <button
                      type="button"
                      className="iconbtn"
                      data-copy-right
                      aria-label="Copy to the right"
                      title={rightLive ? (row.kind === 'added' ? 'Remove this block from the current text, as on the left' : 'Make the current text match the left side here') : 'Copy works into the current text: put it on the right'}
                      disabled={!rightLive}
                      onClick={() => copyRight(row)}
                    >
                      <ArrowRight />
                    </button>
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </div>
    </Pane>
  )
}
