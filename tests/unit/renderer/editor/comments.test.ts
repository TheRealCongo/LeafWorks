// @vitest-environment jsdom
// Comments in the editor: the highlights are decorations that follow typing and never reach the document, and the
// editor's positions and the places review names (a block and an offset in its plain text) round-trip, in paragraphs and
// in tables.
import { describe, expect, it, vi } from 'vitest'
import { TextSelection } from '@tiptap/pm/state'
import { locate } from '@shared/review/quote'
import { TgComments, blockOffsetToPos, locatedRange, posToBlockOffset, selectionAnchor, setCommentMarks, setCommentPick } from '@renderer/editor/decorations/comments'
import { caretIn, docOf, makeEditor, textOf, typeText } from './harness'

const SRC = [
  '# Chapter 1 - One', '<!-- header: One -->', '',
  '1-1. The quick brown fox jumps over the lazy dog.', '',
  '1-2. A second paragraph, with **bold words** inside it.', '',
  '| Name | Note |', '| --- | --- |', '| alpha | first cell |', '| beta | second cell |', 'Table: Table 1-1. A small table.', ''
].join('\n')

const editor = () => makeEditor(SRC, [TgComments])

/** Selects the first occurrence of these words inside one text block. */
function select(e: ReturnType<typeof editor>, words: string, startsAt = 0): { from: number; to: number } {
  let found: { from: number; to: number } | null = null
  e.state.doc.descendants((node, pos) => {
    if (found || !node.isText) return !found
    const i = node.text!.indexOf(words, startsAt)
    if (i >= 0) found = { from: pos + i, to: pos + i + words.length }
    return true
  })
  if (!found) throw new Error(`"${words}" is not in the document`)
  const f = found as { from: number; to: number }
  e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, f.from, f.to)))
  return f
}

describe('selectionAnchor', () => {
  it('quotes the selected words with their label and up to 32 characters around them', () => {
    const e = editor()
    select(e, 'brown fox')
    const got = selectionAnchor(e)
    if ('error' in got) throw new Error(got.error)
    expect(got.anchor.quote).toBe('brown fox')
    // The context is the document's text, so it runs back over the blocks before this one.
    expect(got.anchor.prefix.endsWith('The quick ')).toBe(true)
    expect(got.anchor.prefix.length).toBeLessThanOrEqual(32)
    expect(got.anchor.suffix.startsWith(' jumps over the lazy dog.')).toBe(true)
    expect(got.anchor.label).toBe('1-1')
  })

  it('has no anchor for a caret', () => {
    const e = editor()
    caretIn(e, '1-1')
    expect(selectionAnchor(e)).toEqual({ error: 'Select the words to comment on first.' })
  })

  it('reads across inline marks: bold words are part of the paragraph text', () => {
    const e = editor()
    select(e, 'with ')
    const from = e.state.selection.from
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, from, from + 'with bold words'.length)))
    const got = selectionAnchor(e)
    if ('error' in got) throw new Error(got.error)
    expect(got.anchor.quote).toBe('with bold words')
  })

  it('a selection that runs over two paragraphs is one quote that can be found again', () => {
    const e = editor()
    const a = select(e, 'lazy dog.')
    const b = select(e, 'A second paragraph')
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, a.from, b.to)))
    const got = selectionAnchor(e)
    if ('error' in got) throw new Error(got.error)
    expect(got.anchor.quote).toContain('lazy dog.')
    expect(got.anchor.quote).toContain('A second paragraph')
    const at = locate(docOf(e), got.anchor)
    expect(at).not.toBeNull()
    expect(at!.endBlockId).toBeDefined()
    expect(locatedRange(e.state.doc, at!)).toEqual({ from: a.from, to: b.to })
  })
})

describe('positions and block offsets', () => {
  it('round-trip at every position of every text block, tables included', () => {
    const e = editor()
    let checked = 0
    e.state.doc.descendants((node, pos) => {
      if (!node.isTextblock) return true
      for (let p = pos + 1; p <= pos + 1 + node.content.size; p++) {
        const at = posToBlockOffset(e.state.doc, p)
        expect(at, `position ${p}`).not.toBeNull()
        expect(blockOffsetToPos(e.state.doc, at!.blockId, at!.offset), `position ${p}`).toBe(p)
        checked++
      }
      return false
    })
    expect(checked).toBeGreaterThan(80)
  })

  it('a quote inside a table cell is found again in that cell', () => {
    const e = editor()
    select(e, 'second cell')
    const got = selectionAnchor(e)
    if ('error' in got) throw new Error(got.error)
    const at = locate(docOf(e), got.anchor)!
    const range = locatedRange(e.state.doc, at)!
    expect(e.state.doc.textBetween(range.from, range.to)).toBe('second cell')
  })

  it('is null for a block that is gone', () => {
    const e = editor()
    expect(blockOffsetToPos(e.state.doc, 'no-such-block', 0)).toBeNull()
    expect(locatedRange(e.state.doc, { blockId: 'no-such-block', from: 0, to: 3 })).toBeNull()
  })
})

describe('highlights', () => {
  const marked = (e: ReturnType<typeof editor>): string[] => [...e.view.dom.querySelectorAll('.thread-hl')].map((n) => n.textContent ?? '')

  it('are drawn over the words, with the kind as a class and the thread as data', () => {
    const e = editor()
    const r = select(e, 'brown fox')
    setCommentMarks(e, [{ id: 't1', ...r, kind: 'open' }])
    const el = e.view.dom.querySelector('.thread-hl')!
    expect(el.textContent).toBe('brown fox')
    expect(el.classList.contains('open')).toBe(true)
    expect((el as HTMLElement).dataset.thread).toBe('t1')
  })

  it('follow typing before them and inside the paragraph, and are not part of the document or its undo history', () => {
    const e = editor()
    const r = select(e, 'brown fox')
    const before = textOf(e)
    setCommentMarks(e, [{ id: 't1', ...r, kind: 'open' }])
    expect(textOf(e)).toBe(before)
    caretIn(e, '1-1', 'start')
    typeText(e, 'Indeed, ')
    expect(marked(e)).toEqual(['brown fox'])
    // The marks are not an edit: the first undo takes back the typing, not the highlight.
    expect(e.can().undo()).toBe(true)
    e.commands.undo()
    expect(textOf(e)).toBe(before)
    expect(marked(e)).toEqual(['brown fox'])
  })

  it('are replaced as a set, and cleared by an empty one', () => {
    const e = editor()
    const a = select(e, 'brown fox')
    const b = select(e, 'second paragraph')
    setCommentMarks(e, [{ id: 'a', ...a, kind: 'open' }, { id: 'b', ...b, kind: 'selected' }])
    expect(marked(e)).toEqual(['brown fox', 'second paragraph'])
    setCommentMarks(e, [{ id: 'b', ...b, kind: 'open' }])
    expect(marked(e)).toEqual(['second paragraph'])
    setCommentMarks(e, [])
    expect(marked(e)).toEqual([])
  })

  it('ignore ranges that are empty or outside the document', () => {
    const e = editor()
    setCommentMarks(e, [{ id: 'x', from: 5, to: 5, kind: 'open' }, { id: 'y', from: 0, to: 99999, kind: 'open' }])
    expect(marked(e)).toEqual([])
  })

  it('a click on one picks its thread; a draft is not a thread', () => {
    const e = editor()
    const picked = vi.fn()
    setCommentPick(picked)
    const r = select(e, 'brown fox')
    setCommentMarks(e, [{ id: 't1', ...r, kind: 'open' }])
    e.view.dom.querySelector('.thread-hl')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(picked).toHaveBeenCalledWith('t1')
    picked.mockClear()
    setCommentMarks(e, [{ id: 'draft', ...r, kind: 'draft' }])
    e.view.dom.querySelector('.thread-hl')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(picked).not.toHaveBeenCalled()
  })
})
