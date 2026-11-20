// The signature pad: draw, type (in the script font that ships with Press) or load a picture, or pick a saved
// signature or initials. The result is a PNG; it is placed on the page as a movable box and drawn into the page
// content on save (see src/shared/pdf/sign.ts). It is a picture of a signature, not a certificate signature.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Trash } from 'lucide-react'
import { create } from 'zustand'
import type { SavedSignature } from '@shared/api'
import { Modal } from '../../ui/dialogs'
import { Toggle } from '../../ui/Toggle'
import { notify } from '../../store/notices'
import { curvePath, smoothStroke } from './geometry'

const usePad = create<{ open: boolean; resolve: ((png: Uint8Array | null) => void) | null }>(() => ({ open: false, resolve: null }))

/** Opens the pad. Resolves with a PNG, or null when it is closed without one. */
export function openSignaturePad(): Promise<Uint8Array | null> {
  return new Promise((resolve) => usePad.setState({ open: true, resolve }))
}

function finish(png: Uint8Array | null): void {
  const r = usePad.getState().resolve
  usePad.setState({ open: false, resolve: null })
  r?.(png)
}

const FONT = 'Press Script'
let fontReady: Promise<void> | null = null
function loadFont(): Promise<void> {
  fontReady ??= (async () => {
    const face = new FontFace(FONT, 'url(press-res://fonts/Caveat-VariableFont_wght.ttf)', { weight: '400 700' })
    await face.load()
    document.fonts.add(face)
  })().catch(() => undefined)
  return fontReady
}

const toPng = (c: HTMLCanvasElement): Promise<Uint8Array> =>
  new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? void b.arrayBuffer().then((buf) => resolve(new Uint8Array(buf))) : reject(new Error('The picture could not be made.'))), 'image/png')
  )

/** Crops transparent margins off a canvas and leaves a small border. */
function trim(src: HTMLCanvasElement, pad = 6): HTMLCanvasElement {
  const ctx = src.getContext('2d') as CanvasRenderingContext2D
  const { width, height } = src
  const data = ctx.getImageData(0, 0, width, height).data
  let [x0, y0, x1, y1] = [width, height, -1, -1]
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
    }
  }
  if (x1 < 0) return src
  const out = document.createElement('canvas')
  out.width = x1 - x0 + 1 + pad * 2
  out.height = y1 - y0 + 1 + pad * 2
  out.getContext('2d')?.drawImage(src, x0, y0, x1 - x0 + 1, y1 - y0 + 1, pad, pad, x1 - x0 + 1, y1 - y0 + 1)
  return out
}

type Tab = 'draw' | 'type' | 'image' | 'saved'

export function SignaturePadHost(): JSX.Element | null {
  const open = usePad((s) => s.open)
  return open ? <Pad /> : null
}

/** An object URL for some bytes, freed when the component goes. */
function useUrl(bytes: Uint8Array | null): string | null {
  const url = useMemo(() => (bytes ? URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/png' })) : null), [bytes])
  useEffect(() => () => (url ? URL.revokeObjectURL(url) : undefined), [url])
  return url
}

function SavedImage({ png }: { png: Uint8Array }): JSX.Element {
  const url = useUrl(png)
  return <img alt="" src={url ?? undefined} />
}

function Pad(): JSX.Element {
  const [tab, setTab] = useState<Tab>('draw')
  const [saved, setSaved] = useState<SavedSignature[]>([])
  const [keep, setKeep] = useState(false)
  const [kind, setKind] = useState<'signature' | 'initials'>('signature')
  const [name, setName] = useState('')
  const [typed, setTyped] = useState('')
  const [picture, setPicture] = useState<Uint8Array | null>(null)
  const [strokes, setStrokes] = useState<{ x: number; y: number }[][]>([])
  const live = useRef<{ x: number; y: number }[] | null>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const preview = useRef<HTMLCanvasElement>(null)
  const pictureUrl = useUrl(picture)

  useEffect(() => {
    void window.press.signatures
      .list()
      .then((list) => {
        setSaved(list)
        if (list.length > 0) setTab('saved')
      })
      .catch(() => undefined)
    void loadFont()
  }, [])

  // Draw the strokes on the pad.
  const paint = (): void => {
    const c = canvas.current
    const ctx = c?.getContext('2d')
    if (!c || !ctx) return
    ctx.clearRect(0, 0, c.width, c.height)
    ctx.strokeStyle = '#111'
    ctx.lineWidth = 3
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    for (const s of live.current ? [...strokes, live.current] : strokes) ctx.stroke(new Path2D(curvePath(smoothStroke(s))))
  }
  useEffect(paint, [strokes, tab]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (tab !== 'type') return
    void loadFont().then(() => {
      const c = preview.current
      const ctx = c?.getContext('2d')
      if (!c || !ctx) return
      ctx.clearRect(0, 0, c.width, c.height)
      ctx.fillStyle = '#111'
      ctx.font = `64px "${FONT}"`
      ctx.textBaseline = 'middle'
      ctx.fillText(typed || '', 14, c.height / 2)
    })
  }, [typed, tab])

  const at = (e: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const r = e.currentTarget.getBoundingClientRect()
    return { x: ((e.clientX - r.left) * e.currentTarget.width) / r.width, y: ((e.clientY - r.top) * e.currentTarget.height) / r.height }
  }

  const make = async (): Promise<Uint8Array | null> => {
    if (tab === 'draw') {
      if (strokes.length === 0) return null
      const c = document.createElement('canvas')
      c.width = canvas.current?.width ?? 640
      c.height = canvas.current?.height ?? 200
      const ctx = c.getContext('2d') as CanvasRenderingContext2D
      ctx.strokeStyle = '#111'
      ctx.lineWidth = 3
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      for (const s of strokes) ctx.stroke(new Path2D(curvePath(smoothStroke(s))))
      return toPng(trim(c))
    }
    if (tab === 'type') {
      if (!typed.trim()) return null
      await loadFont()
      const c = document.createElement('canvas')
      const probe = c.getContext('2d') as CanvasRenderingContext2D
      probe.font = `160px "${FONT}"`
      c.width = Math.ceil(probe.measureText(typed).width) + 40
      c.height = 260
      const ctx = c.getContext('2d') as CanvasRenderingContext2D
      ctx.fillStyle = '#111'
      ctx.font = `160px "${FONT}"`
      ctx.textBaseline = 'middle'
      ctx.fillText(typed, 20, c.height / 2)
      return toPng(trim(c))
    }
    if (tab === 'image' && picture) {
      const bmp = await createImageBitmap(new Blob([picture as BlobPart]))
      const c = document.createElement('canvas')
      c.width = bmp.width
      c.height = bmp.height
      c.getContext('2d')?.drawImage(bmp, 0, 0)
      bmp.close()
      return toPng(c)
    }
    return null
  }

  const use = async (): Promise<void> => {
    let png: Uint8Array | null
    try {
      png = await make()
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e))
      return
    }
    if (!png) {
      notify('warn', tab === 'draw' ? 'Draw your signature first.' : tab === 'type' ? 'Type your name first.' : 'Choose a picture first.')
      return
    }
    if (keep) {
      try {
        await window.press.signatures.save(name, kind, png)
      } catch (e) {
        notify('error', e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
      }
    }
    finish(png)
  }

  const choosePicture = async (): Promise<void> => {
    const paths = await window.press.pdf.pick('image')
    if (!paths?.[0]) return
    try {
      setPicture((await window.press.pdf.read(paths[0])).bytes)
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e))
    }
  }

  const tabs: { id: Tab; label: string }[] = [
    { id: 'saved', label: 'Saved' },
    { id: 'draw', label: 'Draw' },
    { id: 'type', label: 'Type' },
    { id: 'image', label: 'Picture' }
  ]
  return (
    <Modal
      title="Signature"
      wide
      onClose={() => finish(null)}
      head={
        <span className="ptabs" role="tablist">
          {tabs.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'tab lit' : 'tab'} data-pad-tab={t.id} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </span>
      }
      actions={
        <>
          <button type="button" className="btn" onClick={() => finish(null)}>
            Cancel
          </button>
          {tab !== 'saved' && (
            <button type="button" className="btn primary" data-pad-use onClick={() => void use()}>
              Use this signature
            </button>
          )}
        </>
      }
    >
      <p className="fine" data-pad-note>
        This is a picture of your signature, not a certificate signature.
      </p>
      {tab === 'draw' && (
        <>
          <canvas
            ref={canvas}
            className="sigpad"
            data-pad-canvas
            width={640}
            height={200}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              live.current = [at(e)]
              paint()
            }}
            onPointerMove={(e) => {
              if (!live.current) return
              live.current.push(at(e))
              paint()
            }}
            onPointerUp={() => {
              const stroke = live.current
              live.current = null
              if (stroke && stroke.length > 1) setStrokes((s) => [...s, stroke])
            }}
          />
          <button type="button" className="btn sm" disabled={strokes.length === 0} onClick={() => setStrokes([])}>
            Clear
          </button>
        </>
      )}
      {tab === 'type' && (
        <>
          <input className="field" aria-label="Your name" placeholder="Type your name" value={typed} onChange={(e) => setTyped(e.target.value)} data-pad-typed />
          <canvas ref={preview} className="sigpad" width={640} height={120} />
        </>
      )}
      {tab === 'image' && (
        <>
          <button type="button" className="btn" onClick={() => void choosePicture()}>
            Choose a picture...
          </button>
          {pictureUrl ? <img className="sigpic" alt="Chosen signature" src={pictureUrl} /> : <p className="hint">A PNG or JPG of your signature on a plain background.</p>}
        </>
      )}
      {tab === 'saved' && (
        <ul className="sigs" data-saved-signatures>
          {saved.length === 0 && <li className="hint">Nothing saved yet. Draw, type or load a signature and turn on Save for later.</li>}
          {saved.map((s) => (
            <li key={s.id}>
              <button type="button" className="sigbtn" data-saved-signature={s.id} onClick={() => finish(s.png)}>
                <SavedImage png={s.png} />
                <span>{s.name}</span>
                <span className="cap">{s.kind}</span>
              </button>
              <button
                type="button"
                className="iconbtn"
                aria-label={`Delete ${s.name}`}
                title="Delete"
                onClick={() => void window.press.signatures.remove(s.id).then(() => setSaved((l) => l.filter((x) => x.id !== s.id)))}
              >
                <Trash />
              </button>
            </li>
          ))}
        </ul>
      )}
      {tab !== 'saved' && (
        <div className="stack">
          <Toggle label="Save for later (encrypted on this PC)" on={keep} onChange={setKeep} />
          {keep && (
            <div className="row2">
              <input className="field" aria-label="Name" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
              <select className="field" aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as 'signature' | 'initials')}>
                <option value="signature">Signature</option>
                <option value="initials">Initials</option>
              </select>
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}
