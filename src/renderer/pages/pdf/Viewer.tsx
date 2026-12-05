// The PDF page's Viewer pane: pdf.js's PDFViewer for the focused PDF, the tool and zoom bar, Find, document tabs,
// the strip that follows a text selection, and the layer of marks (Overlay.tsx). Spike S2 settled
// that pdf.js draws and searches the pages and Press draws and writes the marks.
import 'pdfjs-dist/web/pdf_viewer.css'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import {
  ChevronDown,
  ChevronUp,
  Columns2,
  EyeOff,
  FolderOpen,
  Highlighter,
  Maximize2,
  MousePointer2,
  Pencil,
  PenLine,
  Search,
  Stamp,
  StickyNote,
  Type,
  TextCursor,
  X,
  ZoomIn,
  ZoomOut,
  Copy as CopyIcon,
  Underline,
  Strikethrough,
  TextCursorInput,
  Shapes,
  Square,
  Circle,
  Cloud,
  Minus,
  MoveUpRight
} from 'lucide-react'
import { EventBus, PDFFindController, PDFLinkService, PDFViewer, ScrollMode, SpreadMode } from './pdfViewerLib'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { searchNotes } from '@shared/pdf/noteSearch'
import type { ShapeKind } from '@shared/pdf/annotate'
import { DocTabs } from '../../ui/DocTabs'
import { Pane } from '../../ui/Pane'
import { Chip } from '../../ui/Chip'
import { promptText } from '../../ui/dialogs'
import { notify } from '../../store/notices'
import { useSettings } from '../../store/settings'
import { addMark, archiveLocked, closePdf, enableEditing, focusPdf, patchPdf, pdfDoc, redoPdf, setPdfPage, undoPdf, usePdfs, type PdfDoc } from '../../store/pdfs'
import { MARK_COLORS, setTool, setUi, usePdfUi, type Tool } from '../../store/pdfUi'
import { TOOL_KEYS } from './PdfSettings'
import { CST_LEGEND, cstEntry } from '@shared/pdf/cst'
import { mergeLineRects, pxRectToPdf, type PxRect } from './geometry'
import { fileNotes, pendingNotes, type Note } from './notes'
import { Overlays } from './Overlay'
import { signatureSummary, useSignatureChecks } from './dialogs/Signatures'
import { openDialog } from './dialogs/dialogStore'
import { pdfjs } from './pdfjsEnv'
import { openSignaturePad } from './SignaturePad'
import { pickStamp } from './StampMenu'
import { bumpLayout, setBridge, useBridge, type Bridge } from './viewerBridge'

const ZOOMS = ['page-width', 'page-fit', '0.5', '0.75', '1', '1.25', '1.5', '2', '3', '4']
const zoomLabel = (v: string): string => (v === 'page-width' ? 'Fit width' : v === 'page-fit' ? 'Fit page' : `${Math.round(parseFloat(v) * 100)}%`)

/** The scale each PDF was last shown at, so switching tabs and reloading after a change keeps it. */
const scales = new Map<string, string>()
const scrolls = new Map<string, number>()

const focusedPdfLocked = (): boolean => !!pdfDoc(usePdfs.getState().focused)?.locked

function isTyping(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && (t.isContentEditable || t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement)
}

// ---------------------------------------------------------------- the pane

export function ViewerPane(): JSX.Element {
  const docs = usePdfs((s) => s.docs)
  const focused = usePdfs((s) => s.focused)
  const d = docs.find((x) => x.id === focused)
  const tool = usePdfUi((s) => s.tool)
  return (
    <Pane id="viewer" title="Viewer" badge={d ? d.name : undefined} actions={d ? <Toolbar d={d} /> : undefined}>
      <DocTabs
        tabs={docs.map((x) => ({ id: x.id, name: x.name, path: x.path, dirty: x.saved === null || x.bytes !== x.saved || x.pending.length > 0 || x.formEdits }))}
        focused={focused}
        onFocus={focusPdf}
        onClose={(id) => void closePdf(id)}
        label="Open PDFs"
        attr="data-pdf-tab"
        from={1}
      />
      {d && <Flags d={d} />}
      <ViewerBody d={d} tool={tool} />
      {!d && <Empty />}
    </Pane>
  )
}

function Empty(): JSX.Element {
  return (
    <div className="placeholder pdf-empty">
      <FolderOpen />
      <p>Open a PDF to read it, search it, mark it up, fill it in and sign it. Drop a file here, or use Open.</p>
      <button type="button" className="btn" data-pdf-open onClick={() => void import('./pdfCommands').then((m) => m.pickAndOpenPdf())}>
        <FolderOpen />
        Open a PDF
      </button>
    </div>
  )
}

/** What the file is or lacks, said in the pane: signed, scans, locked. */
function Flags({ d }: { d: PdfDoc }): JSX.Element | null {
  const checks = useSignatureChecks(d)
  const items: { key: string; tone: 'warn' | 'info'; text: string; sig?: string }[] = []
  if (d.signed) {
    const keep = ' Any change loses the signature in the saved copy, so only Save as is offered.'
    const sum = checks && checks.length ? signatureSummary(checks) : null
    if (sum) items.push({ key: 'signed', tone: sum.state === 'valid' ? 'info' : 'warn', text: sum.text + keep, sig: sum.state })
    else items.push({ key: 'signed', tone: 'warn', text: `This PDF is signed.${keep}`, sig: checks ? 'none' : 'checking' })
  }
  if (archiveLocked(d)) items.unshift({ key: 'pdfa', tone: 'info', text: d.locked ?? '' })
  else if (d.locked) items.push({ key: 'locked', tone: 'warn', text: d.locked })
  if (d.noText.length > 0) {
    const list = d.noText.length > 8 ? `${d.noText.slice(0, 8).join(', ')} and ${d.noText.length - 8} more` : d.noText.join(', ')
    items.push({ key: 'notext', tone: 'info', text: `${d.noText.length} page${d.noText.length === 1 ? ' has' : 's have'} no text to select or search (page ${list}). Find can't see them.` })
  }
  if (items.length === 0) return null
  return (
    <div className="pdf-flags">
      {items.map((i) => (
        <div key={i.key} className={i.tone === 'warn' ? 'banner warn' : 'banner'} data-pdf-flag={i.key} {...(i.sig ? { 'data-sig-state': i.sig } : {})}>
          <span>{i.text}</span>
          {i.key === 'pdfa' && (
            <button type="button" className="btn sm" data-pdfa-enable onClick={() => enableEditing(d.id)}>
              Enable editing
            </button>
          )}
          {i.key === 'signed' && (
            <button type="button" className="btn sm" data-open-signatures onClick={() => openDialog({ kind: 'signatures', docId: d.id })}>
              Signatures
            </button>
          )}
          {i.key === 'notext' && !d.locked && (
            <button type="button" className="btn sm" data-ocr-open onClick={() => openDialog({ kind: 'ocr', docId: d.id })}>
              Recognize text
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------- the viewer

function ViewerBody({ d, tool }: { d: PdfDoc | undefined; tool: Tool }): JSX.Element {
  const wrap = useRef<HTMLDivElement>(null)
  const container = useRef<HTMLDivElement>(null)
  const viewerEl = useRef<HTMLDivElement>(null)
  const parts = useRef<{ viewer: PDFViewer; bus: EventBus; finder: PDFFindController; link: PDFLinkService } | null>(null)
  const task = useRef<{ destroy: () => Promise<void> } | null>(null)
  const loadSeq = useRef(0)
  const findOpen = usePdfUi((s) => s.findOpen)
  const layout = usePdfUi((s) => s.layout)
  const coverAlone = usePdfUi((s) => s.coverAlone)
  const id = d?.id
  const version = d?.version

  // Build the viewer once, when the pane first draws.
  useEffect(() => {
    if (!container.current || !viewerEl.current) return
    const bus = new EventBus()
    const link = new PDFLinkService({ eventBus: bus })
    const finder = new PDFFindController({ eventBus: bus, linkService: link })
    const viewer = new PDFViewer({
      container: container.current,
      viewer: viewerEl.current,
      eventBus: bus,
      linkService: link,
      findController: finder,
      annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS,
      // Icons for notes that have no look of their own (resources/pdfjs/images, copied by electron.vite.config.ts).
      imageResourcesPath: 'press-res://pdfjs/images/',
      annotationEditorMode: pdfjs.AnnotationEditorType.DISABLE,
      textLayerMode: 1
    })
    link.setViewer(viewer)
    parts.current = { viewer, bus, finder, link }
    const onPage = (e: { pageNumber: number }): void => {
      const cur = usePdfs.getState().focused
      if (cur) setPdfPage(cur, e.pageNumber)
    }
    const onScale = (): void => bumpLayout()
    // A view-only file's form fields take no typing: their controls are inert (no click, no Tab focus). Links stay live.
    const onAnnots = (e: { source?: { div?: HTMLElement } }): void => {
      if (!pdfDoc(usePdfs.getState().focused)?.locked) return
      for (const w of e.source?.div?.querySelectorAll<HTMLElement>('.annotationLayer section[class*="WidgetAnnotation"]') ?? []) w.inert = true
    }
    bus.on('annotationlayerrendered', onAnnots as never)
    bus.on('pagechanging', onPage as never)
    bus.on('scalechanging', onScale)
    bus.on('rotationchanging', onScale)
    bus.on('spreadmodechanged', onScale)
    bus.on('scrollmodechanged', onScale)
    const observer = new ResizeObserver(() => {
      const el = container.current
      if (!el || el.clientWidth === 0 || !viewer.pdfDocument) return
      const v = viewer.currentScaleValue
      if (v === 'page-width' || v === 'page-fit' || v === 'auto') viewer.currentScaleValue = v
      else viewer.update()
      bumpLayout()
    })
    observer.observe(container.current)
    return () => {
      observer.disconnect()
      bus.off('pagechanging', onPage as never)
      bus.off('annotationlayerrendered', onAnnots as never)
      void task.current?.destroy()
      setBridge(null)
      parts.current = null
    }
  }, [])

  // Load the focused PDF when it changes, or when its bytes do.
  useEffect(() => {
    const p = parts.current
    const el = container.current
    if (!p || !el) return
    const seq = ++loadSeq.current
    if (!id) {
      setBridge(null)
      p.viewer.setDocument(null as never)
      void task.current?.destroy()
      task.current = null
      return
    }
    const cur = pdfDoc(id)
    if (!cur) return
    const ui = usePdfUi.getState()
    if (ui.metrics.path !== cur.path || cur.version === 0) {
      if (ui.metrics.openStart === 0 || ui.metrics.path !== cur.path) setUi({ metrics: { openStart: performance.now(), firstPageAt: null, firstPageMs: null, thumbsMs: null, path: cur.path } })
    }
    const keepScroll = scrolls.get(id)
    void (async () => {
      const loading = pdfjs.getDocument({ data: cur.bytes.slice(), password: cur.password, verbosity: 0, isEvalSupported: false } as never)
      let doc: PDFDocumentProxy
      try {
        doc = await loading.promise
      } catch (e) {
        void loading.destroy()
        if (seq === loadSeq.current) notify('error', `LeafWorks couldn't show ${cur.name}: ${e instanceof Error ? e.message : String(e)}`)
        return
      }
      if (seq !== loadSeq.current) {
        void loading.destroy()
        return
      }
      const old = task.current
      task.current = loading
      const init = new Promise<void>((res) => p.bus.on('pagesinit', () => res(), { once: true } as never))
      p.viewer.setDocument(doc)
      p.link.setDocument(doc, null)
      await init
      if (seq !== loadSeq.current) return
      p.viewer.currentScaleValue = scales.get(id) ?? 'page-width'
      p.viewer.currentPageNumber = Math.min(cur.page, doc.numPages)
      if (keepScroll !== undefined && cur.version > 0) el.scrollTop = keepScroll
      // Typing in a form field on the page marks the PDF as changed; saving writes the values. A view-only file ignores it.
      ;(doc.annotationStorage as unknown as { onSetModified: (() => void) | null }).onSetModified = () => {
        const now = pdfDoc(id)
        if (now && !now.locked) patchPdf(id, { formEdits: true })
      }
      setBridge({ id, version: cur.version, doc, viewer: p.viewer, bus: p.bus, finder: p.finder, container: el })
      bumpLayout()
      void old?.destroy()
      const first = (): void => {
        const m = usePdfUi.getState().metrics
        if (m.firstPageMs === null && m.openStart) setUi({ metrics: { ...m, firstPageAt: performance.now(), firstPageMs: Math.round(performance.now() - m.openStart) } })
      }
      p.bus.on('pagerendered', first, { once: true } as never)
    })()
  }, [id, version])

  // Remember where each PDF was scrolled to, so a reload after a change lands in the same place.
  useEffect(() => {
    const el = container.current
    if (!el || !id) return
    const on = (): void => void scrolls.set(id, el.scrollTop)
    el.addEventListener('scroll', on, { passive: true })
    return () => el.removeEventListener('scroll', on)
  }, [id])

  // The layout menu.
  useEffect(() => {
    const v = parts.current?.viewer
    if (!v || !v.pdfDocument) return
    v.scrollMode = layout === 'single' ? ScrollMode.PAGE : ScrollMode.VERTICAL
    v.spreadMode = layout === 'two-up' ? (coverAlone ? SpreadMode.EVEN : SpreadMode.ODD) : SpreadMode.NONE
  }, [layout, coverAlone, id, version])

  const onKey = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    // Ctrl+Z and Ctrl+Y (or Ctrl+Shift+Z) take back and redo the last change to the PDF, as the Undo command does.
    if (e.ctrlKey && !e.altKey && !e.metaKey && !isTyping(e.target) && /^[zy]$/i.test(e.key)) {
      e.preventDefault()
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) undoPdf()
      else redoPdf()
      return
    }
    if (isTyping(e.target) || e.ctrlKey || e.altKey || e.metaKey) return
    if (e.key === 'Escape') {
      if (usePdfUi.getState().focusMode) setUi({ focusMode: false })
      else if (usePdfUi.getState().tool !== 'select') setTool('select')
      return
    }
    if (useSettings.getState().settings.pdf.toolKeys === false) return
    const key = e.key.length === 1 ? e.key.toUpperCase() : ''
    if (key === 'H' && e.shiftKey) {
      const order = ['highlight', 'underline', 'strike'] as const
      setUi({ variant: order[(order.indexOf(usePdfUi.getState().variant) + 1) % 3], tool: 'highlight' })
      e.preventDefault()
      return
    }
    if (e.shiftKey) return
    const t = TOOL_KEYS[key]
    if (!t || focusedPdfLocked()) return // the tool buttons are off on a file that can't be changed; so are their keys
    e.preventDefault()
    if (t === 'signature') void chooseSignature()
    else setTool(t)
  }, [])

  return (
    <div className="viewer-wrap" ref={wrap} data-active-tool={tool} data-locked={d?.locked ? '' : undefined} hidden={!d} onKeyDown={onKey}>
      {d && findOpen && <FindBar d={d} />}
      <div className="viewer-scroll" ref={container} tabIndex={0} data-viewer-scroll aria-label="PDF pages">
        <div className="pdfViewer" ref={viewerEl} />
      </div>
      {d && <Overlays docId={d.id} />}
      {d && <SelectionStrip d={d} />}
    </div>
  )
}

export async function chooseSignature(): Promise<void> {
  const png = await openSignaturePad()
  if (!png) return
  setUi({ signature: png, tool: 'signature' })
  notify('info', 'Click the page where the signature goes. You can move and resize it before saving.')
}

// ---------------------------------------------------------------- toolbar

/** The colours of the swatches and the legend, as the page shows them. */
const SWATCH: Record<string, string> = { yellow: '255,235,59', green: '140,230,115', blue: '128,191,255', red: '229,51,51', pink: '255,153,204', orange: '255,179,77' }

const TOOLS: { tool: Tool; label: string; icon: JSX.Element }[] = [
  { tool: 'select', label: 'Select text', icon: <MousePointer2 /> },
  { tool: 'highlight', label: 'Highlight', icon: <Highlighter /> },
  { tool: 'note', label: 'Note', icon: <StickyNote /> },
  { tool: 'text', label: 'Free text', icon: <Type /> },
  { tool: 'edittext', label: 'Edit text', icon: <TextCursor /> },
  { tool: 'ink', label: 'Ink', icon: <Pencil /> },
  { tool: 'shape', label: 'Shapes', icon: <Shapes /> },
  { tool: 'stamp', label: 'Stamp', icon: <Stamp /> },
  { tool: 'signature', label: 'Signature', icon: <PenLine /> },
  { tool: 'redact', label: 'Redaction mark', icon: <EyeOff /> }
]

/** A tool's single-letter key, from the one list Settings › PDF also names. */
const keyOf = (tool: Tool): string | undefined => Object.keys(TOOL_KEYS).find((k) => TOOL_KEYS[k] === tool)

const SHAPES: { shape: ShapeKind; label: string; icon: JSX.Element }[] = [
  { shape: 'square', label: 'Rectangle', icon: <Square /> },
  { shape: 'circle', label: 'Oval', icon: <Circle /> },
  { shape: 'cloud', label: 'Cloud', icon: <Cloud /> },
  { shape: 'line', label: 'Line', icon: <Minus /> },
  { shape: 'arrow', label: 'Arrow', icon: <MoveUpRight /> }
]

function Toolbar({ d }: { d: PdfDoc }): JSX.Element {
  const tool = usePdfUi((s) => s.tool)
  const shape = usePdfUi((s) => s.shape)
  const variant = usePdfUi((s) => s.variant)
  const color = usePdfUi((s) => s.color)
  const layout = usePdfUi((s) => s.layout)
  const coverAlone = usePdfUi((s) => s.coverAlone)
  const findOpen = usePdfUi((s) => s.findOpen)
  const keysOn = useSettings((s) => s.settings.pdf.toolKeys !== false)
  const bridge = useBridge((s) => s.current)
  const [zoom, setZoom] = useState('page-width')
  const [pageText, setPageText] = useState<string | null>(null)
  const viewer = bridge && bridge.id === d.id ? bridge.viewer : null

  useEffect(() => {
    if (!bridge || bridge.id !== d.id) return
    const sync = (): void => setZoom(scales.get(d.id) ?? 'page-width')
    sync()
    bridge.bus.on('scalechanging', sync)
    return () => bridge.bus.off('scalechanging', sync)
  }, [bridge, d.id])

  const setScale = (v: string): void => {
    if (!viewer) return
    scales.set(d.id, v)
    viewer.currentScaleValue = v
    setZoom(v)
  }
  const step = (dir: 1 | -1): void => {
    if (!viewer) return
    const next = Math.min(4, Math.max(0.25, Math.round((viewer.currentScale + dir * 0.25) * 100) / 100))
    setScale(String(next))
  }
  const goPage = (): void => {
    const n = parseInt(pageText ?? '', 10)
    if (viewer && Number.isInteger(n) && n >= 1 && n <= d.pages) viewer.currentPageNumber = n
    setPageText(null)
  }
  const locked = !!d.locked
  const pick = (t: Tool): void => {
    if (t === 'signature') void chooseSignature()
    else if (t === 'stamp') void pickStamp()
    else setTool(t)
  }
  const highlightIcon = variant === 'underline' ? <Underline /> : variant === 'strike' ? <Strikethrough /> : <Highlighter />

  return (
    <div className="viewer-bar" role="toolbar" aria-label="Viewer tools">
      {TOOLS.map((t) => {
        const disabled = locked && t.tool !== 'select'
        const lit = tool === t.tool
        return (
          <button
            key={t.tool}
            type="button"
            className={lit ? 'iconbtn lit' : 'iconbtn'}
            data-tool={t.tool}
            aria-pressed={lit}
            disabled={disabled}
            title={disabled ? (d.locked ?? '') : `${t.label}${keyOf(t.tool) && keysOn ? ` (${keyOf(t.tool)})` : ''}${t.tool === 'highlight' ? '. Shift+H: highlight, underline, strike-through' : ''}`}
            onClick={() => pick(t.tool)}
          >
            {t.tool === 'highlight' ? highlightIcon : t.icon}
          </button>
        )
      })}
      {tool === 'shape' && (
        <span className="shape-picks" role="group" aria-label="Shape">
          {SHAPES.map((s) => (
            <button key={s.shape} type="button" className={shape === s.shape ? 'iconbtn lit' : 'iconbtn'} aria-label={s.label} title={s.label} aria-pressed={shape === s.shape} data-shape-pick={s.shape} onClick={() => setUi({ shape: s.shape })}>
              {s.icon}
            </button>
          ))}
        </span>
      )}
      {(tool === 'highlight' || tool === 'ink' || tool === 'text' || tool === 'shape') && (
        <span className="swatches sm" role="group" aria-label="Colour">
          {MARK_COLORS.map((c) => {
            const cst = tool === 'highlight' ? cstEntry(c) : undefined
            return <button key={c} type="button" className={color === c ? 'sel' : ''} aria-label={c} title={cst ? `${c}: ${cst.name.toLowerCase()}. ${cst.meaning}` : c} data-color={c} {...(cst ? { 'data-cst': cst.color } : {})} style={{ background: `rgb(${SWATCH[c]})` }} onClick={() => setUi({ color: c })} />
          })}
        </span>
      )}
      {tool === 'highlight' && (
        <span className="cst-legend" role="group" aria-label="CST colours" data-cst-legend>
          {CST_LEGEND.map((e) => (
            <span key={e.color} className="cst-key" data-cst-key={e.color} title={e.meaning}>
              <i style={{ background: `rgb(${SWATCH[e.color]})` }} />
              {e.name}
            </span>
          ))}
        </span>
      )}
      <span className="sep" />
      <button type="button" className="iconbtn" aria-label="Zoom out" title="Zoom out" disabled={!viewer} onClick={() => step(-1)}>
        <ZoomOut />
      </button>
      <select className="field zoom" aria-label="Zoom" value={ZOOMS.includes(zoom) ? zoom : zoom} disabled={!viewer} onChange={(e) => setScale(e.target.value)}>
        {!ZOOMS.includes(zoom) && <option value={zoom}>{zoomLabel(zoom)}</option>}
        {ZOOMS.map((z) => (
          <option key={z} value={z}>
            {zoomLabel(z)}
          </option>
        ))}
      </select>
      <button type="button" className="iconbtn" aria-label="Zoom in" title="Zoom in" disabled={!viewer} onClick={() => step(1)}>
        <ZoomIn />
      </button>
      <button type="button" className="iconbtn" aria-label="Fit page" title="Fit page" disabled={!viewer} onClick={() => setScale('page-fit')}>
        <Maximize2 />
      </button>
      <span className="sep" />
      <input
        className="field num page-box"
        aria-label="Page number"
        value={pageText ?? String(d.page)}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setPageText(e.target.value)}
        onBlur={() => setPageText(null)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') goPage()
          else if (e.key === 'Escape') setPageText(null)
        }}
      />
      <span className="pages-of num">/ {d.pages}</span>
      <span className="sep" />
      <label className="layout" title="Page layout">
        <Columns2 />
        <select className="field" aria-label="Page layout" value={layout} onChange={(e) => setUi({ layout: e.target.value as 'continuous' | 'single' | 'two-up' })}>
          <option value="continuous">Continuous</option>
          <option value="single">Single page</option>
          <option value="two-up">Two-up continuous</option>
        </select>
      </label>
      {layout === 'two-up' && (
        <Chip lit={coverAlone} onClick={() => setUi({ coverAlone: !coverAlone })} title="Show the first page alone, as a cover">
          Cover page alone
        </Chip>
      )}
      <button type="button" className={findOpen ? 'iconbtn lit' : 'iconbtn'} aria-label="Find" title="Find (Ctrl+F)" data-pdf-find onClick={() => setUi({ findOpen: !findOpen })}>
        <Search />
      </button>
    </div>
  )
}

// ---------------------------------------------------------------- find

interface Hit {
  page: number
  count: number
  context: string
}

function FindBar({ d }: { d: PdfDoc }): JSX.Element | null {
  const bridge = useBridge((s) => s.current)
  const [query, setQuery] = useState(() => usePdfUi.getState().findQuery)
  const asked = usePdfUi((s) => s.findQuery)
  useEffect(() => {
    if (asked) setQuery(asked)
  }, [asked])
  const [matchCase, setMatchCase] = useState(false)
  const [whole, setWhole] = useState(false)
  const [count, setCount] = useState<{ current: number; total: number } | null>(null)
  const [hits, setHits] = useState<Hit[]>([])
  const [list, setList] = useState(false)
  const [withNotes, setWithNotes] = useState(false)
  const [stored, setStored] = useState<Note[]>([])
  const input = useRef<HTMLInputElement>(null)
  const timer = useRef<number | undefined>(undefined)
  /** True once a search has been started, so an empty box only clears a search that exists. */
  const searching = useRef(false)
  const mine = bridge && bridge.id === d.id ? bridge : null

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])

  // "Include notes": the notes already in the file are read once when it is switched on; marks not yet written are
  // always current.
  useEffect(() => {
    setStored([])
    if (!withNotes || !mine) return
    let live = true
    void fileNotes(mine, () => live, (n) => setStored((cur) => [...cur, ...n])).catch(() => undefined)
    return () => {
      live = false
    }
  }, [withNotes, mine])
  const noteHits = useMemo(
    () => (withNotes ? searchNotes([...stored, ...pendingNotes(d.pending)], query, { matchCase, wholeWord: whole }) : []),
    [withNotes, stored, d.pending, query, matchCase, whole]
  )

  const rebuild = useCallback((b: Bridge) => {
    const matches = b.finder.pageMatches as number[][]
    const lengths = b.finder.pageMatchesLength as number[][]
    const contents = (b.finder as unknown as { _pageContents?: string[] })._pageContents ?? []
    const out: Hit[] = []
    matches.forEach((m, i) => {
      if (!m || m.length === 0) return
      const text = contents[i] ?? ''
      const at = m[0]
      const len = lengths?.[i]?.[0] ?? 0
      out.push({ page: i + 1, count: m.length, context: text ? `${text.slice(Math.max(0, at - 24), at)}${text.slice(at, at + len)}${text.slice(at + len, at + len + 36)}`.replace(/\s+/g, ' ') : '' })
    })
    setHits(out)
  }, [])

  useEffect(() => {
    if (!mine) return
    let settle: number | undefined
    const on = (e: { matchesCount: { current: number; total: number } }): void => {
      setCount({ ...e.matchesCount })
      window.clearTimeout(settle)
      settle = window.setTimeout(() => rebuild(mine), 250)
    }
    // The state event carries the count once a match is selected: a search that starts after the last match (and
    // wraps round to the first) reports a count of 0 first and the real one only here. A search with no match
    // reports only its state.
    const onState = (e: { state: number; matchesCount?: { current: number; total: number } }): void => {
      if (e.state === 1) setCount({ current: 0, total: 0 })
      else if (e.state !== 3 && e.matchesCount && e.matchesCount.total > 0) {
        setCount({ ...e.matchesCount })
        window.clearTimeout(settle)
        settle = window.setTimeout(() => rebuild(mine), 250)
      }
    }
    mine.bus.on('updatefindmatchescount', on as never)
    mine.bus.on('updatefindcontrolstate', onState as never)
    return () => {
      mine.bus.off('updatefindmatchescount', on as never)
      mine.bus.off('updatefindcontrolstate', onState as never)
      window.clearTimeout(settle)
      mine.bus.dispatch('findbarclose', { source: null })
    }
  }, [mine, rebuild])

  const run = (type: '' | 'again', back = false, q = query): void => {
    if (!mine) return
    if (!q) {
      if (searching.current) mine.bus.dispatch('findbarclose', { source: null })
      searching.current = false
      setCount(null)
      setHits([])
      return
    }
    searching.current = true
    mine.bus.dispatch('find', { source: null, type, query: q, caseSensitive: matchCase, entireWord: whole, highlightAll: true, findPrevious: back, matchDiacritics: false })
  }
  useEffect(() => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => run('', false), 120)
    return () => window.clearTimeout(timer.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, matchCase, whole, mine])

  const unreadable = d.noText.length > 0 ? `No text on page${d.noText.length === 1 ? '' : 's'} ${d.noText.slice(0, 6).join(', ')}${d.noText.length > 6 ? ' and more' : ''}, so Find can't search ${d.noText.length === 1 ? 'it' : 'them'}.` : ''
  return (
    <div className="findbar" data-findbar>
      <div className="row">
        <input
          ref={input}
          className="field"
          placeholder="Find in this PDF"
          aria-label="Find in this PDF"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') run('again', e.shiftKey)
            else if (e.key === 'Escape') setUi({ findOpen: false })
          }}
        />
        <span className="count num" data-find-count>
          {count ? (count.total === 0 ? 'No matches' : `${count.current} of ${count.total}`) : ''}
        </span>
        {withNotes && query && (
          <span className="count num" data-find-notes-count>
            {noteHits.length === 0 ? 'None in notes' : `${noteHits.reduce((n, h) => n + h.count, 0)} in notes`}
          </span>
        )}
        <button type="button" className="iconbtn" aria-label="Previous match" title="Previous match (Shift+Enter)" onClick={() => run('again', true)}>
          <ChevronUp />
        </button>
        <button type="button" className="iconbtn" aria-label="Next match" title="Next match (Enter)" onClick={() => run('again')}>
          <ChevronDown />
        </button>
        <Chip lit={matchCase} onClick={() => setMatchCase(!matchCase)}>
          Match case
        </Chip>
        <Chip lit={whole} onClick={() => setWhole(!whole)}>
          Whole word
        </Chip>
        <Chip lit={withNotes} onClick={() => setWithNotes(!withNotes)} data-find-notes-toggle>
          Include notes
        </Chip>
        <Chip lit={list} onClick={() => setList(!list)} data-find-list-toggle>
          Results
        </Chip>
        <button type="button" className="iconbtn" aria-label="Close find" title="Close (Esc)" onClick={() => setUi({ findOpen: false })}>
          <X />
        </button>
      </div>
      {unreadable && <div className="hint" data-find-unreadable>{unreadable}</div>}
      {list && (
        <ul className="find-results" data-find-results>
          {hits.length === 0 && noteHits.length === 0 && <li className="hint">{query ? 'No results yet.' : 'Type to search.'}</li>}
          {hits.map((h) => (
            <li key={h.page}>
              <button type="button" onClick={() => mine && (mine.viewer.currentPageNumber = h.page)}>
                <span className="num">Page {h.page}</span>
                <span className="ctx">{h.context}</span>
                <span className="num n">{h.count}</span>
              </button>
            </li>
          ))}
          {noteHits.map((h, i) => (
            <li key={`note-${i}`} data-find-note-hit>
              <button type="button" onClick={() => mine && (mine.viewer.currentPageNumber = h.page)}>
                <span className="num">Page {h.page}</span>
                <span className="ctx">
                  <span className="cap">Note</span> {h.context}
                </span>
                <span className="num n">{h.count}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- the strip over a selection

interface Selected {
  /** Where the strip goes, in window pixels. */
  x: number
  y: number
}

/** The boxes of the selected text by page, in PDF points. */
export function selectedRects(bridge: Bridge): Map<number, { x: number; y: number; w: number; h: number }[]> {
  const out = new Map<number, { x: number; y: number; w: number; h: number }[]>()
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return out
  const range = sel.getRangeAt(0)
  const all = [...bridge.container.querySelectorAll<HTMLElement>('.page[data-page-number]')]
  const rects = [...range.getClientRects()]
  const byPage = new Map<number, PxRect[]>()
  for (const r of rects) {
    if (r.width < 1 || r.height < 1) continue
    const cx = r.left + r.width / 2
    const cy = r.top + r.height / 2
    for (const el of all) {
      const b = el.getBoundingClientRect()
      if (cx < b.left || cx > b.right || cy < b.top || cy > b.bottom) continue
      const n = Number(el.dataset.pageNumber)
      const left = r.left - (b.left + el.clientLeft)
      const top = r.top - (b.top + el.clientTop)
      byPage.set(n, [...(byPage.get(n) ?? []), { left, top, width: r.width, height: r.height }])
      break
    }
  }
  for (const [n, list] of byPage) {
    const vp = bridge.viewer.getPageView(n - 1)?.viewport
    if (!vp) continue
    out.set(n, mergeLineRects(list).map((p) => pxRectToPdf(vp, p)))
  }
  return out
}

/** Makes marks from the current text selection. */
export function markSelection(d: PdfDoc, bridge: Bridge, kind: 'highlight' | 'underline' | 'strike' | 'note' | 'redact'): number {
  const sel = selectedRects(bridge)
  if (sel.size === 0) return 0
  const ui = usePdfUi.getState()
  for (const [page, rects] of sel) {
    if (kind === 'redact') addMark(d.id, { kind: 'redact', page, rects, reason: ui.reason })
    else if (kind === 'note') {
      const r = rects[0]
      void promptText('Note', 'What do you want to say?').then((text) => text && addMark(d.id, { kind: 'note', page, at: { x: Math.max(4, r.x - 22), y: r.y + r.h }, text, color: 'yellow' }))
    } else addMark(d.id, { kind, page, rects, color: ui.color })
  }
  window.getSelection()?.removeAllRanges()
  return sel.size
}

function SelectionStrip({ d }: { d: PdfDoc }): JSX.Element | null {
  const bridge = useBridge((s) => s.current)
  const [at, setAt] = useState<Selected | null>(null)
  const tool = usePdfUi((s) => s.tool)
  const variant = usePdfUi((s) => s.variant)
  const locked = !!d.locked

  useEffect(() => {
    if (!bridge || bridge.id !== d.id) return
    let t: number | undefined
    const update = (): void => {
      const sel = window.getSelection()
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !bridge.container.contains(sel.anchorNode) || !sel.anchorNode?.parentElement?.closest('.textLayer')) {
        setAt(null)
        return
      }
      const r = sel.getRangeAt(0).getBoundingClientRect()
      setAt({ x: r.left + r.width / 2, y: r.bottom + 6 })
    }
    const on = (): void => {
      window.clearTimeout(t)
      t = window.setTimeout(update, 60)
    }
    document.addEventListener('selectionchange', on)
    return () => {
      document.removeEventListener('selectionchange', on)
      window.clearTimeout(t)
    }
  }, [bridge, d.id])

  // The Highlight tool marks a selection as soon as the pointer is let go.
  useEffect(() => {
    if (!bridge || bridge.id !== d.id || tool !== 'highlight' || locked) return
    const up = (): void => void window.setTimeout(() => markSelection(d, bridge, variant), 0)
    bridge.container.addEventListener('mouseup', up)
    return () => bridge.container.removeEventListener('mouseup', up)
  }, [bridge, d, tool, variant, locked])

  if (!at || !bridge || bridge.id !== d.id) return null
  const run = (kind: 'highlight' | 'note' | 'redact'): void => {
    markSelection(d, bridge, kind === 'highlight' ? variant : kind)
    setAt(null)
  }
  const copy = (): void => {
    const text = window.getSelection()?.toString() ?? ''
    if (!document.execCommand('copy')) void navigator.clipboard?.writeText(text).catch(() => undefined)
    setAt(null)
  }
  const why = d.locked ?? ''
  return (
    <div className="selection-strip" role="toolbar" aria-label="Selected text" style={{ left: at.x, top: at.y }} onMouseDown={(e) => e.preventDefault()} data-selection-strip>
      <button type="button" className="btn sm" disabled={locked} title={why} data-strip="highlight" onClick={() => run('highlight')}>
        <Highlighter />
        Highlight
      </button>
      <button type="button" className="btn sm" disabled={locked} title={why} data-strip="note" onClick={() => run('note')}>
        <StickyNote />
        Note
      </button>
      <button type="button" className="btn sm" disabled={locked} title={why} data-strip="redact" onClick={() => run('redact')}>
        <TextCursorInput />
        Mark for redaction
      </button>
      <button type="button" className="btn sm" data-strip="copy" onClick={copy}>
        <CopyIcon />
        Copy
      </button>
    </div>
  )
}

