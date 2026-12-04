// @vitest-environment jsdom
// The formatting bar's editor functions (src/renderer/editor/format.ts): bold and italic, links, clear formatting,
// numbered paragraphs and new parts. Each one writes TG Markdown that reads back the same, and is one undo step.
import { describe, expect, it } from 'vitest'
import { TextSelection } from '@tiptap/pm/state'
import { parseTg } from '@shared/tg/parse'
import {
  checkLinkAddress, checkPart, clearFormatting, hasFormatting, hasFront, insertFront, insertPart, linkAt, marksAllowed, numberedBlocked, paraNumbered, setLink,
  toggleFormat, toggleNumbered
} from '@renderer/editor/format'
import { caretIn, docOf, makeEditor, press, textOf, typeText } from './harness'

type E = ReturnType<typeof makeEditor>

/** Selects the first occurrence of these words in the document's text. */
function select(e: E, words: string): void {
  let at = -1
  e.state.doc.descendants((node, pos) => {
    if (at >= 0 || !node.isText) return at < 0
    const i = node.text!.indexOf(words)
    if (i >= 0) at = pos + i
    return true
  })
  if (at < 0) throw new Error(`"${words}" is not in the document`)
  e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, at, at + words.length)))
}

const types = (e: E): string[] => docOf(e).blocks.map((b) => b.type)
const labels = (e: E): (string | null)[] => docOf(e).blocks.flatMap((b) => (b.type === 'para' && b.numbered ? [b.label] : []))
/** The text reads back as the same blocks: what the bar writes is TG Markdown. */
const roundTrips = (e: E): void => {
  const again = parseTg(textOf(e), null)
  expect(again.blocks.map((b) => b.type)).toEqual(types(e))
}

describe('bold and italic', () => {
  it('make the selected words bold or italic, and take it off again', () => {
    const e = makeEditor()
    select(e, 'Second')
    expect(toggleFormat(e, 'bold')).toBe(true)
    expect(textOf(e)).toContain('1-2. **Second**.')
    expect(toggleFormat(e, 'italic')).toBe(true)
    expect(textOf(e)).toContain('1-2. ***Second***.')
    toggleFormat(e, 'bold')
    toggleFormat(e, 'italic')
    expect(textOf(e)).toContain('1-2. Second.')
    roundTrips(e)
  })

  it('with nothing selected, make the next words typed bold', () => {
    const e = makeEditor()
    caretIn(e, '1-1')
    toggleFormat(e, 'bold')
    typeText(e, ' More')
    const para = docOf(e).blocks.find((b) => b.type === 'para' && b.label === '1-1')
    expect(para?.type === 'para' && para.text.at(-1)).toEqual({ text: ' More', marks: ['bold'] })
  })

  it('are refused in a chapter title, which is plain text', () => {
    const e = makeEditor()
    caretIn(e, 'One')
    expect(marksAllowed(e.state)).toBe(false)
    expect(toggleFormat(e, 'bold')).toBe(false)
    caretIn(e, '1-1')
    expect(marksAllowed(e.state)).toBe(true)
  })
})

describe('links', () => {
  it('link the selected words, change the address, and take the link off', () => {
    const e = makeEditor()
    select(e, 'Second')
    expect(setLink(e, 'https://example.test/a')).toBe(true)
    expect(textOf(e)).toContain('1-2. [Second](https://example.test/a).')
    // The caret anywhere in the link: change it, then remove it.
    caretIn(e, '1-2', 'start')
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, e.state.selection.from + 2)))
    expect(linkAt(e.state)).toBe('https://example.test/a')
    expect(setLink(e, 'https://example.test/b')).toBe(true)
    expect(textOf(e)).toContain('[Second](https://example.test/b)')
    expect(setLink(e, '')).toBe(true)
    expect(textOf(e)).toContain('1-2. Second.')
    roundTrips(e)
  })

  it('with nothing selected, type the given words as the link, and what is typed next is not part of it', () => {
    const e = makeEditor()
    caretIn(e, '1-1')
    // Words are needed when nothing is selected.
    expect(setLink(e, 'https://example.test')).toBe(false)
    typeText(e, ' See ')
    expect(setLink(e, 'https://example.test', 'the docs')).toBe(true)
    typeText(e, ' now.')
    expect(textOf(e)).toContain('1-1. First. See [the docs](https://example.test) now.')
  })

  it('change or remove the whole link when only part of it is selected', () => {
    const e = makeEditor('# Chapter 1 - One\n<!-- header: One -->\n\n1-1. Read [the user guide](https://example.test/a) first.\n')
    select(e, 'user')
    expect(linkAt(e.state)).toBe('https://example.test/a')
    expect(setLink(e, 'https://example.test/b')).toBe(true)
    expect(textOf(e)).toContain('1-1. Read [the user guide](https://example.test/b) first.')
    select(e, 'guide')
    expect(setLink(e, '')).toBe(true)
    expect(textOf(e)).toContain('1-1. Read the user guide first.')
  })

  it('refuse an address that is not http or https', () => {
    expect(checkLinkAddress('https://example.test/x?y=1')).toBeNull()
    expect(checkLinkAddress('http://127.0.0.1:47811/mcp')).toBeNull()
    expect(checkLinkAddress('example.test')).toMatch(/https:\/\//)
    expect(checkLinkAddress('ftp://example.test')).toMatch(/https:\/\//)
    expect(checkLinkAddress('https://a b')).toMatch(/no spaces/)
    const e = makeEditor()
    const before = textOf(e)
    select(e, 'Second')
    expect(setLink(e, 'javascript:alert(1)')).toBe(false)
    expect(textOf(e)).toBe(before)
  })
})

describe('clear formatting', () => {
  const SRC = '# Chapter 1 - One\n<!-- header: One -->\n\n1-1. **Lead.** Some *slanted* words and [a link](https://example.test) here.\n'

  it('takes bold, italic and links off the selected words', () => {
    const e = makeEditor(SRC)
    caretIn(e, '1-1', 'start')
    const from = e.state.selection.from
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, from, from + e.state.selection.$from.parent.content.size)))
    expect(hasFormatting(e.state)).toBe(true)
    expect(clearFormatting(e)).toBe(true)
    expect(textOf(e)).toContain('1-1. Lead. Some slanted words and a link here.')
    expect(hasFormatting(e.state)).toBe(false)
  })

  it('with nothing selected, clears only the formatted words the caret is in', () => {
    const e = makeEditor(SRC)
    select(e, 'slant')
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, e.state.selection.from + 2)))
    expect(clearFormatting(e)).toBe(true)
    expect(textOf(e)).toContain('1-1. **Lead.** Some slanted words and [a link](https://example.test) here.')
  })

  it('at the start of a paragraph with a bold lead-in, clears the lead-in', () => {
    const e = makeEditor(SRC)
    caretIn(e, '1-1', 'start')
    expect(hasFormatting(e.state)).toBe(true)
    clearFormatting(e)
    expect(textOf(e)).toContain('1-1. Lead. Some *slanted*')
  })

  it('has nothing to clear in plain words', () => {
    const e = makeEditor()
    caretIn(e, '1-2')
    expect(hasFormatting(e.state)).toBe(false)
    expect(clearFormatting(e)).toBe(false)
  })
})

describe('numbered paragraphs', () => {
  it('number a paragraph and take its number off; the labels after it and the references follow', () => {
    const e = makeEditor('# Chapter 1 - One\n<!-- header: One -->\n\n1-1. First.\n\nA plain lead-in.\n\n1-2. Second, see paragraph 1-2.\n')
    caretIn(e, 'A plain lead-in.')
    expect(paraNumbered(e.state)).toBe(false)
    expect(numberedBlocked(e.state, 'tg')).toBeNull()
    expect(toggleNumbered(e, 'tg')).toBe(true)
    expect(labels(e)).toEqual(['1-1', '1-2', '1-3'])
    expect(textOf(e)).toContain('1-2. A plain lead-in.\n\n1-3. Second, see paragraph 1-3.')
    expect(paraNumbered(e.state)).toBe(true)
    toggleNumbered(e, 'tg')
    expect(labels(e)).toEqual(['1-1', '1-2'])
    expect(textOf(e)).toContain('\n\nA plain lead-in.\n\n1-2. Second, see paragraph 1-2.')
  })

  it('keeps the caret where it was when renumbering rewrites a reference in the paragraph', () => {
    const e = makeEditor('# Chapter 1 - One\n<!-- header: One -->\n\n1-1. First.\n\nPlain, see paragraph 1-2.\n\n1-2. Second.\n')
    caretIn(e, 'Plain,', 'start')
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, e.state.selection.from + 3)))
    toggleNumbered(e, 'tg')
    expect(textOf(e)).toContain('1-2. Plain, see paragraph 1-3.\n\n1-3. Second.')
    expect(e.state.selection.$from.parent.textContent).toBe('Plain, see paragraph 1-3.')
    expect(e.state.selection.$from.parentOffset).toBe(3)
  })

  it('is one undo step, numbering included', () => {
    const e = makeEditor()
    const before = textOf(e)
    caretIn(e, '1-2')
    toggleNumbered(e, 'tg')
    expect(textOf(e)).not.toBe(before)
    e.commands.undo()
    expect(textOf(e)).toBe(before)
  })

  it('says why a paragraph can not be numbered', () => {
    const e = makeEditor('A paragraph before any part.\n\n# Chapter 1 - One\n<!-- header: One -->\n\n1-1. First.\n')
    caretIn(e, 'A paragraph before')
    expect(numberedBlocked(e.state, 'tg')).toMatch(/inside a chapter or appendix/)
    expect(toggleNumbered(e, 'tg')).toBe(false)
    caretIn(e, 'One')
    expect(numberedBlocked(e.state, 'tg')).toMatch(/in a paragraph/)
    // A style that numbers by headings (OPORD) has no labels to give; a numbered paragraph can still lose its number.
    caretIn(e, '1-1')
    expect(numberedBlocked(e.state, 'none')).toBeNull()
    const plain = makeEditor('# Chapter 1 - One\n<!-- header: One -->\n\nPlain.\n')
    caretIn(plain, 'Plain.')
    expect(numberedBlocked(plain.state, 'none')).toMatch(/by their headings/)
  })
})

describe('parts', () => {
  it('check the title and header words', () => {
    expect(checkPart('Battle drills', 'Battle Drills')).toBeNull()
    expect(checkPart('  ', 'Words')).toMatch(/title/)
    expect(checkPart('Title', '')).toMatch(/1 to 3 words/)
    expect(checkPart('Title', 'one two three four')).toMatch(/1 to 3 words/)
    expect(checkPart('Title', 'a --> b')).toMatch(/can't hold/)
  })

  it('insert a chapter after the block with the caret: what follows belongs to it, and is renumbered', () => {
    const e = makeEditor()
    caretIn(e, '1-1')
    expect(insertPart(e, 'chapter', 'Two', 'Second Part')).toBe(true)
    expect(types(e)).toEqual(['front', 'para', 'part', 'para', 'part', 'para', 'para'])
    expect(labels(e)).toEqual(['P-1', '1-1', '2-1', '2-2'])
    expect(textOf(e)).toContain('1-1. First.\n\n# Chapter 2 - Two\n<!-- header: Second Part -->\n\n2-1. Second.\n\n2-2. Third, see paragraph 2-1.')
    // The caret went into the paragraph that follows.
    expect(e.state.selection.$from.parent.textContent).toBe('Second.')
    roundTrips(e)
    e.commands.undo()
    expect(labels(e)).toEqual(['P-1', '1-1', '1-2', '1-3'])
  })

  it('put the caret in the paragraph after the new chapter even when renumbering rewrites a reference in it', () => {
    const e = makeEditor('# Chapter 1 - One\n<!-- header: One -->\n\n1-1. First.\n\n1-2. Second, see paragraph 1-3.\n\n1-3. Third.\n')
    caretIn(e, '1-1')
    insertPart(e, 'chapter', 'Two', 'Two')
    expect(textOf(e)).toContain('# Chapter 2 - Two\n<!-- header: Two -->\n\n2-1. Second, see paragraph 2-2.\n\n2-2. Third.')
    expect(e.state.selection.$from.parent.textContent).toBe('Second, see paragraph 2-2.')
    expect(e.state.selection.$from.parentOffset).toBe(0)
  })

  it('insert an appendix in place of an empty paragraph, with a paragraph to write in after it', () => {
    const e = makeEditor()
    caretIn(e, '1-3')
    press(e, 'Enter')
    expect(insertPart(e, 'appendix', 'Signals', 'Hand Signals')).toBe(true)
    expect(types(e).slice(-3)).toEqual(['para', 'part', 'para'])
    expect(e.state.selection.$from.parent.content.size).toBe(0)
    typeText(e, 'Use these.')
    expect(textOf(e)).toContain('1-3. Third, see paragraph 1-2.\n\n# Appendix A - Signals\n<!-- header: Hand Signals -->\n\nUse these.')
    roundTrips(e)
  })

  it('refuse a part with a bad title or header', () => {
    const e = makeEditor()
    const before = textOf(e)
    caretIn(e, '1-1')
    expect(insertPart(e, 'chapter', '', 'Words')).toBe(false)
    expect(insertPart(e, 'chapter', 'Title', 'too many header words here')).toBe(false)
    expect(textOf(e)).toBe(before)
  })

  it('insert a Preface at the top and an Introduction before the first chapter, once each', () => {
    const e = makeEditor('# Chapter 1 - One\n<!-- header: One -->\n\n1-1. First.\n')
    caretIn(e, '1-1')
    expect(hasFront(e.state.doc, 'Introduction')).toBe(false)
    expect(insertFront(e, 'Introduction')).toBe(true)
    typeText(e, 'Read this first.')
    caretIn(e, '1-1')
    expect(insertFront(e, 'Preface')).toBe(true)
    typeText(e, 'About this guide.')
    expect(types(e)).toEqual(['front', 'para', 'front', 'para', 'part', 'para'])
    expect(textOf(e)).toMatch(/^# Preface\n\nAbout this guide\.\n\n# Introduction\n\nRead this first\.\n\n# Chapter 1 - One/)
    expect(insertFront(e, 'Preface')).toBe(false)
    expect(insertFront(e, 'Introduction')).toBe(false)
    roundTrips(e)
  })
})
