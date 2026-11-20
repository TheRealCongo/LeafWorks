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
import { drawPage } from './renderPage'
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

function CompareDialog({ initial, onClose }: { initial: Side | null; onClose: () => void }): JSX.Element {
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
        {error && <p className="hint error" role="alert">{error}</p>}
        {busy && <p className="hint">Reading the text of both PDFs...</p>}
        {!busy && !result && !error && <p className="hint">Choose two PDFs. LeafWorks compares the words on their pages, not the layout or the pictures.</p>}
        {result && (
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
