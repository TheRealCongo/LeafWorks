// The marks over each page: pending highlights, notes, text boxes, ink, stamps, signatures, filled-in marks and
// redaction marks, drawn from the store, plus the layer that catches the pointer while a tool is active. One host
// element per rendered page is added to pdf.js's page element; pdf.js removes unknown children when it redraws a
// page, so the host is made again after every `pagerendered`.
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Trash2 } from 'lucide-react'
import type { Rect } from '@shared/pdf/types'
import { addField, freeFieldName, listFields } from '@shared/pdf/forms'
import { addMark, isHighlight, pdfDoc, removeMarks, transform, updateMark, usePdfs, type BoxMark, type Mark } from '../../store/pdfs'
import { setUi, usePdfUi, type FieldKind, type FillKind } from '../../store/pdfUi'
import { promptText } from '../../ui/dialogs'
import { notify } from '../../store/notices'
import { curvePath, pdfRectToPx, pxPointToPdf, pxRectToPdf, rectFromCorners, shapePath, smoothStroke, textBoxSize, type PxRect, type ViewportLike } from './geometry'
import { useBridge, type Bridge } from './viewerBridge'
import { addLinkAt } from './dialogs/Links'
import { TextEdit, lineAt } from './TextEdit'
import type { TextLine } from '@shared/pdf/editText'

// Highlight colours as the page shows them (the file gets the named colour, see src/shared/pdf/annotate.ts).
const SHOWN: Record<string, string> = { yellow: '255,235,59', green: '140,230,115', blue: '128,191,255', pink: '255,153,204', orange: '255,179,77', red: '229,51,51', black: '0,0,0' }
const rgb = (name: string): string => SHOWN[name] ?? SHOWN.yellow
/** Shapes are drawn in red while the colour is still the highlighter's yellow, as underlines are. */
const shapeColor = (name: string): string => (name === 'yellow' ? 'red' : name)
/** Pixels per point; a turned page swaps x and y, so measure the length, not the x step. */
const pxPerPoint = (vp: ViewportLike): number => {
  const [a, b] = [vp.convertToViewportPoint(0, 0), vp.convertToViewportPoint(1, 0)]
  return Math.hypot(b[0] - a[0], b[1] - a[1])
}

const STAMP_COLORS: Record<string, string> = { APPROVED: '26,128,51', REVIEWED: '38,102,191', DRAFT: '102,102,102', 'NOT APPROVED': '191,38,38' }

/** The pages that have a host element, kept up to date as pdf.js draws and redraws pages. */
function useHosts(bridge: Bridge | null): Map<number, HTMLElement> {
  const [hosts, setHosts] = useState<Map<number, HTMLElement>>(new Map())
  useEffect(() => {
    if (!bridge) {
      setHosts(new Map())
      return
    }
    const { viewer, bus } = bridge
    const hostsRef = { current: new Map<number, HTMLElement>() }
    const ensure = (n: number): void => {
      const view = viewer.getPageView(n - 1)
      const div = view?.div as HTMLElement | undefined
      if (!div) return
      let host = div.querySelector<HTMLElement>(':scope > .press-overlay')
      if (host && hostsRef.current.get(n) === host) return
      if (!host) {
        host = document.createElement('div')
        host.className = 'press-overlay'
        host.dataset.overlayPage = String(n)
        div.appendChild(host)
      }
      hostsRef.current = new Map(hostsRef.current).set(n, host)
      setHosts(hostsRef.current)
    }
    const onRendered = (e: { pageNumber: number }): void => ensure(e.pageNumber)
    bus.on('pagerendered', onRendered as never)
    for (let n = 1; n <= bridge.doc.numPages; n++) if (viewer.getPageView(n - 1)?.renderingState) ensure(n)
    return () => {
      bus.off('pagerendered', onRendered as never)
      for (const h of hostsRef.current.values()) h.remove()
    }
  }, [bridge])
  return hosts
}

export function Overlays({ docId }: { docId: string }): JSX.Element | null {
  const bridge = useBridge((s) => s.current)
  const mine = bridge && bridge.id === docId ? bridge : null
  const hosts = useHosts(mine)
  const pending = usePdfs((s) => s.docs.find((d) => d.id === docId)?.pending)
  if (!mine || !pending) return null
  return (
    <>
      {[...hosts].map(([n, el]) => createPortal(<PageLayer key={n} docId={docId} page={n} bridge={mine} marks={pending.filter((m) => m.page === n)} />, el, `p${n}`))}
    </>
  )
}

// ---------------------------------------------------------------- one page

function PageLayer({ docId, page, bridge, marks }: { docId: string; page: number; bridge: Bridge; marks: Mark[] }): JSX.Element | null {
  useBridge((s) => s.tick)
  const tool = usePdfUi((s) => s.tool)
  const view = bridge.viewer.getPageView(page - 1)
  const vp = view?.viewport as ViewportLike | undefined
  const [ink, setInk] = useState<{ x: number; y: number }[] | null>(null)
  const [band, setBand] = useState<PxRect | null>(null)
  const [drag, setDrag] = useState<{ from: { x: number; y: number }; to: { x: number; y: number } } | null>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  const [editing, setEditing] = useState<TextLine | null>(null)
  if (!vp) return null

  const local = (e: ReactPointerEvent<HTMLElement>): { x: number; y: number } => {
    const r = e.currentTarget.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const capturing = tool !== 'select' && tool !== 'highlight'

  const onDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    const p = local(e)
    if (tool === 'ink') {
      e.currentTarget.setPointerCapture(e.pointerId)
      setInk([p])
    } else if (tool === 'redact' || tool === 'link') {
      e.currentTarget.setPointerCapture(e.pointerId)
      start.current = p
      setBand(rectFromCorners(p, p))
    } else if (tool === 'shape') {
      e.currentTarget.setPointerCapture(e.pointerId)
      setDrag({ from: p, to: p })
    } else if (tool === 'edittext') {
      void lineAt(docId, page, pxPointToPdf(vp, p.x, p.y)).then((l) => {
        if (l) setEditing(l)
        else notify('info', 'There is no text to edit there. Click a line of text.')
      })
    } else {
      void place(tool, docId, page, vp, p)
    }
  }
  const onMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const p = local(e)
    if (ink) setInk((s) => (s ? [...s, p] : s))
    else if (band && start.current) setBand(rectFromCorners(start.current, p))
    else if (drag) setDrag((s) => (s ? { ...s, to: p } : s))
  }
  const onUp = (): void => {
    if (ink) {
      const points = smoothStroke(ink).map((p) => pxPointToPdf(vp, p.x, p.y))
      setInk(null)
      if (points.length >= 2) {
        const ui = usePdfUi.getState()
        addMark(docId, { kind: 'ink', page, strokes: [points], color: ui.color === 'yellow' ? 'black' : ui.color, width: ui.inkWidth })
      }
    } else if (band) {
      const b = band
      setBand(null)
      start.current = null
      if (b.width >= 4 && b.height >= 4) {
        if (tool === 'link') void addLinkAt(docId, page, pxRectToPdf(vp, b))
        else addMark(docId, { kind: 'redact', page, rects: [pxRectToPdf(vp, b)], reason: usePdfUi.getState().reason })
      }
    } else if (drag) {
      const g = drag
      setDrag(null)
      const ui = usePdfUi.getState()
      const [w, h] = [Math.abs(g.to.x - g.from.x), Math.abs(g.to.y - g.from.y)]
      const big = ui.shape === 'line' || ui.shape === 'arrow' ? Math.hypot(w, h) >= 4 : w >= 4 && h >= 4
      if (big) addMark(docId, { kind: 'shape', page, shape: ui.shape, from: pxPointToPdf(vp, g.from.x, g.from.y), to: pxPointToPdf(vp, g.to.x, g.to.y), color: shapeColor(ui.color), width: ui.inkWidth })
    }
  }

  return (
    <>
      {marks.map((m) => (
        <MarkView key={m.id} docId={docId} mark={m} vp={vp} />
      ))}
      {ink && (
        <svg className="press-live" aria-hidden="true">
          <path d={curvePath(ink)} fill="none" stroke={`rgb(${rgb(usePdfUi.getState().color === 'yellow' ? 'black' : usePdfUi.getState().color)})`} strokeWidth={usePdfUi.getState().inkWidth * pxPerPoint(vp)} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
      {drag && (
        <svg className="press-live" aria-hidden="true" data-shape-live>
          <path d={shapePath(usePdfUi.getState().shape, drag.from, drag.to, usePdfUi.getState().inkWidth, pxPerPoint(vp))} fill="none" stroke={`rgb(${rgb(shapeColor(usePdfUi.getState().color))})`} strokeWidth={usePdfUi.getState().inkWidth * pxPerPoint(vp)} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
      {band && <div className={tool === 'link' ? 'press-band link' : 'press-band'} style={{ left: band.left, top: band.top, width: band.width, height: band.height }} />}
      {capturing && <div className={`press-capture tool-${tool}`} data-capture={page} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} />}
      {editing && tool === 'edittext' && <TextEdit key={editing.id} docId={docId} line={editing} vp={vp} scale={pxPerPoint(vp)} onDone={() => setEditing(null)} />}
    </>
  )
}

/** Places a one-click tool's mark where the page was clicked. */
async function place(tool: string, docId: string, page: number, vp: ViewportLike, at: { x: number; y: number }): Promise<void> {
  const pt = pxPointToPdf(vp, at.x, at.y)
  const ui = usePdfUi.getState()
  if (tool === 'note') {
    const text = await promptText('Note', 'What do you want to say?')
    if (text) addMark(docId, { kind: 'note', page, at: pt, text, color: 'yellow' })
  } else if (tool === 'text') {
    const text = await promptText('Free text', 'Text to place on the page')
    if (!text) return
    const size = textBoxSize(text)
    addMark(docId, { kind: 'text', page, rect: { x: pt.x, y: pt.y - size.h, w: size.w, h: size.h }, text, color: ui.color === 'yellow' ? 'black' : ui.color })
    setUi({ tool: 'select' })
  } else if (tool === 'stamp') {
    if (!ui.stamp) return
    const rect = ui.stamp.image ? await imageBox(ui.stamp.image, pt, 160) : { x: pt.x - 90, y: pt.y - 27, w: 180, h: 54 }
    addMark(docId, { kind: 'stamp', page, rect, label: ui.stamp.label, image: ui.stamp.image })
    setUi({ tool: 'select' })
  } else if (tool === 'signature') {
    if (!ui.signature) {
      notify('info', 'Choose or draw a signature first, with the Signature button.')
      return
    }
    addMark(docId, { kind: 'signature', page, rect: await imageBox(ui.signature, pt, 160), png: ui.signature })
    setUi({ tool: 'select', signature: null })
  } else if (tool === 'fill') {
    await placeFill(docId, page, pt, ui.fill)
  } else if (tool === 'field') {
    await placeField(docId, page, pt, ui.fieldKind)
  }
}

/** Adds a form field where the page was clicked (its top left corner), after asking its name (and a list's choices). */
async function placeField(docId: string, page: number, pt: { x: number; y: number }, kind: FieldKind): Promise<void> {
  const d = pdfDoc(docId)
  if (!d) return
  const name = await promptText('Add a form field', 'Name of the field (what a form-filling program shows)', freeFieldName(await listFields(d.bytes).catch(() => []), kind), 'Add')
  if (!name?.trim()) return
  let options: string[] | undefined
  if (kind === 'dropdown') {
    const list = await promptText('Choices', 'The choices, with commas between them', '', 'Add')
    if (!list) return
    options = list.split(',')
  }
  const size = kind === 'checkbox' ? { w: 14, h: 14 } : kind === 'dropdown' ? { w: 140, h: 20 } : { w: 200, h: 20 }
  const rect = { x: pt.x, y: pt.y - size.h, ...size }
  await transform(docId, 'Add a form field', (b) => addField(b, { kind, name, page, rect, options }), { cancellable: false })
  setUi({ tool: 'select' })
}

async function placeFill(docId: string, page: number, pt: { x: number; y: number }, kind: FillKind): Promise<void> {
  if (kind === 'check' || kind === 'cross') {
    addMark(docId, { kind: 'burn', page, burn: kind, rect: { x: pt.x - 7, y: pt.y - 7, w: 14, h: 14 } })
  } else if (kind === 'date') {
    addMark(docId, { kind: 'burn', page, burn: 'date', rect: { x: pt.x, y: pt.y - 14, w: 90, h: 16 } })
  } else {
    const text = await promptText('Text', 'Text to write on the page')
    if (text) addMark(docId, { kind: 'burn', page, burn: 'text', text, rect: { x: pt.x, y: pt.y - 16, w: Math.max(40, Math.min(300, text.length * 6.5 + 8)), h: 18 } })
  }
}

/** A box of `width` points centred on `pt`, with the picture's own proportions. */
async function imageBox(png: Uint8Array, pt: { x: number; y: number }, width: number): Promise<Rect> {
  let ratio = 0.4
  try {
    const bmp = await createImageBitmap(new Blob([png as BlobPart]))
    ratio = bmp.height / bmp.width
    bmp.close()
  } catch {
    // Unreadable pictures get a default shape; the writer reports the real problem on save.
  }
  return { x: pt.x - width / 2, y: pt.y - (width * ratio) / 2, w: width, h: width * ratio }
}

// ---------------------------------------------------------------- the marks

const urls = new WeakMap<Uint8Array, string>()
function pictureUrl(bytes: Uint8Array): string {
  let u = urls.get(bytes)
  if (!u) {
    u = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/png' }))
    urls.set(bytes, u)
  }
  return u
}

function MarkView({ docId, mark: m, vp }: { docId: string; mark: Mark; vp: ViewportLike }): JSX.Element | null {
  const scale = pxPerPoint(vp)
  const px = (r: Rect): PxRect => pdfRectToPx(vp, r)
  const style = (r: PxRect, extra: CSSProperties = {}): CSSProperties => ({ left: r.left, top: r.top, width: r.width, height: r.height, ...extra })
  const common = { 'data-mark': m.id, 'data-mark-kind': m.kind, title: `${m.author}` }

  if (isHighlight(m)) {
    return (
      <>
        {m.rects.map((r, i) => (
          <div key={i} className={`press-mark ${m.kind}`} {...common} style={style(px(r), m.kind === 'highlight' ? { background: `rgba(${rgb(m.color)},0.45)` } : { color: `rgb(${rgb(m.color === 'yellow' ? 'red' : m.color)})` })} />
        ))}
      </>
    )
  }
  if (m.kind === 'redact') {
    const showReason = usePdfUi.getState().showReasons
    return (
      <>
        {m.rects.map((r, i) => (
          <div key={i} className="press-mark redact" {...common} title={`Marked for redaction: ${m.reason}`} style={style(px(r))}>
            {showReason && i === 0 && <span>{m.reason}</span>}
          </div>
        ))}
      </>
    )
  }
  if (m.kind === 'shape') {
    const [ax, ay] = vp.convertToViewportPoint(m.from.x, m.from.y)
    const [bx, by] = vp.convertToViewportPoint(m.to.x, m.to.y)
    return (
      <svg className="press-live" aria-hidden="true" {...{ 'data-mark': m.id, 'data-mark-kind': 'shape', 'data-shape': m.shape }}>
        <path d={shapePath(m.shape, { x: ax, y: ay }, { x: bx, y: by }, m.width, scale)} fill="none" stroke={`rgb(${rgb(m.color)})`} strokeWidth={m.width * scale} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  if (m.kind === 'ink') {
    return (
      <svg className="press-live" aria-hidden="true" {...{ 'data-mark': m.id, 'data-mark-kind': 'ink' }}>
        {m.strokes.map((s, i) => (
          <path key={i} d={curvePath(s.map((p) => ({ x: vp.convertToViewportPoint(p.x, p.y)[0], y: vp.convertToViewportPoint(p.x, p.y)[1] })))} fill="none" stroke={`rgb(${rgb(m.color)})`} strokeWidth={m.width * scale} strokeLinecap="round" strokeLinejoin="round" />
        ))}
      </svg>
    )
  }
  if (m.kind === 'note') {
    const [x, y] = vp.convertToViewportPoint(m.at.x, m.at.y)
    return (
      <button
        type="button"
        className="press-mark note"
        {...common}
        title={`${m.author}: ${m.text}`}
        style={{ left: x, top: y, width: 18 * scale, height: 18 * scale }}
        onClick={() => {
          void promptText('Note', 'Edit the note', m.text).then((t) => t && updateMark(docId, m.id, { text: t }))
        }}
      />
    )
  }
  const rect = m.rect
  const commit = (r: PxRect): void => updateMark(docId, m.id, { rect: pxRectToPdf(vp, r) })
  const remove = (): void => removeMarks(docId, [m.id])
  if (m.kind === 'text') {
    return (
      <PlacedBox px={px(rect)} onCommit={commit} onRemove={remove} className="text" mark={m}>
        <span style={{ fontSize: 12 * scale, color: `rgb(${rgb(m.color)})` }}>{m.text}</span>
      </PlacedBox>
    )
  }
  if (m.kind === 'stamp') {
    return (
      <PlacedBox px={px(rect)} onCommit={commit} onRemove={remove} className="stamp" mark={m}>
        {m.image ? (
          <img src={pictureUrl(m.image)} alt="" draggable={false} />
        ) : (
          <span style={{ color: `rgb(${STAMP_COLORS[(m.label ?? '').toUpperCase()] ?? '102,102,102'})`, borderColor: `rgb(${STAMP_COLORS[(m.label ?? '').toUpperCase()] ?? '102,102,102'})`, fontSize: 18 * scale }}>
            {m.label}
            <small style={{ fontSize: 8 * scale }}>{m.author}</small>
          </span>
        )}
      </PlacedBox>
    )
  }
  if (m.kind === 'signature') {
    return (
      <PlacedBox px={px(rect)} onCommit={commit} onRemove={remove} className="signature" mark={m}>
        <img src={pictureUrl(m.png)} alt="Signature" draggable={false} />
      </PlacedBox>
    )
  }
  // A mark burned in on a form with no fields.
  return (
    <PlacedBox px={px(rect)} onCommit={commit} onRemove={remove} className={`burn ${m.burn}`} mark={m}>
      <span style={{ fontSize: Math.max(8, rect.h * 0.75 * scale) }}>{m.burn === 'check' ? '✓' : m.burn === 'cross' ? '✗' : m.burn === 'date' ? (m.text ?? new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })) : m.text}</span>
    </PlacedBox>
  )
}

/** A box that can be dragged and resized until the file is saved, and removed with Delete or its button. */
function PlacedBox({ px, onCommit, onRemove, className, mark, children }: { px: PxRect; onCommit: (r: PxRect) => void; onRemove: () => void; className: string; mark: BoxMark; children: ReactNode }): JSX.Element {
  const [live, setLive] = useState<PxRect | null>(null)
  const drag = useRef<{ mode: 'move' | 'size'; x: number; y: number; base: PxRect } | null>(null)
  /** The box as dragged so far; read when the pointer is let go, which can come before the next render. */
  const liveRef = useRef<PxRect | null>(null)
  const r = live ?? px
  const begin = (mode: 'move' | 'size') => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { mode, x: e.clientX, y: e.clientY, base: px }
  }
  const move = (e: ReactPointerEvent<HTMLElement>): void => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    const next = d.mode === 'move' ? { ...d.base, left: d.base.left + dx, top: d.base.top + dy } : { ...d.base, width: Math.max(12, d.base.width + dx), height: Math.max(8, d.base.height + dy) }
    liveRef.current = next
    setLive(next)
  }
  const end = (): void => {
    const was = drag.current
    const rect = liveRef.current
    drag.current = null
    liveRef.current = null
    if (was && rect && (rect.left !== px.left || rect.top !== px.top || rect.width !== px.width || rect.height !== px.height)) onCommit(rect)
    setLive(null)
  }
  return (
    <div
      className={`press-mark placed ${className}`}
      data-mark={mark.id}
      data-mark-kind={mark.kind}
      title={`${mark.author}. Drag to move; Delete removes it.`}
      tabIndex={0}
      style={{ left: r.left, top: r.top, width: r.width, height: r.height }}
      onPointerDown={begin('move')}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={(e) => {
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault()
          e.stopPropagation()
          onRemove()
        }
      }}
    >
      {children}
      <button type="button" className="press-remove" aria-label="Remove" title="Remove" onPointerDown={(e) => e.stopPropagation()} onClick={onRemove}>
        <Trash2 />
      </button>
      <span className="press-size" onPointerDown={begin('size')} onPointerMove={move} onPointerUp={end} onPointerCancel={end} />
    </div>
  )
}

/** The marks on a page, for tests and the notes list: how many of each kind. */
export function countMarks(docId: string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const m of pdfDoc(docId)?.pending ?? []) out[m.kind] = (out[m.kind] ?? 0) + 1
  return out
}
