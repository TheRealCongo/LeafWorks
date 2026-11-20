// @vitest-environment jsdom
// Enter, Shift+Enter, Ctrl+Enter, Ctrl+Shift+Enter (page break) and Alt+X in the editor.
import { closeHistory } from '@tiptap/pm/history'
import { describe, expect, it } from 'vitest'
import { plainText } from '@shared/tg/inline'
import type { BlockOf } from '@shared/tg/model'
import { caretIn, docOf, makeEditor, press, textOf, typeText } from './harness'

const types = (e: ReturnType<typeof makeEditor>): string[] => docOf(e).blocks.map((b) => b.type)
const labels = (e: ReturnType<typeof makeEditor>): (string | null)[] => docOf(e).blocks.flatMap((b) => (b.type === 'para' && b.numbered ? [b.label] : []))

describe('Enter and Shift+Enter', () => {
  for (const shift of [false, true]) {
    const name = shift ? 'Shift+Enter' : 'Enter'

    it(`${name} at the end of a numbered paragraph starts the next numbered one`, () => {
      const e = makeEditor()
      caretIn(e, '1-1')
      expect(press(e, 'Enter', { shift })).toBe(true)
      typeText(e, 'Inserted.')
      expect(labels(e)).toEqual(['P-1', '1-1', '1-2', '1-3', '1-4'])
      expect(textOf(e)).toContain('1-1. First.\n\n1-2. Inserted.\n\n1-3. Second.')
      // The numbering after it moved, and the reference followed.
      expect(textOf(e)).toContain('1-4. Third, see paragraph 1-3.')
    })

    it(`${name} in the middle of a paragraph splits it into two of the same kind`, () => {
      const e = makeEditor()
      caretIn(e, '1-1')
      e.commands.setTextSelection(e.state.selection.from - 3)
      expect(press(e, 'Enter', { shift })).toBe(true)
      expect(textOf(e)).toContain('1-1. Fir\n\n1-2. st.\n\n1-3. Second.')
    })

    it(`${name} at the end of a bullet starts another bullet at the same level; on an empty one it ends the list`, () => {
      const e = makeEditor('# Chapter 1 - One\n<!-- header: One -->\n\n1-1. Lead:\n\n- one\n  - two\n')
      caretIn(e, 'two')
      press(e, 'Enter', { shift })
      typeText(e, 'three')
      const bullets = docOf(e).blocks.filter((b) => b.type === 'bullet') as BlockOf<'bullet'>[]
      expect(bullets.map((b) => [plainText(b.text), b.level])).toEqual([['one', 1], ['two', 2], ['three', 2]])
      press(e, 'Enter', { shift })
      press(e, 'Enter', { shift })
      expect(types(e).slice(-2)).toEqual(['bullet', 'para'])
    })

    it(`${name} at the end of an unnumbered paragraph or a note never makes a chapter`, () => {
      const e = makeEditor('# Chapter 1 - One\n<!-- header: One -->\n\nDeck.\n\n> A note.\n')
      caretIn(e, 'Deck.')
      press(e, 'Enter', { shift })
      expect(types(e)).toEqual(['part', 'para', 'para', 'note'])
      expect((docOf(e).blocks[2] as BlockOf<'para'>).numbered).toBe(false)
      caretIn(e, 'A note.')
      press(e, 'Enter', { shift })
      expect(types(e)).toEqual(['part', 'para', 'para', 'note', 'para'])
      expect((docOf(e).blocks[4] as BlockOf<'para'>).numbered).toBe(true)
    })
  }

  it('Ctrl+Enter starts a numbered paragraph after any block', () => {
    const e = makeEditor()
    caretIn(e, '1-2')
    expect(press(e, 'Enter', { ctrl: true })).toBe(true)
    expect(labels(e)).toEqual(['P-1', '1-1', '1-2', '1-3', '1-4'])
  })
})

describe('Ctrl+Shift+Enter', () => {
  it('puts a page break after the block and the caret in the block after it', () => {
    const e = makeEditor()
    caretIn(e, '1-1')
    expect(press(e, 'Enter', { ctrl: true, shift: true })).toBe(true)
    expect(types(e)).toEqual(['front', 'para', 'part', 'para', 'pagebreak', 'para', 'para'])
    expect(textOf(e)).toContain('1-1. First.\n\n<!-- pagebreak -->\n\n1-2. Second.')
    // The caret went into the paragraph that follows, not into a new one.
    expect(e.state.selection.$from.parent.textContent).toBe('Second.')
    expect(e.state.selection.$from.parentOffset).toBe(0)
  })

  it('takes the place of an empty paragraph', () => {
    const e = makeEditor()
    caretIn(e, '1-2')
    press(e, 'Enter', { ctrl: true })
    press(e, 'Enter', { ctrl: true, shift: true })
    expect(types(e)).toEqual(['front', 'para', 'part', 'para', 'para', 'pagebreak', 'para'])
    expect(labels(e)).toEqual(['P-1', '1-1', '1-2', '1-3'])
  })

  it('adds an empty paragraph after a break at the end of the document', () => {
    const e = makeEditor()
    caretIn(e, '1-3')
    press(e, 'Enter', { ctrl: true, shift: true })
    expect(types(e).slice(-2)).toEqual(['pagebreak', 'para'])
    expect(e.state.selection.$from.parent.type.name).toBe('tgPara')
    expect(e.state.selection.$from.parent.content.size).toBe(0)
    typeText(e, 'After.')
    expect(textOf(e)).toContain('<!-- pagebreak -->\n\n1-4. After.')
  })

  it('is one undo step', () => {
    const e = makeEditor()
    const before = textOf(e)
    caretIn(e, '1-1')
    press(e, 'Enter', { ctrl: true, shift: true })
    expect(textOf(e)).not.toBe(before)
    e.commands.undo()
    expect(textOf(e)).toBe(before)
  })
})

describe('Alt+X', () => {
  it('turns the hex code before the caret into its character', () => {
    const e = makeEditor()
    caretIn(e, '1-1')
    typeText(e, ' 00B0')
    expect(press(e, 'x', { alt: true })).toBe(true)
    expect(textOf(e)).toContain('1-1. First. °\n')
    typeText(e, ' U+20AC')
    press(e, 'x', { alt: true })
    expect(textOf(e)).toContain('1-1. First. ° €\n')
  })

  it('keeps the bold of the text it replaces', () => {
    const e = makeEditor()
    caretIn(e, '1-1')
    typeText(e, ' **2264**')
    // The rule made it bold; Alt+X gives the same mark to the character.
    press(e, 'x', { alt: true })
    const p = docOf(e).blocks.find((b) => b.type === 'para' && b.label === '1-1') as BlockOf<'para'>
    expect(p.text.at(-1)).toEqual({ text: '≤', marks: ['bold'] })
  })

  it('does nothing when there is no code, and is one undo step', () => {
    const e = makeEditor()
    caretIn(e, '1-1')
    const before = textOf(e)
    expect(press(e, 'x', { alt: true })).toBe(true)
    expect(textOf(e)).toBe(before)
    typeText(e, ' 2713')
    e.view.dispatch(closeHistory(e.state.tr))
    press(e, 'x', { alt: true })
    expect(textOf(e)).toContain('First. ✓\n')
    e.commands.undo()
    expect(textOf(e)).toContain('First. 2713\n')
  })
})
