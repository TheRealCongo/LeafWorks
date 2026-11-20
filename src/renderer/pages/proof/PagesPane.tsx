/**
 * Proof › Pages: the focused document laid out exactly as it prints, in a frame running the render page (the same
 * paginate() the export uses). It re-paginates 500 ms after the last change while the Proof page is open; the
 * previous pages stay up meanwhile, with the progress chip if it takes a while.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Files, Maximize2, MoveHorizontal } from 'lucide-react'
import { Pane } from '../../ui/Pane'
import { Placeholder } from '../../ui/Placeholder'
import { currentDoc, useDocs } from '../../store/documents'
import { usePages } from '../../store/pages'
import { buildFor, patchProof, useProofOf } from '../../store/proof'
import { runWithProgress } from '../../store/progress'
import type { RenderOutcome } from '../../render'

const PAGE_PX = { letter: { w: 816, h: 1056 }, a4: { w: 794, h: 1123 } }
const PAGE_PT = { letter: '612 × 792', a4: '595 × 842' }
export const REPAGINATE_MS = 500

type Fit = 'width' | 'page'

function frameWindow(frame: HTMLIFrameElement | null): (Window & { __pressRender?: (h: string, s: unknown[], ids?: string[]) => Promise<RenderOutcome> }) | null {
  return (frame?.contentWindow as never) ?? null
}

export function PagesPane(): JSX.Element {
  const focused = useDocs((s) => s.focused)
  const issues = useDocs((s) => s.docs.find((d) => d.id === s.focused)?.issues)
  const onProof = usePages((s) => s.page === 'proof')
  const proof = useProofOf(focused)
  const frame = useRef<HTMLIFrameElement>(null)
  const [ready, setReady] = useState(false)
  const [fit, setFit] = useState<Fit>('width')
  const [size, setSize] = useState<'letter' | 'a4'>('letter')
  const gen = useRef(0)

  const applyZoom = useCallback(() => {
    const f = frame.current
    const body = f?.contentDocument?.getElementById('pages')
    if (!f || !body) return
    const page = PAGE_PX[size]
    const z = fit === 'width' ? Math.max(0.2, (f.clientWidth - 48) / page.w) : Math.max(0.2, Math.min((f.clientWidth - 48) / page.w, (f.clientHeight - 32) / page.h))
    body.style.zoom = String(z)
  }, [fit, size])

  const paginate = useCallback(async () => {
    const id = focused
    const w = frameWindow(frame.current)
    if (!id || !w?.__pressRender) return
    const doc = currentDoc(id)
    if (!doc) return
    const mine = ++gen.current
    try {
      const built = await buildFor(doc)
      setSize(built.style.page.size)
      const r = await runWithProgress('Laying out pages', () => w.__pressRender!(built.html, built.sheets, built.ids))
      if (mine !== gen.current) return
      patchProof(id, { pages: r.pages, ms: r.ms, layout: r.layout, error: null })
      applyZoom()
    } catch (e) {
      if (mine === gen.current) patchProof(id, { error: e instanceof Error ? e.message : String(e) })
    }
  }, [focused, applyZoom])

  // Re-paginate after edits (the checks run 300 ms after the last change; pagination waits 500 ms more).
  useEffect(() => {
    if (!ready || !onProof || !focused) return
    const t = setTimeout(() => void paginate(), REPAGINATE_MS)
    return () => clearTimeout(t)
  }, [ready, onProof, focused, issues, paginate])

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
          <span className="pane-note num" data-page-size>{`${size === 'a4' ? 'A4' : 'Letter'}, ${PAGE_PT[size]} pt`}</span>
          <button type="button" className={fit === 'width' ? 'iconbtn lit' : 'iconbtn'} aria-label="Fit width" title="Fit width" onClick={() => setFit('width')}>
            <MoveHorizontal />
          </button>
          <button type="button" className={fit === 'page' ? 'iconbtn lit' : 'iconbtn'} aria-label="Whole page" title="Whole page" onClick={() => setFit('page')}>
            <Maximize2 />
          </button>
        </>
      }
    >
      {!focused && <Placeholder icon={Files} text="Open a document to see the pages exactly as they will print." />}
      {proof.error && <div className="banner warn" role="alert">{`The pages couldn't be laid out: ${proof.error}`}</div>}
      <iframe ref={frame} className="pages-frame" title="Pages" src="./render.html" hidden={!focused} data-pages-frame onLoad={() => setReady(true)} />
    </Pane>
  )
}
