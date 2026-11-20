// The Pages pane: thumbnails of every page (drawn when they come into view), page operations on the selection,
// the document outline (editable), and attachments and layers when the file has them.
import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { ArrowLeftRight, Copy, Crop, FilePlus, Files, Layers as LayersIcon, Paperclip, Plus, RotateCcw, RotateCw, Scissors, Trash, Pencil as RenameIcon, Download } from 'lucide-react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { readOutline } from '@shared/pdf/outline'
import { setOutline, type OutlineItem } from '@shared/pdf/finish'
import { Pane } from '../../ui/Pane'
import { notify } from '../../store/notices'
import { transform, usePdfs, type PdfDoc } from '../../store/pdfs'
import { setSelection, setUi, usePdfUi } from '../../store/pdfUi'
import { promptText } from '../../ui/dialogs'
import { openDialog } from './dialogs/host'
import { deleteSelected, insertBlank, insertFromFile, movePagesPrompt, movePagesTo, rotatePages, targetPages } from './pageActions'
import { dropBefore, rangeBetween } from './pageSelect'
import { useBridge, type Bridge } from './viewerBridge'

const THUMB_W = 132

// ---------------------------------------------------------------- the drawing queue

interface Job {
  key: string
  run: () => Promise<void>
}
const queue: Job[] = []
let running = 0
let openedAt = 0

function pump(): void {
  while (running < 2 && queue.length > 0) {
    const job = queue.shift() as Job
    running++
    void job.run().finally(() => {
      running--
      if (queue.length === 0 && running === 0) done()
      else pump()
    })
  }
}

/** The first time the queue empties after a file opens, the visible thumbnails are all there. */
function done(): void {
  const m = usePdfUi.getState().metrics
  if (m.thumbsMs === null && m.firstPageAt !== null) setUi({ metrics: { ...m, thumbsMs: Math.max(0, Math.round(performance.now() - m.firstPageAt)) } })
}

function enqueue(job: Job): () => void {
  queue.push(job)
  pump()
  return () => {
    const i = queue.indexOf(job)
    if (i >= 0) queue.splice(i, 1)
  }
}

function Thumb({ doc, n, version, selected, onClick, onDragStart, onDragOver, onDrop, marker }: ThumbProps): JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const [drawn, setDrawn] = useState(false)
  useEffect(() => {
    const el = box.current
    if (!el) return
    let cancel: (() => void) | null = null
    let gone = false
    const obs = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((e) => e.isIntersecting)
        if (!visible) {
          cancel?.()
          cancel = null
          return
        }
        if (drawn || cancel) return
        if (openedAt === 0) openedAt = performance.now()
        cancel = enqueue({
          key: `${version}:${n}`,
          run: async () => {
            try {
              const page = await doc.getPage(n)
              const vp0 = page.getViewport({ scale: 1 })
              const dpr = Math.min(2, window.devicePixelRatio || 1)
              const vp = page.getViewport({ scale: (THUMB_W / vp0.width) * dpr })
              const c = canvas.current
              if (!c || gone) return
              c.width = Math.floor(vp.width)
              c.height = Math.floor(vp.height)
              c.style.width = `${THUMB_W}px`
              c.style.height = `${Math.round((THUMB_W * vp0.height) / vp0.width)}px`
              const ctx = c.getContext('2d')
              if (!ctx) return
              await page.render({ canvas: c, canvasContext: ctx, viewport: vp, annotationMode: 0 }).promise
              page.cleanup()
              if (!gone) setDrawn(true)
            } catch {
              // A page that can't be drawn keeps its empty box; the viewer says why when it is opened.
            }
          }
        })
      },
      { root: el.closest('.thumb-list'), rootMargin: '200px 0px' }
    )
    obs.observe(el)
    return () => {
      gone = true
      obs.disconnect()
      cancel?.()
    }
  }, [doc, n, version, drawn])

  return (
    <div
      ref={box}
      className={['thumb', selected ? 'sel' : '', marker ? `drop-${marker}` : ''].filter(Boolean).join(' ')}
      data-thumb={n}
      data-thumb-drawn={drawn ? '1' : '0'}
      draggable
      role="option"
      aria-selected={selected}
      aria-label={`Page ${n}`}
      onClick={onClick}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <canvas ref={canvas} />
      <span className="num">{n}</span>
    </div>
  )
}

interface ThumbProps {
  doc: PDFDocumentProxy
  n: number
  version: number
  selected: boolean
  marker: 'before' | 'after' | null
  onClick: (e: ReactMouseEvent) => void
  onDragStart: (e: DragEvent) => void
  onDragOver: (e: DragEvent) => void
  onDrop: (e: DragEvent) => void
}

// ---------------------------------------------------------------- pages tab

function PagesTab({ d, bridge }: { d: PdfDoc; bridge: Bridge | null }): JSX.Element {
  const sel = usePdfUi((s) => s.selection[d.id]) ?? []
  const anchor = useRef(1)
  const [over, setOver] = useState<{ n: number; lower: boolean } | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const locked = !!d.locked
  const mine = bridge && bridge.id === d.id ? bridge : null

  useEffect(() => {
    openedAt = 0
  }, [d.path, d.id])

  // Keep the current page's thumbnail in view while reading.
  useEffect(() => {
    list.current?.querySelector(`[data-thumb="${d.page}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [d.page])

  const click = (n: number, e: ReactMouseEvent): void => {
    if (e.shiftKey) setSelection(d.id, rangeBetween(anchor.current, n))
    else if (e.ctrlKey || e.metaKey) setSelection(d.id, sel.includes(n) ? sel.filter((p) => p !== n) : [...sel, n])
    else {
      anchor.current = n
      setSelection(d.id, [n])
      if (mine) mine.viewer.currentPageNumber = n
    }
  }

  const dragging = useRef<number[]>([])
  const onDragStart = (n: number, e: DragEvent): void => {
    if (locked) {
      e.preventDefault()
      return
    }
    dragging.current = sel.includes(n) ? sel : [n]
    if (!sel.includes(n)) setSelection(d.id, [n])
    e.dataTransfer.setData('text/x-press-pages', JSON.stringify(dragging.current))
    e.dataTransfer.effectAllowed = 'move'
  }
  const onDragOver = (n: number, e: DragEvent): void => {
    if (locked || !e.dataTransfer.types.includes('text/x-press-pages')) return
    e.preventDefault()
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setOver({ n, lower: e.clientY > r.top + r.height / 2 })
  }
  const onDrop = (n: number, e: DragEvent): void => {
    e.preventDefault()
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const before = dropBefore(n, e.clientY > r.top + r.height / 2)
    setOver(null)
    void movePagesTo(d.id, dragging.current, before)
  }

  const onKey = (e: React.KeyboardEvent): void => {
    if (locked) return
    if (e.key === 'Delete') {
      e.preventDefault()
      void deleteSelected(d.id)
    } else if (e.key === 'a' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      setSelection(d.id, Array.from({ length: d.pages }, (_, i) => i + 1))
    }
  }

  const why = d.locked ?? ''
  const btn = (label: string, icon: JSX.Element, run: () => void, key: string): JSX.Element => (
    <button type="button" className="iconbtn" aria-label={label} title={locked ? why : label} disabled={locked} data-page-op={key} onClick={run}>
      {icon}
    </button>
  )
  const n = targetPages(d)
  return (
    <>
      <div className="thumb-bar" role="toolbar" aria-label="Page operations">
        {btn('Rotate left', <RotateCcw />, () => void rotatePages(d.id, -90), 'rotate-left')}
        {btn('Rotate right', <RotateCw />, () => void rotatePages(d.id, 90), 'rotate-right')}
        {btn('Delete pages', <Trash />, () => void deleteSelected(d.id), 'delete')}
        {btn('Insert a blank page after', <FilePlus />, () => void insertBlank(d.id), 'insert-blank')}
        {btn('Insert pages from another PDF', <Files />, () => void insertFromFile(d.id), 'insert-from')}
        {btn('Move pages to...', <ArrowLeftRight />, () => void movePagesPrompt(d.id), 'move')}
        <button type="button" className="iconbtn" aria-label="Extract pages" title="Extract the selected pages to a new PDF" data-page-op="extract" onClick={() => openDialog({ kind: 'extract', docId: d.id })}>
          <Scissors />
        </button>
        {btn('Crop pages', <Crop />, () => openDialog({ kind: 'crop', docId: d.id }), 'crop')}
        {btn('Replace pages from another PDF', <Copy />, () => openDialog({ kind: 'replace', docId: d.id }), 'replace')}
      </div>
      <div className="thumb-count num" data-thumb-count>
        {sel.length > 0 ? `${sel.length} of ${d.pages} selected` : `${d.pages} page${d.pages === 1 ? '' : 's'} · page ${d.page}${n.length ? '' : ''}`}
      </div>
      <div className="thumb-list" ref={list} role="listbox" aria-multiselectable="true" aria-label="Pages" tabIndex={0} onKeyDown={onKey} onDragLeave={() => setOver(null)} data-thumb-list>
        {mine &&
          Array.from({ length: mine.doc.numPages }, (_, i) => i + 1).map((p) => (
            <Thumb
              key={`${mine.version}:${p}`}
              doc={mine.doc}
              n={p}
              version={mine.version}
              selected={sel.includes(p) || (sel.length === 0 && p === d.page)}
              marker={over && over.n === p ? (over.lower ? 'after' : 'before') : null}
              onClick={(e) => click(p, e)}
              onDragStart={(e) => onDragStart(p, e)}
              onDragOver={(e) => onDragOver(p, e)}
              onDrop={(e) => onDrop(p, e)}
            />
          ))}
      </div>
    </>
  )
}

// ---------------------------------------------------------------- outline tab

interface Row {
  item: OutlineItem
  depth: number
  path: number[]
}

function flat(items: OutlineItem[], depth = 0, prefix: number[] = []): Row[] {
  return items.flatMap((item, i) => [{ item, depth, path: [...prefix, i] }, ...flat(item.children ?? [], depth + 1, [...prefix, i])])
}

function edit(items: OutlineItem[], path: number[], fn: (siblings: OutlineItem[], i: number) => OutlineItem[]): OutlineItem[] {
  const [head, ...rest] = path
  if (rest.length === 0) return fn(items, head)
  return items.map((it, i) => (i === head ? { ...it, children: edit(it.children ?? [], rest, fn) } : it))
}

function OutlineTab({ d, bridge }: { d: PdfDoc; bridge: Bridge | null }): JSX.Element {
  const [items, setItems] = useState<OutlineItem[]>([])
  const [selected, setSelected] = useState<number[] | null>(null)
  const locked = !!d.locked
  const mine = bridge && bridge.id === d.id ? bridge : null

  useEffect(() => {
    let live = true
    void readOutline(d.bytes, { password: d.password })
      .then((o) => live && setItems(o))
      .catch(() => live && setItems([]))
    return () => {
      live = false
    }
  }, [d.bytes, d.password])

  const rows = useMemo(() => flat(items), [items])
  const write = (next: OutlineItem[], label: string): void => void transform(d.id, label, (bytes) => setOutline(bytes, next), { cancellable: false })
  const add = async (): Promise<void> => {
    const sel = window.getSelection()?.toString().trim().replace(/\s+/g, ' ')
    const title = sel || (await promptText('Add to outline', 'Title for this page'))
    if (!title) return
    write([...items, { title: title.slice(0, 200), page: d.page }], 'Add an outline entry')
  }
  const rename = async (): Promise<void> => {
    if (!selected) return
    const row = rows.find((r) => r.path.join() === selected.join())
    const title = row && (await promptText('Rename', 'New title', row.item.title))
    if (!title) return
    write(edit(items, selected, (sib, i) => sib.map((it, k) => (k === i ? { ...it, title } : it))), 'Rename an outline entry')
  }
  const remove = (): void => {
    if (!selected) return
    write(edit(items, selected, (sib, i) => sib.filter((_, k) => k !== i)), 'Delete an outline entry')
    setSelected(null)
  }
  return (
    <>
      <div className="thumb-bar" role="toolbar" aria-label="Outline">
        <button type="button" className="iconbtn" aria-label="Add an entry for this page" title={locked ? (d.locked ?? '') : 'Add an entry for this page. Selected text becomes the title.'} disabled={locked} data-outline-add onClick={() => void add()}>
          <Plus />
        </button>
        <button type="button" className="iconbtn" aria-label="Rename" title="Rename (F2)" disabled={locked || !selected} onClick={() => void rename()}>
          <RenameIcon />
        </button>
        <button type="button" className="iconbtn" aria-label="Delete the entry" title="Delete" disabled={locked || !selected} onClick={remove}>
          <Trash />
        </button>
      </div>
      {rows.length === 0 ? (
        <p className="hint pad">This PDF has no outline. Add an entry for the page you are reading.</p>
      ) : (
        <ul
          className="outline-list"
          data-pdf-outline
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'F2') void rename()
            else if (e.key === 'Delete') remove()
          }}
        >
          {rows.map((r) => (
            <li key={r.path.join('.')} style={{ paddingLeft: 8 + r.depth * 14 }}>
              <button
                type="button"
                className={selected && selected.join() === r.path.join() ? 'sel' : ''}
                onClick={() => {
                  setSelected(r.path)
                  if (mine && r.item.page > 0) mine.viewer.currentPageNumber = r.item.page
                }}
              >
                <span>{r.item.title}</span>
                <span className="num">{r.item.page || ''}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

// ---------------------------------------------------------------- attachments tab

interface Attached {
  /** pdf.js's id for the file, which is how its content is asked for. */
  id: string
  name: string
  description: string
}

function AttachmentsTab({ files, doc }: { files: Attached[]; doc: PDFDocumentProxy }): JSX.Element {
  const save = async (f: Attached): Promise<void> => {
    const dir = await window.press.pdf.pickFolder('Save the attachment in')
    if (!dir) return
    try {
      const bytes = await doc.getAttachmentContent(f.id)
      if (!bytes) throw new Error("the file's content can't be read from this PDF.")
      const [path] = await window.press.pdf.writeFiles(dir, [{ name: f.name, bytes: new Uint8Array(bytes) }])
      notify('ok', `Saved ${path.split(/[\\/]/).pop()}.`)
    } catch (e) {
      notify('error', e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    }
  }
  return (
    <ul className="outline-list" data-pdf-attachments>
      {files.map((f) => (
        <li key={f.id}>
          <button type="button" onClick={() => void save(f)} title={f.description ? `${f.description}. Save a copy.` : 'Save a copy'}>
            <Download />
            <span>{f.name}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

// ---------------------------------------------------------------- layers tab

interface Layer {
  id: string
  name: string
  on: boolean
  depth: number
}

/** The layers (optional content groups) in the order the file gives them, with the names of nested sets above them. */
async function readLayers(bridge: Bridge): Promise<Layer[]> {
  const config = await bridge.viewer.optionalContentConfigPromise
  const order = config?.getOrder()
  if (!config || !order) return []
  const out: Layer[] = []
  const walk = (items: unknown[], depth: number): void => {
    for (const it of items) {
      if (typeof it === 'string') {
        const g = config.getGroup(it)
        if (g) out.push({ id: it, name: g.name || 'Layer', on: g.visible, depth })
      } else if (it && typeof it === 'object' && Array.isArray((it as { order?: unknown[] }).order)) {
        const set = it as { name?: string; order: unknown[] }
        if (set.name) out.push({ id: '', name: set.name, on: true, depth })
        walk(set.order, set.name ? depth + 1 : depth)
      }
    }
  }
  walk(order, 0)
  return out
}

function LayersTab({ bridge }: { bridge: Bridge }): JSX.Element {
  const [layers, setLayers] = useState<Layer[]>([])
  useEffect(() => {
    let live = true
    void readLayers(bridge).then((l) => live && setLayers(l)).catch(() => undefined)
    return () => {
      live = false
    }
  }, [bridge])
  const toggle = async (id: string, on: boolean): Promise<void> => {
    const config = await bridge.viewer.optionalContentConfigPromise
    if (!config) return
    config.setVisibility(id, on)
    // Giving the viewer the same configuration again draws the pages with the layer shown or hidden.
    bridge.viewer.optionalContentConfigPromise = Promise.resolve(config)
    setLayers(await readLayers(bridge))
  }
  return (
    <ul className="outline-list" data-pdf-layers>
      {layers.map((l, i) => (
        <li key={`${l.id}-${i}`} style={{ paddingLeft: 8 + l.depth * 14 }}>
          {l.id ? (
            <label className="layer">
              <input type="checkbox" checked={l.on} onChange={(e) => void toggle(l.id, e.target.checked)} />
              <span>{l.name}</span>
            </label>
          ) : (
            <span className="cap">{l.name}</span>
          )}
        </li>
      ))}
    </ul>
  )
}

// ---------------------------------------------------------------- the pane

export function ThumbnailsPane(): JSX.Element {
  const focused = usePdfs((s) => s.focused)
  const d = usePdfs((s) => s.docs.find((x) => x.id === focused))
  const tab = usePdfUi((s) => s.thumbsTab)
  const bridge = useBridge((s) => s.current)
  const [files, setFiles] = useState<Attached[]>([])
  const [hasLayers, setHasLayers] = useState(false)

  useEffect(() => {
    let live = true
    setFiles([])
    if (!bridge || bridge.id !== d?.id) return
    void bridge.doc
      .getAttachments()
      .then((m) => live && setFiles(m ? [...m].map(([id, a]) => ({ id, name: a.filename || a.rawFilename || 'attachment', description: a.description ?? '' })) : []))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [bridge, d?.id])

  useEffect(() => {
    let live = true
    setHasLayers(false)
    if (!bridge || bridge.id !== d?.id) return
    void readLayers(bridge).then((l) => live && setHasLayers(l.length > 0)).catch(() => undefined)
    return () => {
      live = false
    }
  }, [bridge, d?.id])

  const tabs: { id: 'pages' | 'outline' | 'attachments' | 'layers'; label: string }[] = [
    { id: 'pages', label: 'Pages' },
    { id: 'outline', label: 'Outline' },
    ...(files.length > 0 ? [{ id: 'attachments' as const, label: 'Attachments' }] : []),
    ...(hasLayers ? [{ id: 'layers' as const, label: 'Layers' }] : [])
  ]
  const active = tabs.some((t) => t.id === tab) ? tab : 'pages'
  return (
    <Pane id="pages" title="Pages" badge={d ? String(d.pages) : undefined}>
      {!d ? (
        <p className="hint pad">Page thumbnails appear here when a PDF is open.</p>
      ) : (
        <div className="thumbs">
          <div className="ptabs" role="tablist" aria-label="Pages pane">
            {tabs.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={active === t.id} className={active === t.id ? 'tab lit' : 'tab'} data-thumbs-tab={t.id} onClick={() => setUi({ thumbsTab: t.id })}>
                {t.id === 'attachments' && <Paperclip />}
                {t.id === 'layers' && <LayersIcon />}
                {t.label}
              </button>
            ))}
          </div>
          {active === 'pages' && <PagesTab d={d} bridge={bridge} />}
          {active === 'outline' && <OutlineTab d={d} bridge={bridge} />}
          {active === 'attachments' && bridge && <AttachmentsTab files={files} doc={bridge.doc} />}
          {active === 'layers' && bridge && <LayersTab bridge={bridge} />}
        </div>
      )}
    </Pane>
  )
}

