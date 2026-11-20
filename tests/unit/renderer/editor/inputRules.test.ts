// @vitest-environment jsdom
// Typed TG syntax: one case per rule, and Backspace right after a conversion undoes it.
import { describe, expect, it } from 'vitest'
import { plainText } from '@shared/tg/inline'
import type { Block, BlockOf } from '@shared/tg/model'
import { CHAPTER, caretIn, docOf, makeEditor, press, textOf, typeText } from './harness'

/** The editor with an empty numbered paragraph after 1-2, the caret in it (what Ctrl+Enter makes). */
function withEmptyParagraph() {
  const e = makeEditor()
  caretIn(e, '1-2')
  expect(press(e, 'Enter', { ctrl: true })).toBe(true)
  return e
}

const blockWith = (e: ReturnType<typeof makeEditor>, id: string): Block => docOf(e).blocks.find((b) => b.id === id)!
const focusId = (e: ReturnType<typeof makeEditor>): string => e.state.selection.$from.parent.attrs.id as string

describe('block rules', () => {
  it('"## " makes a band; in a chapter it is a numbered section', () => {
    const e = withEmptyParagraph()
    const id = focusId(e)
    typeText(e, '## ')
    const band = blockWith(e, id) as BlockOf<'band'>
    expect(band.type).toBe('band')
    expect(band.section).toBe(true)
    expect(band.numeral).toBe('I')
    typeText(e, 'Heading')
    expect(textOf(e)).toContain('## Section I - Heading\n')
    // The empty numbered paragraph is gone, so the paragraph after it is 1-3 again.
    expect(textOf(e)).toContain('1-3. Third, see paragraph 1-2.')
  })

  it('"## " in a front part makes a plain band', () => {
    const e = makeEditor()
    caretIn(e, 'P-1')
    press(e, 'Enter', { ctrl: true })
    const id = focusId(e)
    typeText(e, '## ')
    expect((blockWith(e, id) as BlockOf<'band'>).section).toBe(false)
  })

  it('"### " makes a subhead', () => {
    const e = withEmptyParagraph()
    const id = focusId(e)
    typeText(e, '### Part')
    const b = blockWith(e, id) as BlockOf<'subhead'>
    expect(b.type).toBe('subhead')
    expect(plainText(b.text)).toBe('Part')
    expect(textOf(e)).toContain('### Part\n')
  })

  it('"> " makes a note', () => {
    const e = withEmptyParagraph()
    const id = focusId(e)
    typeText(e, '> Careful.')
    expect(blockWith(e, id).type).toBe('note')
    expect(textOf(e)).toContain('> Careful.\n')
  })

  it('"- " makes a bullet at level 1', () => {
    const e = withEmptyParagraph()
    const id = focusId(e)
    typeText(e, '- one')
    const b = blockWith(e, id) as BlockOf<'bullet'>
    expect(b.type).toBe('bullet')
    expect(b.level).toBe(1)
    expect(textOf(e)).toContain('- one\n')
  })

  it('works in an unnumbered empty paragraph too', () => {
    const e = makeEditor('# Chapter 1 - One\n<!-- header: One -->\n\nBody.\n')
    caretIn(e, 'Body.')
    press(e, 'Enter')
    typeText(e, '- ')
    expect(docOf(e).blocks.at(-1)!.type).toBe('bullet')
  })

  it('does not fire when the marker is not alone in an empty paragraph', () => {
    const e = makeEditor()
    caretIn(e, '1-2')
    typeText(e, ' x## ')
    expect(blockWith(e, docOf(e).blocks.find((b) => b.type === 'para' && b.label === '1-2')!.id).type).toBe('para')
    expect(textOf(e)).toContain('1-2. Second. x## ')
    // At the start of a paragraph that has text: the marker stays text.
    const f = makeEditor()
    caretIn(f, '1-1', 'start')
    typeText(f, '- ')
    expect(docOf(f).blocks.some((b) => b.type === 'bullet')).toBe(false)
    expect(textOf(f)).toContain('1-1. - First.')
  })

  for (const [marker, type] of [['## ', 'band'], ['### ', 'subhead'], ['> ', 'note'], ['- ', 'bullet']] as const) {
    it(`Backspace right after "${marker}" gives the paragraph back with the typed characters`, () => {
      const e = withEmptyParagraph()
      const id = focusId(e)
      const before = textOf(e)
      typeText(e, marker)
      expect(blockWith(e, id).type).toBe(type)
      expect(press(e, 'Backspace')).toBe(true)
      const b = blockWith(e, id) as BlockOf<'para'>
      expect(b.type).toBe('para')
      expect(b.numbered).toBe(true)
      expect(plainText(b.text)).toBe(marker)
      // The caret is after the marker, and the numbering is back as it was.
      expect(e.state.selection.$from.parentOffset).toBe(marker.length)
      expect(docOf(e).blocks.filter((x) => x.type === 'para' && x.numbered).map((x) => (x as BlockOf<'para'>).label)).toEqual(['P-1', '1-1', '1-2', '1-3', '1-4'])
      expect(before).not.toBe(textOf(e))
    })
  }

  it('Backspace later, after typing, deletes a character as usual', () => {
    const e = withEmptyParagraph()
    const id = focusId(e)
    typeText(e, '- ab')
    expect(press(e, 'Backspace')).toBe(false)
    expect(blockWith(e, id).type).toBe('bullet')
  })
})

describe('mark rules', () => {
  const runs = (e: ReturnType<typeof makeEditor>, label: string) => (docOf(e).blocks.find((b) => b.type === 'para' && b.label === label) as BlockOf<'para'>).text

  it('**x** is bold and *x* is italic', () => {
    const e = makeEditor()
    caretIn(e, '1-1')
    typeText(e, ' a **bold** and *slanted* end')
    expect(runs(e, '1-1')).toEqual([
      { text: 'First. a ' },
      { text: 'bold', marks: ['bold'] },
      { text: ' and ' },
      { text: 'slanted', marks: ['italic'] },
      { text: ' end' }
    ])
    expect(textOf(e)).toContain('1-1. First. a **bold** and *slanted* end')
  })

  it('Backspace right after **x** gives the asterisks back', () => {
    const e = makeEditor()
    caretIn(e, '1-1')
    typeText(e, ' **bold**')
    expect(runs(e, '1-1').some((r) => r.marks?.includes('bold'))).toBe(true)
    expect(press(e, 'Backspace')).toBe(true)
    expect(runs(e, '1-1')).toEqual([{ text: 'First. **bold**' }])
  })

  it('leaves what TG reads as text alone: _x_, spaces inside, and asterisks inside a word', () => {
    const e = makeEditor()
    caretIn(e, '1-1')
    typeText(e, ' _under_ __twice__ ** spaced ** a*b*c snake_case_name 2 * 3 * 4')
    expect(runs(e, '1-1')).toEqual([{ text: 'First. _under_ __twice__ ** spaced ** a*b*c snake_case_name 2 * 3 * 4' }])
  })

  it('a typed address followed by a space becomes a link, without the punctuation after it', () => {
    const e = makeEditor()
    caretIn(e, '1-1')
    typeText(e, ' see https://example.com/a?b=1. Then')
    expect(runs(e, '1-1')).toEqual([
      { text: 'First. see ' },
      { text: 'https://example.com/a?b=1', href: 'https://example.com/a?b=1' },
      { text: '. Then' }
    ])
    expect(textOf(e)).toContain('[https://example.com/a?b=1](https://example.com/a?b=1)')
  })

  it('Backspace right after the space that made the link takes the link off', () => {
    const e = makeEditor()
    caretIn(e, '1-1')
    typeText(e, ' https://example.com ')
    expect(runs(e, '1-1').some((r) => r.href)).toBe(true)
    expect(press(e, 'Backspace')).toBe(true)
    expect(runs(e, '1-1')).toEqual([{ text: 'First. https://example.com ' }])
  })

  it('does not make a link of a word that only mentions http', () => {
    const e = makeEditor()
    caretIn(e, '1-1')
    typeText(e, ' the http protocol and ftp://x.y ')
    expect(runs(e, '1-1').some((r) => r.href)).toBe(false)
  })
})

describe('no typographic changes', () => {
  it('straight quotes, double hyphens and three dots stay as typed', () => {
    const e = makeEditor()
    caretIn(e, '1-1')
    typeText(e, ` "quoted" it's -- and ... (c) 1/2 ->`)
    expect(textOf(e)).toContain(`1-1. First. "quoted" it's -- and ... (c) 1/2 ->`)
  })
})

describe('keys', () => {
  it('Mod-B makes the selection bold', () => {
    const e = makeEditor()
    caretIn(e, '1-1')
    e.commands.selectTextblockStart()
    e.commands.setTextSelection({ from: e.state.selection.from, to: e.state.selection.from + 5 })
    expect(press(e, 'b', { ctrl: true })).toBe(true)
    expect((docOf(e).blocks.find((b) => b.type === 'para' && b.label === '1-1') as BlockOf<'para'>).text[0]).toEqual({ text: 'First', marks: ['bold'] })
  })

  it('has the guide text it started from', () => {
    expect(textOf(makeEditor())).toBe(CHAPTER.replace(/\n*$/, '\n'))
  })
})
