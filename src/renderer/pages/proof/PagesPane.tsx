/**
 * Proof › Pages: the focused document laid out exactly as it prints, in a frame running the render page (the same
 * paginate() the export uses). It re-paginates 500 ms after the last change while the Proof page is open; the
 * previous pages stay up meanwhile, with the progress chip if it takes a while. A Word document in front is laid out
 * from its own page size, margins, headers and footers (store/words.ts pagedWord).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Files, Maximize2, MoveHorizontal } from 'lucide-react'
import { Pane } from '../../ui/Pane'
import { Placeholder } from '../../ui/Placeholder'
import { currentDoc, useDocs } from '../../store/documents'
import { pagedWord, useWords, wordSession } from '../../store/words'
import { usePages } from '../../store/pages'
import { buildFor, patchProof, useProofOf } from '../../store/proof'
import { runWithProgress } from '../../store/progress'
import type { RenderOutcome } from '../../render'

/** A page's size on screen (CSS px) and the note that names it. */
interface PageSize {
  w: number
  h: number
  label: string
}
const LETTER: PageSize = { w: 816, h: 1056, label: 'Letter, 612 × 792 pt' }
const A4: PageSize = { w: 794, h: 1123, label: 'A4, 595 × 842 pt' }
export const REPAGINATE_MS = 500

type Fit = 'width' | 'page'

/** A Word section's page (twips) as a PageSize: named when it is Letter or A4, either way round. */
function wordSize(width: number, height: number): PageSize {
  const pt = (t: number): number => Math.round(t / 20)
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= 2
  const [w, h] = [pt(width), pt(height)]
  const name = (near(w, 612) && near(h, 792)) || (near(w, 792) && near(h, 612)) ? 'Letter' : (near(w, 595) && near(h, 842)) || (near(w, 842) && near(h, 595)) ? 'A4' : 'Custom'
  return { w: (width / 1440) * 96, h: (height / 1440) * 96, label: `${name}${w > h ? ' landscape' : ''}, ${w} × ${h} pt` }
}

function frameWindow(frame: HTMLIFrameElement | null): (Window & { __pressRender?: (h: string, s: unknown[], ids?: string[]) => Promise<RenderOutcome> }) | null {
  return (frame?.contentWindow as never) ?? null
}

export function PagesPane(): JSX.Element {
  const focused = useDocs((s) => s.focused)
  const issues = useDocs((s) => s.docs.find((d) => d.id === s.focused)?.issues)
  const word = useWords((s) => s.focused)
  // A Word document's info changes as it is edited (its word count, a page setup, a reload): lay it out again then.
  const wordInfo = useWords((s) => s.docs.find((d) => d.id === s.focused))
  const front = focused ?? word
  const onProof = usePages((s) => s.page === 'proof')
  const proof = useProofOf(front)
  const frame = useRef<HTMLIFrameElement>(null)
  const [ready, setReady] = useState(false)
  const [fit, setFit] = useState<Fit>('width')
  const [size, setSize] = useState<PageSize>(LETTER)
  const gen = useRef(0)

  const applyZoom = useCallback(() => {
    const f = frame.current
    const body = f?.contentDocument?.getElementById('pages')
    if (!f || !body) return
    const z = fit === 'width' ? Math.max(0.2, (f.clientWidth - 48) / size.w) : Math.max(0.2, Math.min((f.clientWidth - 48) / size.w, (f.clientHeight - 32) / size.h))
    body.style.zoom = String(z)
  }, [fit, size])

  const paginate = useCallback(async () => {
    const id = front
    const w = frameWindow(frame.current)
    if (!id || !w?.__pressRender) return
    const mine = ++gen.current
    try {
      const ws = focused ? undefined : wordSession(id)
      let r: RenderOutcome
      if (ws) {
        const { html, css } = pagedWord(ws)
        setSize(wordSize(ws.page.width, ws.page.height))
        r = await runWithProgress('Laying out pages', () => w.__pressRender!(html, [{ url: 'word.css', text: css }], []))
      } else {
        const doc = currentDoc(id)
        if (!doc) return
        const built = await buildFor(doc)
        setSize(built.style.page.size === 'a4' ? A4 : LETTER)
        r = await runWithProgress('Laying out pages', () => w.__pressRender!(built.html, built.sheets, built.ids))
      }
      if (mine !== gen.current) return
      patchProof(id, { pages: r.pages, ms: r.ms, layout: ws ? [] : r.layout, error: null })
      applyZoom()
    } catch (e) {
      if (mine === gen.current) patchProof(id, { error: e instanceof Error ? e.message : String(e) })
    }
  }, [front, focused, applyZoom])

  // Re-paginate after edits (the checks run 300 ms after the last change; pagination waits 500 ms more).
  useEffect(() => {
    if (!ready || !onProof || !front) return
    const t = setTimeout(() => void paginate(), REPAGINATE_MS)
    return () => clearTimeout(t)
  }, [ready, onProof, front, issues, wordInfo, paginate])

  useEffect(() => {
    applyZoom()
    const f = frame.current
    if (!f) return
    const ro = new ResizeObserver(() => applyZoom())
    ro.observe(f)
    return () => ro.disconnect()
  }, [applyZoom, ready])

  return (
    <Pane
      id="pages"
      title="Pages"
      badge={proof.pages ? `${proof.pages} pages` : undefined}
      actions={
        <>
          <span className="pane-note num" data-page-size>
            {size.label}
          </span>
          <button type="button" className={fit === 'width' ? 'iconbtn lit' : 'iconbtn'} aria-label="Fit width" title="Fit width" onClick={() => setFit('width')}>
            <MoveHorizontal />
          </button>
          <button type="button" className={fit === 'page' ? 'iconbtn lit' : 'iconbtn'} aria-label="Whole page" title="Whole page" onClick={() => setFit('page')}>
            <Maximize2 />
          </button>
        </>
      }
    >
      {!front && <Placeholder icon={Files} text="Open a document to see the pages exactly as they will print." />}
      {proof.error && <div className="banner warn" role="alert">{`The pages couldn't be laid out: ${proof.error}`}</div>}
      <iframe ref={frame} className="pages-frame" title="Pages" src="./render.html" hidden={!front} data-pages-frame onLoad={() => setReady(true)} />
    </Pane>
  )
}
