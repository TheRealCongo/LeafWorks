// @vitest-environment jsdom
// Track changes' helpers for edits made outside typing (src/renderer/word/track.ts): a spelling suggestion picked from
// the right-click menu and the menu's Cut. Each is one undo step; while recording, it is a tracked change. Then the
// keys and clipboard edits recording covers beyond typing: Enter, Ctrl+Backspace and Ctrl+Delete, Backspace and Delete
// at a paragraph's edge, a selection across paragraphs, Cut and dragging words to another place.
import { describe, expect, it } from 'vitest'
import { undo } from '@tiptap/pm/history'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { TextSelection } from '@tiptap/pm/state'
import { blankDocx } from '@renderer/word/template'
import { setTracking, trackedDelete, trackedDrop, trackedReplace } from '@renderer/word/track'
import { decideChanges, hasTrackedChanges } from '@renderer/word/changes'
import { paraMarkChange } from '@renderer/word/docx'
import { disposeWordSession, openDetachedWord, wordBytes, type WordSession } from '@renderer/store/words'

function open(...texts: string[]): WordSession {
  const files = unzipSync(blankDocx())
  const paras = texts.map((t) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`).join('')
  files['word/document.xml'] = strToU8(strFromU8(files['word/document.xml']).replace(/<w:body>[\s\S]*?<w:sectPr/, `<w:body>${paras}<w:sectPr`))
  return openDetachedWord(zipSync(files), null)
}

/** The paragraph's text runs with the change marks on them. */
function runs(s: WordSession): string[] {
  const out: string[] = []
  s.editor.state.doc.descendants((n) => {
    if (!n.isText) return true
    const m = n.marks.map((x) => x.type.name).filter((x) => x === 'wIns' || x === 'wDel')
    out.push(m.length ? `${m.join('+')}:${n.text}` : n.text!)
    return false
  })
  return out
}

const range = (s: WordSession, word: string): [number, number] => {
  let at: [number, number] = [0, 0]
  s.editor.state.doc.descendants((n, pos) => {
    const k = n.isText ? n.text!.indexOf(word) : -1
    if (k >= 0) at = [pos + k, pos + k + word.length]
    return !n.isText
  })
  return at
}

const undoOnce = (s: WordSession): boolean => undo(s.editor.view.state, s.editor.view.dispatch)

describe('trackedReplace', () => {
  it('replaces the word outright when Track changes is off, as one undo step', () => {
    const s = open('A mispelled word.')
    s.editor.view.dispatch(s.editor.state.tr.insertText(' Typed.', s.editor.state.doc.content.size - 1))
    trackedReplace(s.editor.view, ...range(s, 'mispelled'), 'misspelled')
    expect(runs(s)).toEqual(['A misspelled word. Typed.'])
    expect(undoOnce(s)).toBe(true)
    // The typing just before is its own step: one undo brings back only the word.
    expect(runs(s)).toEqual(['A mispelled word. Typed.'])
    disposeWordSession(s)
  })

  it('records a tracked deletion and insertion while Track changes is on, and one undo takes both back', () => {
    const s = open('A mispelled word.')
    setTracking(s.editor.view, true)
    trackedReplace(s.editor.view, ...range(s, 'mispelled'), 'misspelled')
    expect(runs(s)).toEqual(['A ', 'wDel:mispelled', 'wIns:misspelled', ' word.'])
    // Both carry the author, as typed changes do.
    const authors: string[] = []
    s.editor.state.doc.descendants((n) => {
      for (const m of n.marks) if (m.type.name === 'wIns' || m.type.name === 'wDel') authors.push(String(m.attrs.author))
      return true
    })
    expect(authors).toHaveLength(2)
    expect(authors.every((a) => a.length > 0)).toBe(true)
    expect(undoOnce(s)).toBe(true)
    expect(runs(s)).toEqual(['A mispelled word.'])
    disposeWordSession(s)
  })
})

describe('trackedDelete', () => {
  it('removes the words when Track changes is off and marks them deleted when it is on', () => {
    const s = open('Cut these words here.')
    trackedDelete(s.editor.view, ...range(s, 'these '))
    expect(runs(s)).toEqual(['Cut words here.'])
    setTracking(s.editor.view, true)
    trackedDelete(s.editor.view, ...range(s, 'words '))
    expect(runs(s)).toEqual(['Cut ', 'wDel:words ', 'here.'])
    // The caret is left before the deleted words.
    expect(s.editor.state.selection.from).toBe(range(s, 'words ')[0])
    expect(undoOnce(s)).toBe(true)
    expect(runs(s)).toEqual(['Cut words here.'])
    disposeWordSession(s)
  })
})

/** The paragraphs' text, each followed by its paragraph mark's change: `+` inserted, `-` deleted. */
function paras(s: WordSession): string[] {
  const out: string[] = []
  s.editor.state.doc.descendants((n) => {
    if (n.type.name !== 'wParagraph') return true
    const k = paraMarkChange(n.attrs.pPr as string | null)
    out.push(n.textContent + (k === 'wIns' ? '+' : k === 'wDel' ? '-' : ''))
    return false
  })
  return out
}

const select = (s: WordSession, from: number, to = from): void => s.editor.view.dispatch(s.editor.state.tr.setSelection(TextSelection.create(s.editor.state.doc, from, to)))
const caretAt = (s: WordSession): number => s.editor.state.selection.from

/** A key pressed in the editor, as the page sends it. */
function press(s: WordSession, key: string, ctrl = false): void {
  s.editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: ctrl, bubbles: true, cancelable: true }))
}

/** The paragraphs after saving, opening the file again and accepting (or rejecting) every change. */
function decidedAfterReopen(s: WordSession, accept: boolean): string[] {
  const again = openDetachedWord(wordBytes(s), null)
  decideChanges(again.editor, accept, true)
  const out = paras(again)
  disposeWordSession(again)
  return out
}

describe('recording edits beyond typing', () => {
  it('records Enter as an inserted paragraph mark: Accept keeps the new paragraph, Reject joins them again', () => {
    const s = open('First second.')
    setTracking(s.editor.view, true)
    select(s, 7)
    press(s, 'Enter')
    expect(paras(s)).toEqual(['First +', 'second.'])
    // The first paragraph's mark carries the insertion in the file, as Word writes it.
    const xml = strFromU8(unzipSync(wordBytes(s))['word/document.xml'])
    expect(xml).toMatch(/<w:pPr><w:rPr><w:ins w:id="\d+" w:author="[^"]+" w:date="[^"]+"\/><\/w:rPr><\/w:pPr>/)
    expect(decidedAfterReopen(s, true)).toEqual(['First ', 'second.'])
    expect(decidedAfterReopen(s, false)).toEqual(['First second.'])
    disposeWordSession(s)
  })

  it('Backspace right after Enter takes your own new paragraph mark back outright', () => {
    const s = open('One two.')
    setTracking(s.editor.view, true)
    select(s, 5)
    press(s, 'Enter')
    press(s, 'Backspace')
    expect(paras(s)).toEqual(['One two.'])
    expect(hasTrackedChanges(s.editor.state.doc)).toBe(false)
    expect(caretAt(s)).toBe(5)
    disposeWordSession(s)
  })

  it('records Backspace at a paragraph start and Delete at its end as a deleted paragraph mark; Accept joins the paragraphs', () => {
    const s = open('One', 'Two', 'Three')
    setTracking(s.editor.view, true)
    // Nothing comes before the first paragraph: Backspace at its start changes nothing.
    select(s, 1)
    press(s, 'Backspace')
    expect(paras(s)).toEqual(['One', 'Two', 'Three'])
    // 'Two' starts at 6: Backspace there marks the mark at the end of 'One' and moves the caret before it.
    select(s, 6)
    press(s, 'Backspace')
    expect(paras(s)).toEqual(['One-', 'Two', 'Three'])
    expect(caretAt(s)).toBe(4)
    // Delete at the end of 'Two' (9) marks its mark and moves past it.
    select(s, 9)
    press(s, 'Delete')
    expect(paras(s)).toEqual(['One-', 'Two-', 'Three'])
    expect(caretAt(s)).toBe(11)
    // A mark already deleted is stepped over.
    select(s, 6)
    press(s, 'Backspace')
    expect(paras(s)).toEqual(['One-', 'Two-', 'Three'])
    expect(caretAt(s)).toBe(4)
    expect(decidedAfterReopen(s, true)).toEqual(['OneTwoThree'])
    expect(decidedAfterReopen(s, false)).toEqual(['One', 'Two', 'Three'])
    disposeWordSession(s)
  })

  it('records Ctrl+Backspace and Ctrl+Delete as deleted words', () => {
    const s = open('Keep these words here')
    setTracking(s.editor.view, true)
    // 'words' ends at 17.
    select(s, 17)
    press(s, 'Backspace', true)
    expect(runs(s)).toEqual(['Keep these ', 'wDel:words', ' here'])
    expect(caretAt(s)).toBe(12)
    press(s, 'Backspace', true)
    expect(runs(s)).toEqual(['Keep ', 'wDel:these ', 'wDel:words', ' here'])
    select(s, 1)
    press(s, 'Delete', true)
    expect(runs(s)).toEqual(['wDel:Keep ', 'wDel:these ', 'wDel:words', ' here'])
    expect(decidedAfterReopen(s, true)).toEqual([' here'])
    expect(decidedAfterReopen(s, false)).toEqual(['Keep these words here'])
    disposeWordSession(s)
  })

  it('marks the paragraph marks inside a deleted selection, and Accept joins what is left', () => {
    const s = open('Alpha beta', 'Gamma delta')
    setTracking(s.editor.view, true)
    // From 'beta' (7) to after 'Gamma ' (19), across the end of the first paragraph.
    select(s, 7, 19)
    press(s, 'Delete')
    expect(runs(s)).toEqual(['Alpha ', 'wDel:beta', 'wDel:Gamma ', 'delta'])
    expect(paras(s)).toEqual(['Alpha beta-', 'Gamma delta'])
    expect(decidedAfterReopen(s, true)).toEqual(['Alpha delta'])
    expect(decidedAfterReopen(s, false)).toEqual(['Alpha beta', 'Gamma delta'])
    disposeWordSession(s)
  })

  it('Cut puts the words on the clipboard and leaves them marked deleted', () => {
    const s = open('Cut these words')
    setTracking(s.editor.view, true)
    select(s, 5, 11)
    const data: Record<string, string> = {}
    const e = new Event('cut', { bubbles: true, cancelable: true })
    Object.defineProperty(e, 'clipboardData', { value: { setData: (t: string, v: string) => (data[t] = v), clearData: () => undefined, getData: (t: string) => data[t] ?? '' } })
    s.editor.view.dom.dispatchEvent(e)
    expect(e.defaultPrevented).toBe(true)
    expect(data['text/plain']).toBe('these ')
    expect(runs(s)).toEqual(['Cut ', 'wDel:these ', 'words'])
    expect(decidedAfterReopen(s, true)).toEqual(['Cut words'])
    disposeWordSession(s)
  })

  it('dragging words to another place marks them deleted where they were and inserted where they went', () => {
    const s = open('Move me here')
    setTracking(s.editor.view, true)
    select(s, 6, 9)
    const slice = s.editor.state.selection.content()
    expect(trackedDrop(s.editor.view, 13, slice, true)).toBe(true)
    expect(runs(s)).toEqual(['Move ', 'wDel:me ', 'here', 'wIns:me '])
    expect(decidedAfterReopen(s, true)).toEqual(['Move hereme '])
    expect(decidedAfterReopen(s, false)).toEqual(['Move me here'])
    disposeWordSession(s)
  })
})
