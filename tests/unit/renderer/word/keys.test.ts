// @vitest-environment jsdom
// The Word editor's keys act on the selection the page shows (src/renderer/word/commands.ts, WordKeys). The browser
// reports a selection change (Shift+Arrow, an arrow key, a click) a moment after the key that made it, so a key
// pressed right after it used to act on the selection before it: Backspace after Shift+ArrowRight kept a letter.
import { describe, expect, it } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { blankDocx } from '@renderer/word/template'
import { disposeWordSession, openDetachedWord, type WordSession } from '@renderer/store/words'

// jsdom draws nothing: ranges have no rectangles for the editor to scroll to.
const R = Range.prototype as unknown as Record<string, unknown>
R.getClientRects ??= () => []
R.getBoundingClientRect ??= () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })

function open(...texts: string[]): WordSession {
  const files = unzipSync(blankDocx())
  const paras = texts.map((t) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`).join('')
  files['word/document.xml'] = strToU8(strFromU8(files['word/document.xml']).replace(/<w:body>[\s\S]*?<w:sectPr/, `<w:body>${paras}<w:sectPr`))
  const s = openDetachedWord(zipSync(files), null)
  document.body.appendChild(s.editor.view.dom)
  return s
}

const paras = (s: WordSession): string[] => {
  const out: string[] = []
  s.editor.state.doc.forEach((n) => out.push(n.textContent))
  return out
}

/** The page's selection moved without the editor hearing of it yet (no selectionchange read). */
function pageSelects(s: WordSession, anchor: [number, number], head: [number, number]): void {
  const text = (i: number): Node => s.editor.view.dom.querySelectorAll('p')[i].firstChild!.firstChild ?? s.editor.view.dom.querySelectorAll('p')[i].firstChild!
  document.getSelection()!.setBaseAndExtent(text(anchor[0]), anchor[1], text(head[0]), head[1])
}

const press = (s: WordSession, key: string): void => {
  s.editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
}

describe('keys act on the selection the page shows', () => {
  it('Backspace right after a selection across two paragraphs joins them and takes the selected letter', () => {
    const s = open('Line 32.', 'Line 33.')
    // The editor still has the caret at the start; the page selects from the end of the first line to after "L".
    expect(s.editor.state.selection.empty).toBe(true)
    pageSelects(s, [0, 8], [1, 1])
    press(s, 'Backspace')
    expect(paras(s)).toEqual(['Line 32.ine 33.'])
    disposeWordSession(s)
  })

  it('Enter right after the caret moved splits where the caret is now', () => {
    const s = open('Report at dawn today.')
    pageSelects(s, [0, 14], [0, 14])
    press(s, 'Enter')
    expect(paras(s)).toEqual(['Report at dawn', ' today.'])
    disposeWordSession(s)
  })
})
