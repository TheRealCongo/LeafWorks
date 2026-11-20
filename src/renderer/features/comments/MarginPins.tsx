/**
 * The pins in the editor's margin: one for each open comment thread, level with the first line of its words and
 * showing how many comments it holds. A click picks the thread and opens the Comments panel.
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { locatedRange } from '../../editor/decorations/comments'
import { session } from '../../store/documents'
import { selectThread, showPanel, useReview } from '../../store/review'

interface Pin {
  id: string
  top: number
  count: number
}

export function MarginPins({ id }: { id: string }): JSX.Element | null {
  const r = useReview((s) => s.docs[id])
  const selected = useReview((s) => s.selected)
  const box = useRef<HTMLDivElement>(null)
  const [tick, setTick] = useState(0)
  const [pins, setPins] = useState<Pin[]>([])
  const [left, setLeft] = useState(0)
  const open = r ? r.threads.some((t) => !t.resolved && r.where[t.id]) : false

  // Any change to the text or the size of the page moves the words: draw the pins again once the browser has laid it out.
  useLayoutEffect(() => {
    const s = session(id)
    if (!open || !s) return
    let frame = 0
    const again = (): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => setTick((t) => t + 1))
    }
    s.editor.on('transaction', again)
    const resize = new ResizeObserver(again)
    resize.observe(s.host)
    return () => {
      cancelAnimationFrame(frame)
      s.editor.off('transaction', again)
      resize.disconnect()
    }
  }, [id, open])

  useLayoutEffect(() => {
    const s = session(id)
    const scroller = box.current?.parentElement
    if (!open || !r || !s || !scroller || !s.editor.view) {
      setPins([])
      return
    }
    const view = s.editor.view
    const base = scroller.getBoundingClientRect()
    const page = view.dom.getBoundingClientRect()
    const found: Pin[] = []
    for (const t of r.threads) {
      const w = r.where[t.id]
      if (t.resolved || !w || w === 'document') continue
      const range = locatedRange(s.editor.state.doc, w)
      if (!range) continue
      const c = view.coordsAtPos(range.from)
      found.push({ id: t.id, top: c.top - base.top + scroller.scrollTop, count: t.comments.filter((x) => !x.deleted).length })
    }
    found.sort((a, b) => a.top - b.top)
    for (let i = 1; i < found.length; i++) if (found[i].top < found[i - 1].top + 25) found[i].top = found[i - 1].top + 25
    setLeft(Math.max(0, Math.min(page.right - base.left + scroller.scrollLeft + 6, scroller.scrollLeft + scroller.clientWidth - 30)))
    setPins(found)
  }, [id, open, r, tick])

  return (
    <div ref={box} className="margin-pins" aria-hidden={pins.length === 0}>
      {pins.map((p) => (
        <button
          key={p.id}
          type="button"
          className={p.id === selected ? 'pin selected' : 'pin'}
          data-pin={p.id}
          style={{ top: p.top, left }}
          title={`${p.count} ${p.count === 1 ? 'comment' : 'comments'}: open the Comments panel`}
          aria-label={`Comment thread with ${p.count} ${p.count === 1 ? 'comment' : 'comments'}`}
          onClick={() => (selectThread(p.id), showPanel(true))}
        >
          {p.count}
        </button>
      ))}
    </div>
  )
}
