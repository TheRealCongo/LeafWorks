// The page strip under a file in the Merge dialog (#65): the file's pages as small pictures, where a page is dropped
// or put in another place before the files are joined. The result is written back as the file's page range, so the
// typed range and the strip always say the same thing.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, Eye, EyeOff } from 'lucide-react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { formatPageOrder, parsePageRanges } from '@shared/pdf/pageRanges'
import { openWithPdfJs } from '@shared/pdf/pdfjs'
import { drawPage } from '../renderPage'

interface Props {
  bytes: Uint8Array
  /** Pages in the file. */
  pages: number
  /** The range as typed: empty for every page, or `3,1-2`. */
  range: string
  onRange: (range: string) => void
}

/** The pages the range takes, in order; every page when it is empty or can't be read yet. */
function included(range: string, pages: number): number[] {
  const all = Array.from({ length: pages }, (_, i) => i + 1)
  if (!range.trim()) return all
  try {
    return parsePageRanges(range.replace(/\s+/g, ''), pages)
  } catch {
    return all
  }
}

export function MergePages({ bytes, pages, range, onRange }: Props): JSX.Element {
  const [urls, setUrls] = useState<Record<number, string>>({})
  const doc = useRef<Promise<PDFDocumentProxy> | null>(null)
  const chain = useRef<Promise<void>>(Promise.resolve())
  const made = useRef<Record<number, string>>({})
  const [dragging, setDragging] = useState<number | null>(null)
  const [over, setOver] = useState<number | null>(null)

  useEffect(
    () => () => {
      for (const u of Object.values(made.current)) if (u) URL.revokeObjectURL(u)
      void doc.current?.then((d) => d.loadingTask.destroy()).catch(() => undefined)
    },
    []
  )

  /** Draws one page picture when its box comes into view, one at a time so a long file doesn't stall the dialog. */
  const want = useCallback(
    (page: number): void => {
      if (page in made.current) return
      made.current[page] = ''
      chain.current = chain.current.then(async () => {
        try {
          doc.current ??= openWithPdfJs(bytes)
          const r = await drawPage(await doc.current, page - 1, { dpi: 24, annotations: false })
          const url = URL.createObjectURL(new Blob([r.png as BlobPart], { type: 'image/png' }))
          made.current[page] = url
          setUrls((cur) => ({ ...cur, [page]: url }))
        } catch {
          // A page that can't be drawn keeps its number.
        }
      })
    },
    [bytes]
  )

  const taken = included(range, pages)
  const dropped = Array.from({ length: pages }, (_, i) => i + 1).filter((p) => !taken.includes(p))
  const commit = (next: number[]): void => {
    const natural = next.length === pages && next.every((p, i) => p === i + 1)
    onRange(natural ? '' : formatPageOrder(next))
  }
  const drop = (at: number): void => {
    if (taken.length > 1) commit(taken.filter((_, i) => i !== at))
  }
  const restore = (page: number): void => {
    const ascending = taken.every((p, i) => i === 0 || taken[i - 1] <= p)
    commit(ascending ? [...taken, page].sort((a, b) => a - b) : [...taken, page])
  }
  const move = (from: number, to: number): void => {
    if (to < 0 || to >= taken.length || from === to) return
    const next = [...taken]
    const [one] = next.splice(from, 1)
    next.splice(to, 0, one)
    commit(next)
  }

  return (
    <div className="merge-pages" data-merge-pages>
      {taken.map((p, i) => (
        <Thumb
          key={`${p}-${i}`}
          page={p}
          url={urls[p]}
          want={want}
          on
          className={over === i && dragging !== null && dragging !== i ? 'drop-over' : ''}
          drag={{
            start: () => setDragging(i),
            end: () => (setDragging(null), setOver(null)),
            enter: () => setOver(i),
            drop: () => {
              if (dragging !== null) move(dragging, i)
              setDragging(null)
              setOver(null)
            }
          }}
        >
          <button type="button" className="iconbtn" aria-label={`Move page ${p} earlier`} disabled={i === 0} onClick={() => move(i, i - 1)}>
            <ArrowLeft />
          </button>
          <button type="button" className="iconbtn" aria-label={`Drop page ${p}`} disabled={taken.length < 2} data-merge-drop={p} onClick={() => drop(i)}>
            <EyeOff />
          </button>
          <button type="button" className="iconbtn" aria-label={`Move page ${p} later`} disabled={i === taken.length - 1} onClick={() => move(i, i + 1)}>
            <ArrowRight />
          </button>
        </Thumb>
      ))}
      {dropped.map((p) => (
        <Thumb key={`off-${p}`} page={p} url={urls[p]} want={want} on={false}>
          <button type="button" className="iconbtn" aria-label={`Use page ${p} again`} data-merge-restore={p} onClick={() => restore(p)}>
            <Eye />
          </button>
        </Thumb>
      ))}
    </div>
  )
}

function Thumb({
  page,
  url,
  want,
  on,
  className,
  drag,
  children
}: {
  page: number
  url: string | undefined
  want: (page: number) => void
  on: boolean
  className?: string
  drag?: { start: () => void; end: () => void; enter: () => void; drop: () => void }
  children: ReactNode
}): JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = box.current
    if (!el || url) return
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        want(page)
        io.disconnect()
      }
    })
    io.observe(el)
    return () => io.disconnect()
  }, [page, url, want])
  return (
    <div
      ref={box}
      className={['merge-thumb', on ? '' : 'off', className ?? ''].filter(Boolean).join(' ')}
      data-merge-page={page}
      data-merge-on={on ? '1' : '0'}
      draggable={!!drag}
      onDragStart={drag?.start}
      onDragEnd={drag?.end}
      onDragOver={drag ? (e) => (e.preventDefault(), drag.enter()) : undefined}
      onDrop={drag ? (e) => (e.preventDefault(), drag.drop()) : undefined}
    >
      <div className="pic">{url ? <img src={url} alt={`Page ${page}`} draggable={false} /> : <span className="num">{page}</span>}</div>
      <div className="cap num">{page}</div>
      <div className="tools">{children}</div>
    </div>
  )
}
