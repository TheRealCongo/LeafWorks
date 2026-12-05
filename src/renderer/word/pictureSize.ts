/**
 * Picture size in a Word document: the picture's drawn size, its handles on the page and the size change they make.
 *
 * A picture keeps its size in pixels (`width`, `height`) and, exact, in the EMU of the file (`cx`, `cy`): docx.ts
 * writes a picture whose EMU didn't change back as it was read. The drawn height follows the saved size (an
 * aspect-ratio of width to height), not the picture's own proportions, and a picture wider than the text shrinks to it
 * with the same proportions.
 *
 * When the picture is selected, eight handles show around it. Dragging a corner or a side resizes it with a live
 * preview: the proportions stay unless Shift is held (then a side handle changes only its own side). Releasing makes
 * one undo step; Escape puts the picture back as it was.
 */
import type { Editor } from '@tiptap/core'
import type { Node as PmNode } from '@tiptap/pm/model'
import { NodeSelection, type EditorState } from '@tiptap/pm/state'
import type { NodeView } from '@tiptap/pm/view'
import { closeHistory } from '@tiptap/pm/history'
import { EMU_PER_PX } from './docx'

/** The smallest a picture gets, in CSS pixels. */
const MIN_PX = 8

/** The inline style that draws a picture at its saved size. */
export function pictureStyle(attrs: Record<string, unknown>): string {
  const w = Number(attrs.width) || 0
  const h = Number(attrs.height) || 0
  return w > 0 && h > 0 ? `width: ${w}px; aspect-ratio: ${w} / ${h}` : ''
}

/** The attributes for a picture of this size in CSS pixels: rounded pixels for the page, exact EMU for the file. */
export function sizeAttrs(w: number, h: number): { width: number; height: number; cx: number; cy: number } {
  const cx = Math.round(w * EMU_PER_PX)
  const cy = Math.round(h * EMU_PER_PX)
  return { width: Math.max(1, Math.round(cx / EMU_PER_PX)), height: Math.max(1, Math.round(cy / EMU_PER_PX)), cx, cy }
}

/** The picture selected in the editor, with its place, or null. */
export function selectedPicture(state: EditorState): { pos: number; node: PmNode } | null {
  const sel = state.selection
  return sel instanceof NodeSelection && sel.node.type.name === 'wImage' ? { pos: sel.from, node: sel.node } : null
}

/** Gives the picture at `pos` this size (CSS pixels), as one undo step, and keeps it selected. */
export function resizePicture(editor: Editor, pos: number, w: number, h: number): boolean {
  const node = editor.state.doc.nodeAt(pos)
  if (!node || node.type.name !== 'wImage' || !(w > 0) || !(h > 0)) return false
  const size = sizeAttrs(w, h)
  if (size.cx === Number(node.attrs.cx) && size.cy === Number(node.attrs.cy) && size.width === node.attrs.width && size.height === node.attrs.height) return true
  let tr = closeHistory(editor.state.tr)
  for (const [k, v] of Object.entries(size)) tr = tr.setNodeAttribute(pos, k, v)
  editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos)))
  return true
}

/** The picture's own size in CSS pixels (the size of the image file), from the picture drawn at `pos`. */
export function naturalSize(editor: Editor, pos: number): { w: number; h: number } | null {
  const img = (editor.view.nodeDOM(pos) as HTMLElement | null)?.querySelector?.('img')
  return img && img.naturalWidth && img.naturalHeight ? { w: img.naturalWidth, h: img.naturalHeight } : null
}

type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
const HANDLE_LABEL: Record<Handle, string> = { nw: 'top left', n: 'top', ne: 'top right', e: 'right', se: 'bottom right', s: 'bottom', sw: 'bottom left', w: 'left' }

/**
 * The width and height a handle drag gives, from the drawn size at the start (`w0` by `h0`) and the pointer's move
 * (`dx`, `dy`, in the page's CSS pixels), no wider than `max`. `free` (Shift) lets the proportions change.
 */
export function dragSize(handle: string, w0: number, h0: number, dx: number, dy: number, free: boolean, max: number): { w: number; h: number } {
  const sx = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0
  const sy = handle.includes('s') ? 1 : handle.startsWith('n') ? -1 : 0
  let w = w0 + sx * dx
  let h = h0 + sy * dy
  const ratio = w0 / h0
  if (free) {
    w = Math.min(max, Math.max(MIN_PX, w))
    h = Math.max(MIN_PX, h)
    return { w, h }
  }
  // Proportions kept: a corner follows the side that moved most, a side handle carries the other side along.
  if (sx && sy) {
    if (Math.abs(w / w0 - 1) >= Math.abs(h / h0 - 1)) h = w / ratio
    else w = h * ratio
  } else if (sx) h = w / ratio
  else w = h * ratio
  const least = Math.max(MIN_PX, MIN_PX * ratio)
  w = Math.min(max, Math.max(least, w))
  return { w, h: w / ratio }
}

/** The picture's node view: the picture, and its handles while it is selected. */
export function pictureView({ node, editor, getPos }: { node: PmNode; editor: Editor; getPos: () => number | undefined }): NodeView {
  const dom = document.createElement('span')
  dom.className = 'lw-wimg-box'
  dom.contentEditable = 'false'
  const img = document.createElement('img')
  img.className = 'lw-wimg'
  img.dataset.wimg = ''
  img.draggable = false
  dom.append(img)
  for (const h of HANDLES) {
    const el = document.createElement('span')
    el.className = 'lw-wimg-h'
    el.dataset.handle = h
    el.setAttribute('aria-label', `Resize from the ${HANDLE_LABEL[h]}`)
    dom.append(el)
  }
  let current = node
  const paint = (): void => {
    const a = current.attrs
    if (img.getAttribute('src') !== String(a.src ?? '')) img.src = String(a.src ?? '')
    img.alt = String(a.alt ?? '')
    img.setAttribute('style', pictureStyle(a))
  }
  paint()

  let drag: null | { handle: string; id: number; x: number; y: number; w0: number; h0: number; scale: number; max: number; size: { w: number; h: number } | null } = null
  const end = (): void => {
    if (!drag) return
    window.removeEventListener('keydown', onKey, true)
    dom.classList.remove('lw-wimg-sizing')
    drag = null
  }
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !drag) return
    e.preventDefault()
    e.stopPropagation()
    end()
    paint()
  }
  // A right-click selects the picture first, as in Word, so the right-click menu offers Picture size.
  dom.addEventListener('mousedown', (e) => {
    const pos = getPos()
    if (e.button !== 2 || typeof pos !== 'number' || selectedPicture(editor.state)?.pos === pos) return
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)))
  })
  dom.addEventListener('pointerdown', (e) => {
    const handle = (e.target as HTMLElement).dataset?.handle
    if (!handle || e.button !== 0 || !editor.isEditable) return
    e.preventDefault()
    e.stopPropagation()
    const r = img.getBoundingClientRect()
    // The text width the picture may grow to (a picture wider than the text is drawn at the text width anyway).
    const block = dom.closest<HTMLElement>('.lw-wp, td') ?? (editor.view.dom as HTMLElement)
    const cs = getComputedStyle(block)
    const max = Math.max(MIN_PX, block.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight))
    drag = { handle, id: e.pointerId, x: e.clientX, y: e.clientY, w0: img.offsetWidth, h0: img.offsetHeight, scale: img.offsetWidth ? r.width / img.offsetWidth : 1, max, size: null }
    ;(e.target as HTMLElement).setPointerCapture?.(e.pointerId)
    dom.classList.add('lw-wimg-sizing')
    window.addEventListener('keydown', onKey, true)
  })
  dom.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id || !drag.w0 || !drag.h0) return
    const size = dragSize(drag.handle, drag.w0, drag.h0, (e.clientX - drag.x) / drag.scale, (e.clientY - drag.y) / drag.scale, e.shiftKey, drag.max)
    drag.size = size
    img.setAttribute('style', pictureStyle({ width: Math.round(size.w), height: Math.round(size.h) }))
  })
  const release = (e: PointerEvent, keep: boolean): void => {
    if (!drag || e.pointerId !== drag.id) return
    const size = drag.size
    end()
    const pos = getPos()
    if (keep && size && typeof pos === 'number') resizePicture(editor, pos, size.w, size.h)
    else paint()
  }
  dom.addEventListener('pointerup', (e) => release(e, true))
  dom.addEventListener('pointercancel', (e) => release(e, false))

  return {
    dom,
    update: (next) => {
      if (next.type !== current.type) return false
      current = next
      if (!drag) paint()
      return true
    },
    // The handles are the view's own: ProseMirror leaves their events and the picture's drawing alone.
    stopEvent: (e) => !!(e.target as HTMLElement).dataset?.handle,
    ignoreMutation: () => true,
    destroy: end
  }
}
