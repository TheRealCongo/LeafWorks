// @vitest-environment jsdom
// Track changes' helpers for edits made outside typing (src/renderer/word/track.ts): a spelling suggestion picked from
// the right-click menu and the menu's Cut. Each is one undo step; while recording, it is a tracked change.
import { describe, expect, it } from 'vitest'
import { undo } from '@tiptap/pm/history'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { blankDocx } from '@renderer/word/template'
import { setTracking, trackedDelete, trackedReplace } from '@renderer/word/track'
import { disposeWordSession, openDetachedWord, type WordSession } from '@renderer/store/words'

function open(text: string): WordSession {
  const files = unzipSync(blankDocx())
  files['word/document.xml'] = strToU8(strFromU8(files['word/document.xml']).replace(/<w:body>[\s\S]*?<w:sectPr/, `<w:body><w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p><w:sectPr`))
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
