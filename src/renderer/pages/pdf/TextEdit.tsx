// The Edit text tool's inline editor: a click on a line of the page opens a box over it holding the line's words, at
// the line's size. Enter writes the new words into the PDF itself as one undo step (src/shared/pdf/editText.ts), with
// a warning when they reach past the old line's end. Esc, or clicking away, leaves the line as it was; clicking away
// from changed words says the change wasn't kept.
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { TextLine } from '@shared/pdf/editText'
import { pdfDoc, transform } from '../../store/pdfs'
import { notify } from '../../store/notices'
import { pdfRectToPx, type ViewportLike } from './geometry'

/** The line under a point of the page (user space), or the nearest line whose box the point is close to. */
export async function lineAt(docId: string, page: number, at: { x: number; y: number }): Promise<TextLine | null> {
  const d = pdfDoc(docId)
  if (!d) return null
  const { textLines } = await import('@shared/pdf/editText')
  const lines = await textLines(d.bytes, page).catch((): TextLine[] => [])
  const pad = (l: TextLine): number => l.size * 0.15
  return lines.find((l) => at.x >= l.box.x - pad(l) && at.x <= l.box.x + l.box.w + pad(l) && at.y >= l.box.y - pad(l) && at.y <= l.box.y + l.box.h + pad(l)) ?? null
}

/** A CSS font close to the line's, so the words in the box look like the words on the page. */
function cssFont(name: string): { fontFamily: string; fontWeight: number; fontStyle: string } {
  const family = /courier|mono/i.test(name) ? 'Cousine, "Courier New", monospace' : /times|serif|roman|georgia|garamond/i.test(name) && !/sans/i.test(name) ? 'Tinos, "Times New Roman", serif' : 'Arimo, Arial, Helvetica, sans-serif'
  return { fontFamily: family, fontWeight: /bold|black|heavy/i.test(name) ? 700 : 400, fontStyle: /italic|oblique/i.test(name) ? 'italic' : 'normal' }
}

export function TextEdit({ docId, line, vp, scale, onDone }: { docId: string; line: TextLine; vp: ViewportLike; scale: number; onDone: () => void }): JSX.Element {
  const [value, setValue] = useState(line.text)
  const input = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => {
    const el = input.current
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [])

  const close = (): void => {
    done.current = true
    onDone()
  }
  const commit = async (): Promise<void> => {
    if (done.current) return
    close()
    if (value === line.text) return
    const { editTextLine, runsPast, textLines } = await import('@shared/pdf/editText')
    const ok = await transform(docId, 'Edit text', (bytes) => editTextLine(bytes, line.page, line.id, value), { cancellable: false })
    if (!ok) return
    const now = pdfDoc(docId)
    const wider = now ? runsPast(line, await textLines(now.bytes, line.page).catch((): TextLine[] => [])) : false
    if (wider) notify('warn', 'Changed the line. The new words are longer than the old ones, so they may run into what follows on the page. Ctrl+Z puts the old words back.')
    else notify('ok', 'Changed the line. Ctrl+Z puts the old words back.')
  }
  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault()
      void commit()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
    }
  }

  const box = pdfRectToPx(vp, line.box)
  return (
    <input
      ref={input}
      className="press-textedit"
      data-text-edit={line.id}
      aria-label="Edit the line"
      spellCheck={false}
      value={value}
      style={{ left: box.left - 2, top: box.top - 1, minWidth: box.width + 6, height: box.height + 2, fontSize: line.size * scale, ...cssFont(line.font) }}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={onKey}
      onBlur={() => {
        if (done.current) return
        close()
        if (value !== line.text) notify('warn', 'The change to the line wasn’t kept. Click the line again, type, and press Enter to keep a change.')
      }}
      onPointerDown={(e) => e.stopPropagation()}
    />
  )
}
