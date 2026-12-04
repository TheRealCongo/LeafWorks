/**
 * Compare PDFs (decision #74): two PDFs side by side with the changed words marked on each page, a list of the changes
 * with Previous and Next, and one line that says what differs. Only the words are compared (src/shared/review/
 * comparePdf.ts); nothing is written and neither PDF is changed.
 */
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { openWithPdfJs } from '@shared/pdf/pdfjs'
import { extractItems } from '@shared/pdf/text'
import { comparePdfWords, wordBoxes, type PagePair, type PdfCompare, type WordBox, type WordRange } from '@shared/review/comparePdf'
import { Modal } from '../../ui/dialogs'
import { focusedPdf, bakedBytes } from '../../store/pdfs'
import { notify } from '../../store/notices'
import { drawPage, pagePixels } from './renderPage'
import { diffPixels, paintDiff } from '@shared/pdf/pixelDiff'
import './review.css'

interface Side {
  name: string
  bytes: Uint8Array
}

interface Read {
  words: WordBox[][]
}

const nameOf = (p: string): string => p.split(/[\\/]/).pop() || p

async function readWords(bytes: Uint8Array): Promise<Read> {
  const items = await extractItems(bytes)
  const pages = new Map<number, typeof items>()
  for (const it of items) pages.set(it.page, [...(pages.get(it.page) ?? []), it])
  const doc = await openWithPdfJs(bytes)
  const count = doc.numPages
  await doc.loadingTask.destroy().catch(() => undefined)
  return { words: Array.from({ length: count }, (_, i) => wordBoxes(pages.get(i + 1) ?? [])) }
}

/** One page of a PDF as a picture with the changed words marked on it. */
function PagePicture({ doc, page, words, marks, side }: { doc: PDFDocumentProxy | null; page: number | null; words: WordBox[]; marks: WordRange[]; side: 'left' | 'right' }): JSX.Element {
  const [pic, setPic] = useState<{ url: string; w: number; h: number } | null>(null)
  useEffect(() => {
    setPic(null)
    if (!doc || page === null) return
    let live = true
    let url = ''
    void drawPage(doc, page - 1, { dpi: 72, annotations: false }).then((r) => {
      if (!live) return
      url = URL.createObjectURL(new Blob([r.png as BlobPart], { type: 'image/png' }))
      setPic({ url, w: r.widthPt, h: r.heightPt })
    })
    return () => {
      live = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [doc, page])
  if (page === null) return <div className="cmp-page missing" data-compare-page={side}><p className="hint">No such page on this side.</p></div>
  return (
    <div className="cmp-page" data-compare-page={side} data-page={page}>
      <span className="cap">Page {page}</span>
      {pic ? (
        <div className="frame" style={{ aspectRatio: `${pic.w} / ${pic.h}` }}>
          <img src={pic.url} alt={`Page ${page}`} />
          {marks.flatMap(([from, to]) => words.slice(from, to)).map((w, i) => (
            <span
              key={i}
              className={`hit ${side === 'left' ? 'removed' : 'added'}`}
              data-compare-hit={side}
              style={{ left: `${(w.box.x / pic.w) * 100}%`, top: `${((pic.h - w.box.y - w.box.h) / pic.h) * 100}%`, width: `${(w.box.w / pic.w) * 100}%`, height: `${(w.box.h / pic.h) * 100}%` }}
            />
          ))}
        </div>
      ) : (
        <p className="hint">Drawing the page...</p>
      )}
    </div>
  )
}

interface LookRow {
  page: number
  /** Share of the page that changed, or null when only one PDF has this page. */
  share: number | null
  only?: 'left' | 'right'
}

const shareText = (r: LookRow): string =>
  r.only ? `Only in the ${r.only === 'left' ? 'earlier' : 'later'} PDF` : !r.share ? 'Looks the same' : r.share < 0.001 ? 'Changed (under 0.1% of the page)' : `Changed (${(r.share * 100).toFixed(1)}% of the page)`

/** The chosen page of both PDFs: the earlier one, and the later one with what changed in red. */
function LookPage({ l, r, page }: { l: PDFDocumentProxy; r: PDFDocumentProxy; page: number }): JSX.Element {
  const [pics, setPics] = useState<{ left: string | null; diff: string; w: number; h: number } | null>(null)
  useEffect(() => {
    setPics(null)
    let live = true
    void (async () => {
      const a = page <= l.numPages ? await pagePixels(l, page - 1, 96) : { width: 1, height: 1, data: new Uint8ClampedArray([255, 255, 255, 255]) }
      const b = page <= r.numPages ? await pagePixels(r, page - 1, 96) : { width: 1, height: 1, data: new Uint8ClampedArray([255, 255, 255, 255]) }
      const d = diffPixels(a, b)
      const toUrl = (w: number, h: number, data: ArrayLike<number>): string => {
        const c = document.createElement('canvas')
        c.width = w
        c.height = h
        c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(data), w, h), 0, 0)
        return c.toDataURL('image/png')
      }
      const left = page <= l.numPages ? toUrl(a.width, a.height, a.data) : null
      if (live) setPics({ left, diff: toUrl(d.width, d.height, paintDiff(b, d)), w: d.width, h: d.height })
    })()
    return () => {
      live = false
    }
  }, [l, r, page])
  if (!pics) return <p className="hint">Drawing page {page}...</p>
  return (
    <div className="cmp-pages" data-look-page={page}>
      <div className="cmp-page">
        <span className="cap">Earlier, page {page}</span>
        <div className="frame">{pics.left ? <img src={pics.left} alt={`Earlier page ${page}`} /> : <p className="hint">No such page.</p>}</div>
      </div>
      <div className="cmp-page">
        <span className="cap">Later, page {page}: changes in red</span>
        <div className="frame">
          <img src={pics.diff} alt={`Later page ${page} with the changes marked`} data-look-diff />
        </div>
      </div>
    </div>
  )
}

/** Compares how the pages look, page by page: pictures, lines and colours as well as words. */
function LookCompare({ left, right }: { left: Side; right: Side }): JSX.Element {
  const [rows, setRows] = useState<LookRow[]>([])
  const [total, setTotal] = useState<number | null>(null)
  const [sel, setSel] = useState<number | null>(null)
  const [docs, setDocs] = useState<{ l: PDFDocumentProxy; r: PDFDocumentProxy } | null>(null)
  useEffect(() => {
    let live = true
    let opened: { l: PDFDocumentProxy; r: PDFDocumentProxy } | null = null
    setRows([])
    setSel(null)
    void (async () => {
      const [l, r] = await Promise.all([openWithPdfJs(left.bytes), openWithPdfJs(right.bytes)])
      opened = { l, r }
      if (!live) return
      setDocs(opened)
      const n = Math.max(l.numPages, r.numPages)
      setTotal(n)
      for (let p = 1; p <= n && live; p++) {
        let row: LookRow
        if (p > l.numPages) row = { page: p, share: null, only: 'right' }
        else if (p > r.numPages) row = { page: p, share: null, only: 'left' }
        else row = { page: p, share: diffPixels(await pagePixels(l, p - 1, 40), await pagePixels(r, p - 1, 40)).share }
        if (live) setRows((rs) => [...rs, row])
      }
    })()
    return () => {
      live = false
      void opened?.l.loadingTask.destroy()
      void opened?.r.loadingTask.destroy()
    }
  }, [left, right])
  const changed = rows.filter((r) => r.only || r.share)
  const done = total !== null && rows.length === total
  useEffect(() => {
    if (done && sel === null && changed.length) setSel(changed[0].page)
  }, [done, sel, changed])
  return (
    <>
      <p className="summary" data-look-summary>
        {!done ? `Looking at page ${rows.length + 1}${total ? ` of ${total}` : ''}...` : changed.length ? `${changed.length} of ${total} page${total === 1 ? '' : 's'} look different.` : `The ${total} page${total === 1 ? '' : 's'} look the same.`}
      </p>
      <div className="cmp-body">
        <ul className="cmp-changes" data-look-rows>
          {rows.map((r) => (
            <li key={r.page}>
              <button type="button" className={r.page === sel ? 'row lit' : 'row'} data-look-row={r.page} data-look-changed={r.only || r.share ? 'yes' : 'no'} onClick={() => setSel(r.page)}>
                <span className="num">Page {r.page}</span>
                <span className="what">{shareText(r)}</span>
              </button>
            </li>
          ))}
        </ul>
        {docs && sel !== null && <LookPage key={sel} l={docs.l} r={docs.r} page={sel} />}
      </div>
    </>
  )
}

function CompareDialog({ initial, onClose }: { initial: Side | null; onClose: () => void }): JSX.Element {
  const [mode, setMode] = useState<'words' | 'look'>('words')
  const [left, setLeft] = useState<Side | null>(initial)
  const [right, setRight] = useState<Side | null>(null)
  const [result, setResult] = useState<{ cmp: PdfCompare; l: Read; r: Read } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [at, setAt] = useState(0)
  const docs = useRef<{ l: PDFDocumentProxy | null; r: PDFDocumentProxy | null }>({ l: null, r: null })
  const [ready, setReady] = useState(0)

  const pick = async (side: 'left' | 'right'): Promise<void> => {
    const paths = await window.press.pdf.pick('pdf')
    if (!paths?.length) return
    try {
      const file = await window.press.pdf.read(paths[0])
      const s = { name: nameOf(paths[0]), bytes: file.bytes }
      if (side === 'left') setLeft(s)
      else setRight(s)
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    }
  }

  useEffect(() => {
    setResult(null)
    setAt(0)
    setError(null)
    if (!left || !right) return
    let live = true
    setBusy(true)
    void (async () => {
      try {
        const [l, r] = await Promise.all([readWords(left.bytes), readWords(right.bytes)])
        const dl = await openWithPdfJs(left.bytes)
        const dr = await openWithPdfJs(right.bytes)
        if (!live) {
          void dl.loadingTask.destroy()
          void dr.loadingTask.destroy()
          return
        }
        void docs.current.l?.loadingTask.destroy()
        void docs.current.r?.loadingTask.destroy()
        docs.current = { l: dl, r: dr }
        setResult({ cmp: comparePdfWords(l.words.map((p) => p.map((w) => w.text)), r.words.map((p) => p.map((w) => w.text))), l, r })
        setReady((n) => n + 1)
      } catch (e) {
        if (live) setError(`LeafWorks couldn't read the text of both PDFs: ${e instanceof Error ? e.message : String(e)}`)
      } finally {
        if (live) setBusy(false)
      }
    })()
    return () => {
      live = false
    }
  }, [left, right])

  useEffect(
    () => () => {
      void docs.current.l?.loadingTask.destroy()
      void docs.current.r?.loadingTask.destroy()
    },
    []
  )

  const changes = result?.cmp.changes ?? []
  const change = changes[at]
  const pair: PagePair | undefined = change ? result?.cmp.pairs[change.pair] : undefined
  const step = (d: number): void => setAt((i) => (changes.length ? (i + d + changes.length) % changes.length : 0))

  return (
    <Modal
      title="Compare PDFs"
      wide
      className="compare-dialog"
      onClose={onClose}
      actions={
        <button type="button" className="btn" data-compare-close onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="compare-pdfs" data-compare-pdfs>
        <div className="picks">
          {(['left', 'right'] as const).map((side) => {
            const s = side === 'left' ? left : right
            return (
              <div key={side} className="pick">
                <span className="cap">{side === 'left' ? 'Earlier PDF' : 'Later PDF'}</span>
                <span className="name" data-compare-name={side}>{s ? s.name : 'None chosen'}</span>
                <button type="button" className="btn sm" data-compare-pick={side} onClick={() => void pick(side)}>
                  Choose...
                </button>
              </div>
            )
          })}
        </div>
        <div className="cmp-mode" role="group" aria-label="Compare by">
          {(
            [
              ['words', 'Words'],
              ['look', 'Look (pictures, lines, colour)']
            ] as const
          ).map(([m, label]) => (
            <button key={m} type="button" className={mode === m ? 'btn sm lit' : 'btn sm'} aria-pressed={mode === m} data-compare-mode={m} onClick={() => setMode(m)}>
              {label}
            </button>
          ))}
        </div>
        {mode === 'look' && left && right && <LookCompare key={`${left.name}|${right.name}|${left.bytes.length}|${right.bytes.length}`} left={left} right={right} />}
        {mode === 'look' && !(left && right) && <p className="hint">Choose two PDFs. LeafWorks draws each page of both and marks what looks different.</p>}
        {mode === 'words' && error && <p className="hint error" role="alert">{error}</p>}
        {mode === 'words' && busy && <p className="hint">Reading the text of both PDFs...</p>}
        {mode === 'words' && !busy && !result && !error && <p className="hint">Choose two PDFs. LeafWorks compares the words on their pages, not the layout or the pictures.</p>}
        {mode === 'words' && result && (
          <>
            <p className="summary" data-compare-summary>{result.cmp.summary}</p>
            {changes.length > 0 && (
              <div className="steps">
                <button type="button" className="iconbtn" data-compare-prev aria-label="Previous change" title="Previous change" onClick={() => step(-1)}>
                  <ChevronLeft />
                </button>
                <span className="num" data-compare-position>{at + 1} of {changes.length}</span>
                <button type="button" className="iconbtn" data-compare-next aria-label="Next change" title="Next change" onClick={() => step(1)}>
                  <ChevronRight />
                </button>
              </div>
            )}
            <div className="cmp-body">
              {changes.length > 0 && (
                <ul className="cmp-changes" data-compare-changes>
                  {changes.map((c, i) => (
                    <li key={i}>
                      <button type="button" className={i === at ? 'row lit' : 'row'} data-compare-change={c.kind} data-compare-change-page={c.page} onClick={() => setAt(i)}>
                        <span className="num">Page {c.page}</span>
                        <span className="what">
                          {c.kind === 'added' && `Page added: ${c.added}`}
                          {c.kind === 'removed' && `Page removed: ${c.removed}`}
                          {c.kind === 'changed' && `${c.removed || '(nothing)'} became ${c.added || '(nothing)'}`}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {pair && (
                <div className="cmp-pages" data-compare-pages={change?.page}>
                  <PagePicture key={`l${pair.left}${ready}`} doc={docs.current.l} page={pair.left} words={pair.left ? (result.l.words[pair.left - 1] ?? []) : []} marks={pair.leftWords} side="left" />
                  <PagePicture key={`r${pair.right}${ready}`} doc={docs.current.r} page={pair.right} words={pair.right ? (result.r.words[pair.right - 1] ?? []) : []} marks={pair.rightWords} side="right" />
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}

/** Opens the Compare PDFs dialog. The focused PDF, with its notes and marks written in, starts on the left. */
export async function openComparePdfs(): Promise<void> {
  const d = focusedPdf()
  let initial: Side | null = null
  if (d && !d.locked) {
    const bytes = await bakedBytes(d.id)
    if (bytes) initial = { name: d.name, bytes }
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const close = (): void => {
    root.unmount()
    host.remove()
  }
  try {
    root.render(<CompareDialog initial={initial} onClose={close} />)
  } catch (e) {
    notify('error', e instanceof Error ? e.message : String(e))
    close()
  }
}
