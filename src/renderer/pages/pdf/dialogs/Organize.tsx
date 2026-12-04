// Tools dialogs for organizing: extract, crop, replace, merge and split.
import { useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, FilePlus, Trash } from 'lucide-react'
import { merge, extract, cropPages, rangesBySize, replacePages, split, isImageFile, type MergeInput } from '@shared/pdf/pageOps'
import { formatPageRanges, parsePageRanges } from '@shared/pdf/pageRanges'
import { pdfInfo } from '@shared/pdf/info'
import { readOutline } from '@shared/pdf/outline'
import { Modal } from '../../../ui/dialogs'
import { Toggle } from '../../../ui/Toggle'
import { mergeLine, splitLine } from '@shared/pdf/cliLine'
import { notify } from '../../../store/notices'
import { Cancelled, runWithProgress } from '../../../store/progress'
import { bakedBytes, openNewPdf, pageOp, transform, usePdfs, type PdfDoc } from '../../../store/pdfs'
import { targetPages } from '../pageActions'
import { baseName, cleanRange, CopyCommand, reportError, Row, testDelay } from './common'
import { closeDialog } from './dialogStore'
import { MergePages } from './MergePages'

const cancelled = (label: string): void => {
  notify('info', `${label} cancelled. Nothing was written.`)
}

/** Runs a job that makes bytes elsewhere; Cancel (offered after 2 s) throws away what it made. */
async function job<T>(label: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
  try {
    return await runWithProgress(
      label,
      async (signal) => {
        await testDelay(signal)
        if (signal.aborted) throw new Cancelled()
        const out = await fn(signal)
        if (signal.aborted) throw new Cancelled()
        return out
      },
      { cancellable: true }
    )
  } catch (e) {
    if (e instanceof Cancelled) cancelled(label)
    else reportError(label, e)
    return null
  }
}

// ---------------------------------------------------------------- extract

export function ExtractDialog({ d }: { d: PdfDoc }): JSX.Element {
  const [pages, setPages] = useState(formatPageRanges(targetPages(d)))
  const [removeAfter, setRemoveAfter] = useState(false)
  const [each, setEach] = useState(false)
  const run = async (): Promise<void> => {
    const bytes = await bakedBytes(d.id)
    if (!bytes) return
    let list: number[]
    try {
      list = parsePageRanges(cleanRange(pages), d.pages)
    } catch (e) {
      reportError('Extract', e)
      return
    }
    if (list.length === 0) return
    const base = baseName(d.name)
    if (each) {
      const dir = await window.press.pdf.pickFolder('Save one file per page in')
      if (!dir) return
      closeDialog()
      const made = await job('Extracting pages', async (signal) => {
        const files: { name: string; bytes: Uint8Array }[] = []
        for (const p of list) {
          if (signal.aborted) throw new Cancelled()
          files.push({ name: `${base} (page ${p}).pdf`, bytes: await extract(bytes, p) })
        }
        return window.press.pdf.writeFiles(dir, files)
      })
      if (!made) return
      notify('ok', `Saved ${made.length} file${made.length === 1 ? '' : 's'} in ${dir.split(/[\\/]/).pop()}.`)
    } else {
      closeDialog()
      const out = await job('Extracting pages', () => extract(bytes, list))
      if (!out) return
      await openNewPdf(`${base} (pages ${formatPageRanges(list)}).pdf`, out)
    }
    if (removeAfter && list.length < d.pages) await pageOp(d.id, [{ op: 'delete', pages: list }], 'Delete the extracted pages')
  }
  // One new file is a merge of this file's pages; one file per page is a split into single pages.
  const extractLine = (): string => {
    const input = d.path ?? d.name
    const list = parsePageRanges(cleanRange(pages), d.pages)
    return each ? splitLine(input, list.map(String), 'Pages') : mergeLine([{ path: input, pages: formatPageRanges(list) }], `${baseName(d.name)} (extracted).pdf`)
  }
  return (
    <Modal
      title="Extract pages"
      onClose={closeDialog}
      actions={
        <>
          <CopyCommand line={extractLine} />
          <button type="button" className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-dialog-ok onClick={() => void run()}>
            Extract
          </button>
        </>
      }
    >
      <Row label="Pages" hint="For example 1-3, 7. The new PDF opens in a new tab; save it when you are ready.">
        <input className="field" value={pages} autoFocus onChange={(e) => setPages(e.target.value)} />
      </Row>
      <Toggle label="One file per page" on={each} onChange={setEach} />
      <Toggle label="Delete after extracting" on={removeAfter} onChange={setRemoveAfter} disabled={!!d.locked} />
    </Modal>
  )
}

// ---------------------------------------------------------------- crop

const MM = 72 / 25.4

export function CropDialog({ d }: { d: PdfDoc }): JSX.Element {
  const [pages, setPages] = useState(formatPageRanges(targetPages(d)))
  const [m, setM] = useState({ top: '10', bottom: '10', left: '10', right: '10' })
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  useEffect(() => {
    void pdfInfo(d.bytes, { skipText: true, password: d.password }).then((i) => {
      const p = i.pages[(targetPages(d)[0] ?? 1) - 1]
      if (p) setSize({ w: p.width, h: p.height })
    })
  }, [d])
  const run = async (): Promise<void> => {
    if (!size) return
    const v = (s: string): number => Math.max(0, Number(s) || 0) * MM
    const box = { x: v(m.left), y: v(m.bottom), w: size.w - v(m.left) - v(m.right), h: size.h - v(m.top) - v(m.bottom) }
    if (box.w < 10 || box.h < 10) {
      notify('warn', 'The margins leave no page. Use smaller margins.')
      return
    }
    const ok = await transform(d.id, 'Crop pages', (bytes) => cropPages(bytes, cleanRange(pages), box), { cancellable: false })
    if (ok) closeDialog()
  }
  const field = (k: keyof typeof m, label: string): JSX.Element => (
    <Row label={label}>
      <input className="field num" inputMode="decimal" value={m[k]} onChange={(e) => setM({ ...m, [k]: e.target.value })} />
    </Row>
  )
  return (
    <Modal
      title="Crop pages"
      onClose={closeDialog}
      actions={
        <>
          <button type="button" className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-dialog-ok disabled={!size} onClick={() => void run()}>
            Crop
          </button>
        </>
      }
    >
      <p>Cropping hides what is outside the new page edge. It does not remove it, and anyone can bring it back. To remove content for good, use redaction.</p>
      <Row label="Pages">
        <input className="field" value={pages} onChange={(e) => setPages(e.target.value)} />
      </Row>
      <div className="grid2">
        {field('top', 'Top margin (mm)')}
        {field('bottom', 'Bottom margin (mm)')}
        {field('left', 'Left margin (mm)')}
        {field('right', 'Right margin (mm)')}
      </div>
      {size && <p className="hint">The margins are measured on page {targetPages(d)[0]}, which is {Math.round(size.w / MM)} by {Math.round(size.h / MM)} mm. Every page in the range gets the same box.</p>}
    </Modal>
  )
}

// ---------------------------------------------------------------- replace

export function ReplaceDialog({ d }: { d: PdfDoc }): JSX.Element {
  const [pages, setPages] = useState(formatPageRanges(targetPages(d)))
  const [other, setOther] = useState<{ name: string; bytes: Uint8Array; count: number } | null>(null)
  const [from, setFrom] = useState('')
  const choose = async (): Promise<void> => {
    const paths = await window.press.pdf.pick('pdf')
    if (!paths?.[0]) return
    try {
      const f = await window.press.pdf.read(paths[0])
      const info = await pdfInfo(f.bytes, { skipText: true })
      setOther({ name: paths[0].split(/[\\/]/).pop() ?? 'PDF', bytes: f.bytes, count: info.pageCount })
      setFrom(info.pageCount === 1 ? '1' : `1-${info.pageCount}`)
    } catch (e) {
      reportError('Replace', e)
    }
  }
  const run = async (): Promise<void> => {
    if (!other) return
    const ok = await transform(d.id, 'Replace pages', (bytes) => replacePages(bytes, cleanRange(pages), other.bytes, cleanRange(from)), { cancellable: false })
    if (ok) closeDialog()
  }
  return (
    <Modal
      title="Replace pages"
      onClose={closeDialog}
      actions={
        <>
          <button type="button" className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-dialog-ok disabled={!other} onClick={() => void run()}>
            Replace
          </button>
        </>
      }
    >
      <Row label="Pages of this PDF to replace">
        <input className="field" value={pages} onChange={(e) => setPages(e.target.value)} />
      </Row>
      <button type="button" className="btn" onClick={() => void choose()}>
        {other ? `${other.name} (${other.count} page${other.count === 1 ? '' : 's'})` : 'Choose the other PDF...'}
      </button>
      {other && (
        <Row label="Pages to take from it" hint="It can be a different number of pages. They go in where the old ones were.">
          <input className="field" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Row>
      )}
    </Modal>
  )
}

// ---------------------------------------------------------------- merge

interface Source {
  key: string
  name: string
  /** Where the file is on disk; the name for an open PDF that was never saved. */
  path: string
  bytes: Uint8Array
  pages: number
  range: string
  on: boolean
  image: boolean
  /** The page strip under the file is showing. */
  open?: boolean
}

let sourceCount = 0

export function MergeDialog({ docId }: { docId?: string }): JSX.Element {
  const open = usePdfs((s) => s.docs)
  const [sources, setSources] = useState<Source[]>([])
  const [outlines, setOutlines] = useState(true)

  // The open PDFs come first, with their pending marks written in.
  useEffect(() => {
    let live = true
    void (async () => {
      const list: Source[] = []
      for (const d of open) {
        const bytes = await bakedBytes(d.id)
        if (!bytes || d.locked) continue
        list.push({ key: `open:${d.id}`, name: d.name, path: d.path ?? d.name, bytes, pages: d.pages, range: '', on: d.id === docId, image: false })
      }
      if (live) setSources((cur) => [...list, ...cur.filter((s) => !s.key.startsWith('open:'))])
    })()
    return () => {
      live = false
    }
    // Only when the dialog opens: later changes to the open PDFs don't rearrange the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const add = async (): Promise<void> => {
    const paths = await window.press.pdf.pick('merge')
    if (!paths) return
    for (const p of paths) {
      try {
        const f = await window.press.pdf.read(p)
        const image = isImageFile(f.bytes)
        const pages = image ? 1 : (await pdfInfo(f.bytes, { skipText: true })).pageCount
        setSources((cur) => [...cur, { key: `file:${sourceCount++}`, name: p.split(/[\\/]/).pop() ?? p, path: p, bytes: f.bytes, pages, range: '', on: true, image }])
      } catch (e) {
        reportError(`LeafWorks can't add ${p.split(/[\\/]/).pop()}`, e)
      }
    }
  }
  const patch = (key: string, p: Partial<Source>): void => setSources((cur) => cur.map((s) => (s.key === key ? { ...s, ...p } : s)))
  const move = (key: string, by: -1 | 1): void =>
    setSources((cur) => {
      const i = cur.findIndex((s) => s.key === key)
      const j = i + by
      if (i < 0 || j < 0 || j >= cur.length) return cur
      const next = [...cur]
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })
  const chosen = sources.filter((s) => s.on)
  const mergeCommand = (): string =>
    mergeLine(
      chosen.map((s) => ({ path: s.path, ...(s.range.trim() && !s.image ? { pages: cleanRange(s.range) } : {}) })),
      'Merged.pdf',
      { outlines }
    )
  const run = async (): Promise<void> => {
    const inputs: MergeInput[] = chosen.map((s) => ({ bytes: s.bytes, name: s.name, ...(s.range.trim() && !s.image ? { pages: cleanRange(s.range) } : {}) }))
    closeDialog()
    const out = await job('Merging', (signal) =>
      merge(inputs, {
        outlines,
        onStep: () => {
          if (signal.aborted) throw new Cancelled()
        }
      })
    )
    if (!out) return
    await openNewPdf('Merged.pdf', out)
  }
  return (
    <Modal
      title="Merge PDFs"
      wide
      onClose={closeDialog}
      actions={
        <>
          <CopyCommand line={mergeCommand} />
          <button type="button" className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-dialog-ok disabled={chosen.length < 2} onClick={() => void run()}>
            Merge {chosen.length || ''} file{chosen.length === 1 ? '' : 's'}
          </button>
        </>
      }
    >
      <ul className="merge-list" data-merge-list>
        {sources.map((s, i) => (
          <li key={s.key} data-merge-item={s.name}>
            <div className="merge-row">
              <button
                type="button"
                className="iconbtn"
                aria-label={s.open ? `Hide the page pictures of ${s.name}` : `Show the page pictures of ${s.name}`}
                aria-expanded={!!s.open}
                data-merge-expand={s.name}
                disabled={s.image}
                onClick={() => patch(s.key, { open: !s.open })}
              >
                {s.open ? <ChevronDown /> : <ChevronRight />}
              </button>
              <input type="checkbox" aria-label={`Include ${s.name}`} checked={s.on} onChange={(e) => patch(s.key, { on: e.target.checked })} />
              <span className="name" title={s.name}>
                {s.name}
                <span className="cap">{s.image ? 'picture, one page' : `${s.pages} page${s.pages === 1 ? '' : 's'}`}</span>
              </span>
              {!s.image && (
                <input
                  className="field range"
                  aria-label={`Pages of ${s.name}`}
                  placeholder="All pages, or 1-3, 7"
                  value={s.range}
                  onChange={(e) => patch(s.key, { range: e.target.value })}
                  onBlur={() => {
                    if (!s.range.trim()) return
                    try {
                      parsePageRanges(cleanRange(s.range), s.pages)
                    } catch (e) {
                      reportError(s.name, e)
                    }
                  }}
                />
              )}
              <button type="button" className="iconbtn" aria-label="Move up" disabled={i === 0} onClick={() => move(s.key, -1)}>
                <ArrowUp />
              </button>
              <button type="button" className="iconbtn" aria-label="Move down" disabled={i === sources.length - 1} onClick={() => move(s.key, 1)}>
                <ArrowDown />
              </button>
              {!s.key.startsWith('open:') && (
                <button type="button" className="iconbtn" aria-label={`Remove ${s.name}`} onClick={() => setSources((cur) => cur.filter((x) => x.key !== s.key))}>
                  <Trash />
                </button>
              )}
            </div>
            {s.open && !s.image && <MergePages bytes={s.bytes} pages={s.pages} range={s.range} onRange={(range) => patch(s.key, { range })} />}
          </li>
        ))}
        {sources.length === 0 && <li className="hint">Add the files to join. PNG and JPG pictures become one page each.</li>}
      </ul>
      <button type="button" className="btn" data-merge-add onClick={() => void add()}>
        <FilePlus />
        Add files...
      </button>
      <Toggle label="Keep each file's outline, under one entry per file" on={outlines} onChange={setOutlines} />
      <p className="hint">Open a file's pages with the arrow to drop a page or move it. Or type the pages: 3,1,2 puts page 3 first. The merged PDF opens in a new tab.</p>
    </Modal>
  )
}

// ---------------------------------------------------------------- split

type SplitBy = 'ranges' | 'every' | 'outline' | 'size'

export function SplitDialog({ d }: { d: PdfDoc }): JSX.Element {
  const [by, setBy] = useState<SplitBy>('ranges')
  const [ranges, setRanges] = useState(d.pages > 1 ? `1-${Math.ceil(d.pages / 2)}, ${Math.ceil(d.pages / 2) + 1}-${d.pages}` : '1')
  const [every, setEvery] = useState('1')
  const [maxMb, setMaxMb] = useState('10')
  const parts = useMemo(() => {
    try {
      if (by === 'ranges') return ranges.split(',').map((r) => r.trim()).filter(Boolean)
      if (by === 'every') {
        const n = Math.max(1, Math.floor(Number(every) || 1))
        return Array.from({ length: Math.ceil(d.pages / n) }, (_, i) => `${i * n + 1}-${Math.min(d.pages, (i + 1) * n)}`)
      }
    } catch {
      // The dialog asks again when the entry is used.
    }
    return []
  }, [by, ranges, every, d.pages])

  /** The ranges the split makes: the typed ones, every N pages, or one per outline entry. Null when there is no outline. */
  const rangesFor = async (bytes: Uint8Array): Promise<string[] | null> => {
    if (by === 'size') {
      const mb = Number(maxMb)
      if (!(mb > 0)) {
        notify('warn', 'Type the largest size a part may be, in MB, for example 10.')
        return null
      }
      return rangesBySize(bytes, Math.floor(mb * 1048576))
    }
    if (by !== 'outline') return parts
    const outline = await readOutline(bytes, { password: d.password }).catch(() => [])
    const starts = [...new Set([1, ...outline.map((o) => o.page).filter((p) => p >= 1 && p <= d.pages)])].sort((a, b) => a - b)
    if (starts.length < 2) {
      notify('warn', 'This PDF has no outline entries to split at.')
      return null
    }
    return starts.map((s, i) => `${s}-${(starts[i + 1] ?? d.pages + 1) - 1}`)
  }
  const splitCommand = async (): Promise<string> => {
    const list = await rangesFor(d.bytes)
    if (!list) throw new Error('This PDF has no outline entries to split at.')
    return splitLine(d.path ?? d.name, list.map(cleanRange), 'Parts')
  }

  const run = async (): Promise<void> => {
    const bytes = await bakedBytes(d.id)
    if (!bytes) return
    const list = await rangesFor(bytes)
    if (!list) return
    if (list.length === 0) return
    for (const r of list) {
      try {
        parsePageRanges(cleanRange(r), d.pages)
      } catch (e) {
        reportError('Split', e)
        return
      }
    }
    const dir = await window.press.pdf.pickFolder('Save the parts in')
    if (!dir) return
    const base = baseName(d.name)
    closeDialog()
    const written = await job('Splitting', async (signal) => {
      const out = await split(bytes, list.map(cleanRange))
      if (signal.aborted) throw new Cancelled()
      return window.press.pdf.writeFiles(
        dir,
        out.map((b, i) => ({ name: `${base} (pages ${cleanRange(list[i])}).pdf`, bytes: b }))
      )
    })
    if (!written) return
    notify('ok', `Saved ${written.length} file${written.length === 1 ? '' : 's'} in ${dir.split(/[\\/]/).pop()}.`)
  }
  return (
    <Modal
      title="Split PDF"
      onClose={closeDialog}
      actions={
        <>
          <CopyCommand line={splitCommand} />
          <button type="button" className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-dialog-ok onClick={() => void run()}>
            Split
          </button>
        </>
      }
    >
      <Row label="Split by">
        <select className="field" value={by} onChange={(e) => setBy(e.target.value as SplitBy)}>
          <option value="ranges">Page ranges</option>
          <option value="every">Every N pages</option>
          <option value="outline">Outline entries</option>
          <option value="size">File size</option>
        </select>
      </Row>
      {by === 'size' && (
        <Row label="Largest file (MB)" hint="Each file holds as many pages as fit; a page larger than this is a file of its own.">
          <input className="field num" inputMode="decimal" value={maxMb} onChange={(e) => setMaxMb(e.target.value)} data-split-mb />
        </Row>
      )}
      {by === 'ranges' && (
        <Row label="Ranges" hint="One file for each range, for example 1-3, 4-6, 7-.">
          <input className="field" value={ranges} onChange={(e) => setRanges(e.target.value)} />
        </Row>
      )}
      {by === 'every' && (
        <Row label="Pages in each file" hint={`${parts.length} file${parts.length === 1 ? '' : 's'}.`}>
          <input className="field num" inputMode="numeric" value={every} onChange={(e) => setEvery(e.target.value)} />
        </Row>
      )}
      {by === 'outline' && <p className="hint">A new file starts at each outline entry. The files are written to a folder you pick; none replaces an existing file.</p>}
    </Modal>
  )
}
