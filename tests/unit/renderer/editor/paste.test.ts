// @vitest-environment jsdom
// Pasted HTML becomes TG blocks and marks; plain text keeps only text; the paste can be swapped in the same undo step.
import { closeHistory } from '@tiptap/pm/history'
import { beforeEach, describe, expect, it } from 'vitest'
import { plainText } from '@shared/tg/inline'
import type { Block, BlockOf, Inline } from '@shared/tg/model'
import { htmlToBlocks, pasteInto, swapPaste, tableFromRows, textToBlocks, tsvRows } from '@renderer/editor/paste'
import { useNotices } from '@renderer/store/notices'
import { CHAPTER, caretIn, docOf, makeEditor, press, textOf, typeText } from './harness'

const types = (b: Block[]): string[] => b.map((x) => x.type)
const textOfBlock = (b: Block): string => plainText((b as BlockOf<'para'>).text)

describe('htmlToBlocks', () => {
  it('maps h2 to a band, h3 to a subhead, li to bullets and table to a table', () => {
    const blocks = htmlToBlocks(
      '<h2>Section</h2><h3>Sub</h3><ul><li>one</li><li>two<ul><li>nested</li></ul></li></ul>' +
        '<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>'
    )
    expect(types(blocks)).toEqual(['band', 'subhead', 'bullet', 'bullet', 'bullet', 'table'])
    expect(plainText((blocks[0] as BlockOf<'band'>).title)).toBe('Section')
    expect(textOfBlock(blocks[1])).toBe('Sub')
    expect(blocks.slice(2, 5).map((b) => [textOfBlock(b), (b as BlockOf<'bullet'>).level])).toEqual([['one', 1], ['two', 1], ['nested', 2]])
    const t = blocks[5] as BlockOf<'table'>
    expect(t.rows.map((r) => r.map(plainText))).toEqual([['A', 'B'], ['1', '2']])
    expect(t.widths).toBeNull()
    expect(t.caption).toEqual({ number: null, text: [] })
  })

  it('makes ordered lists bullets too, and everything else a plain paragraph', () => {
    const blocks = htmlToBlocks('<ol><li>first</li></ol><h1>Big</h1><h4>Small</h4><div>in a div</div><blockquote>quoted</blockquote><p>para</p>')
    expect(types(blocks)).toEqual(['bullet', 'para', 'para', 'para', 'para', 'para'])
    expect(blocks.slice(1).map(textOfBlock)).toEqual(['Big', 'Small', 'in a div', 'quoted', 'para'])
  })

  it('keeps bold, italic and http(s) links, and nothing else about the text', () => {
    const [p] = htmlToBlocks(
      '<p><span style="color:red;font-size:20px;font-family:Comic Sans MS;text-decoration:underline">Hello <b>bold</b> <em>slant</em> ' +
        '<a href="https://example.com/x" style="color:blue">link</a> <a href="javascript:alert(1)">bad</a> <a href="mailto:a@b.c">mail</a> ' +
        '<font color="red" face="Arial" size="5">font</font> <u>under</u> <code>code</code></span></p>'
    )
    const runs = (p as BlockOf<'para'>).text
    expect(runs).toEqual([
      { text: 'Hello ' },
      { text: 'bold', marks: ['bold'] },
      { text: ' ' },
      { text: 'slant', marks: ['italic'] },
      { text: ' ' },
      { text: 'link', href: 'https://example.com/x' },
      { text: ' bad mail font under code' }
    ])
    // Only the three marks and a link survive: no style, color, font or size keys anywhere.
    for (const r of runs) expect(Object.keys(r).every((k) => ['text', 'marks', 'href'].includes(k))).toBe(true)
  })

  it('reads font-weight and font-style on spans, and Google Docs\' b with font-weight normal as not bold', () => {
    const [p] = htmlToBlocks(
      '<b style="font-weight:normal" id="docs-internal-guid-1"><p><span style="font-weight:700">Real</span> <span style="font-weight:400">plain</span> ' +
        '<span style="font-style:italic">slant</span> <span style="font-weight:600;font-style:italic">both</span></p></b>'
    )
    expect((p as BlockOf<'para'>).text).toEqual([
      { text: 'Real', marks: ['bold'] },
      { text: ' plain ' },
      { text: 'slant', marks: ['italic'] },
      { text: ' ' },
      { text: 'both', marks: ['bold', 'italic'] }
    ])
  })

  it('drops scripts, styles, pictures, hidden text and Word\'s extras; collapses white space', () => {
    const blocks = htmlToBlocks(
      '<style>p { color: red }</style><script>alert(1)</script><p class=MsoNormal>  one \n  two&nbsp;&nbsp;three<o:p></o:p></p>' +
        '<p><img src="x.png">after<span style="display:none">hidden</span></p><!--StartFragment--><p>&#8203;</p>'
    )
    expect(blocks.map(textOfBlock)).toEqual(['one two three', 'after'])
  })

  it('gives a pasted fragment of one phrase as one paragraph', () => {
    const blocks = htmlToBlocks('<meta charset="utf-8"><span style="color:#333">just <b>words</b></span>')
    expect(types(blocks)).toEqual(['para'])
    expect((blocks[0] as BlockOf<'para'>).text).toEqual([{ text: 'just ' }, { text: 'words', marks: ['bold'] }])
  })

  it('turns br into a space (TG has no line break) and pre into a paragraph per line', () => {
    const blocks = htmlToBlocks('<p>one<br>two</p><pre>line a\n\n   line b</pre>')
    expect(blocks.map(textOfBlock)).toEqual(['one two', 'line a', 'line b'])
  })

  it('reads a table with a caption, spans, ragged rows and a pipe in a cell', () => {
    const [t] = htmlToBlocks(
      '<table><caption>The <b>caption</b></caption><thead><tr><th colspan="2">Wide</th><th>C</th></tr></thead>' +
        '<tbody><tr><td>a | b</td><td>2</td></tr><tr><td><p>x</p><p>y</p></td></tr></tbody></table>'
    ) as BlockOf<'table'>[]
    expect(t.rows.map((r) => r.map(plainText))).toEqual([['Wide', '', 'C'], ['a / b', '2', ''], ['x y', '', '']])
    expect(t.caption!.text).toEqual([{ text: 'The ' }, { text: 'caption', marks: ['bold'] }])
  })

  it('has nothing for html without text', () => {
    expect(htmlToBlocks('<img src="x.png">')).toEqual([])
    expect(htmlToBlocks('<table><tr><td> </td></tr></table>')).toEqual([])
    expect(htmlToBlocks('')).toEqual([])
  })
})

describe('plain text', () => {
  it('keeps only the text, a paragraph for each line', () => {
    const blocks = textToBlocks('First **line** <b>x</b>\r\n\r\n  second line  \n')
    expect(blocks.map(textOfBlock)).toEqual(['First **line** <b>x</b>', 'second line'])
    for (const b of blocks) expect((b as BlockOf<'para'>).text.every((r) => !r.marks && !r.href)).toBe(true)
  })

  it('reads tab-separated text as rows, when every line has a tab', () => {
    expect(tsvRows('a\tb\r\n1\t2\r\n')).toEqual([['a', 'b'], ['1', '2']])
    expect(tsvRows('a\tb\tc\n1\t2')).toEqual([['a', 'b', 'c'], ['1', '2', '']])
    expect(tsvRows('a\tb')).toBeNull()
    expect(tsvRows('a\tb\nno tab here')).toBeNull()
    expect(tsvRows('just text\nmore text')).toBeNull()
    expect(tsvRows('\t\n\t')).toBeNull()
  })

  it('makes a table of rows, with an empty caption', () => {
    const t = tableFromRows([['H1', 'H|2'], ['', 'x']]) as BlockOf<'table'>
    expect(t.rows.map((r) => r.map(plainText))).toEqual([['H1', 'H/2'], ['', 'x']])
    expect(t.caption).toEqual({ number: null, text: [] })
  })
})

// ---------------------------------------------------------------- into the editor

const clip = (html: string, text = ''): { html: string; text: string } => ({ html, text })
const notice = () => useNotices.getState().list.at(-1)
beforeEach(() => useNotices.setState({ list: [] }))

/** The editor with an empty numbered paragraph after 1-2, the caret in it. */
function withEmptyParagraph() {
  const e = makeEditor()
  caretIn(e, '1-2')
  press(e, 'Enter', { ctrl: true })
  // The writer paused between making the paragraph and pasting: its own undo step.
  e.view.dispatch(closeHistory(e.state.tr))
  return e
}

describe('pasteInto', () => {
  it('pastes rich text as TG blocks in the numbering of the place it lands', () => {
    const e = withEmptyParagraph()
    expect(pasteInto(e.view, clip('<h2>Head</h2><p>Body <b>bold</b></p><ul><li>a</li></ul>', 'Head\nBody bold\na'))).toBe(true)
    expect(docOf(e).blocks.slice(5).map((b) => b.type)).toEqual(['band', 'para', 'bullet', 'para'])
    const out = textOf(e)
    expect(out).toContain('## Section I - Head')
    expect(out).toContain('1-3. Body **bold**')
    expect(out).toContain('- a')
    // The empty numbered paragraph the caret was in is gone; the paragraph after it keeps counting.
    expect(out).toContain('1-4. Third, see paragraph 1-2.')
  })

  it('merges a phrase into the text around the caret', () => {
    const e = makeEditor()
    caretIn(e, '1-1')
    e.commands.setTextSelection(e.state.selection.from - 1)
    pasteInto(e.view, clip('<span style="color:red"> very <i>nice</i> </span>', ' very nice '))
    expect(textOf(e)).toContain('1-1. First very *nice* .')
    expect(htmlToBlocks('<span> a </span>')).toEqual([expect.objectContaining({ text: [{ text: ' a ' }] })])
    expect(htmlToBlocks('<p> a </p>')).toEqual([expect.objectContaining({ text: [{ text: 'a' }] })])
  })

  it('merges the first and last paragraphs of several, and puts whole blocks between', () => {
    const e = makeEditor()
    caretIn(e, '1-1')
    typeText(e, ' ')
    e.view.dispatch(e.state.tr.insertText('!', e.state.selection.from))
    e.commands.setTextSelection(e.state.selection.from - 1)
    pasteInto(e.view, clip('<p>start</p><h3>Mid</h3><p>end</p>', 'start\nMid\nend'))
    const out = textOf(e)
    expect(out).toContain('1-1. First. start\n\n### Mid\n\n1-2. end!')
  })

  it('offers "Plain text instead" after a rich paste, and one undo takes both back', () => {
    const e = withEmptyParagraph()
    const before = textOf(e)
    pasteInto(e.view, clip('<h2>Head</h2><p>Body <b>bold</b></p>', 'Head\nBody bold'))
    const n = notice()!
    expect(n.action?.label).toBe('Plain text instead')
    const rich = textOf(e)
    n.action!.run()
    const swapped = textOf(e)
    expect(swapped).not.toBe(rich)
    expect(docOf(e).blocks.some((b) => b.type === 'band')).toBe(false)
    expect(swapped).toContain('1-3. Head\n\n1-4. Body bold\n\n1-5. Third, see paragraph 1-2.')
    // One step back is the text from before the paste, not the rich paste.
    e.commands.undo()
    expect(textOf(e)).toBe(before)
  })

  it('makes no offer when the paste has nothing to drop', () => {
    const e = withEmptyParagraph()
    pasteInto(e.view, clip('<p>just text</p>', 'just text'))
    expect(notice()).toBeUndefined()
    expect(textOf(e)).toContain('1-3. just text')
  })

  it('cannot swap once the writer has typed after the paste', () => {
    const e = withEmptyParagraph()
    pasteInto(e.view, clip('<h2>Head</h2>', 'Head'))
    const n = notice()!
    typeText(e, 'x')
    n.action!.run()
    expect(docOf(e).blocks.some((b) => b.type === 'band')).toBe(true)
    expect(notice()!.kind).toBe('warn')
  })

  it('Ctrl+Shift+V pastes only the text', () => {
    const e = withEmptyParagraph()
    pasteInto(e.view, clip('<h2>Head</h2><p><b>Body</b></p>', 'Head\nBody'), { plain: true })
    expect(docOf(e).blocks.some((b) => b.type === 'band')).toBe(false)
    expect(textOf(e)).toContain('1-3. Head\n\n1-4. Body\n')
    expect(textOf(e)).not.toContain('**Body**')
    expect(notice()).toBeUndefined()
  })

  it('leaves Press-to-Press copies and files to the editor itself', () => {
    const e = withEmptyParagraph()
    expect(pasteInto(e.view, clip('<p data-pm-slice="1 1 []">x</p>', 'x'))).toBe(false)
    expect(pasteInto(e.view, clip('', ''))).toBe(false)
    expect(pasteInto(e.view, clip('<img src="x.png">', ''))).toBe(false)
  })

  it('offers "Paste as table" for tab-separated text, and the swap makes the table in the same undo step', () => {
    const e = withEmptyParagraph()
    const before = textOf(e)
    expect(pasteInto(e.view, clip('', 'Name\tKeys\nCut\tShift+3\nEdit\tShift+4\n'))).toBe(true)
    expect(docOf(e).blocks.filter((b) => b.type === 'table')).toHaveLength(0)
    const n = notice()!
    expect(n.action?.label).toBe('Paste as table')
    n.action!.run()
    const t = docOf(e).blocks.find((b) => b.type === 'table') as BlockOf<'table'>
    expect(t.rows.map((r) => r.map(plainText))).toEqual([['Name', 'Keys'], ['Cut', 'Shift+3'], ['Edit', 'Shift+4']])
    expect(t.caption!.number).toBe('1-1')
    expect(textOf(e)).toContain('| Name | Keys |')
    e.commands.undo()
    expect(textOf(e)).toBe(before)
  })

  it('turns a pasted HTML table into a table straight away', () => {
    const e = withEmptyParagraph()
    pasteInto(e.view, clip('<table><tr><td>A</td><td>B</td></tr><tr><td>1</td><td>2</td></tr></table>', 'A\tB\n1\t2'))
    expect(docOf(e).blocks.filter((b) => b.type === 'table')).toHaveLength(1)
    expect(textOf(e)).toContain('| A | B |\n| --- | --- |\n| 1 | 2 |\nTable: Table 1-1.')
  })

  it('pastes into a table cell as one line of text', () => {
    const e = makeEditor('# Chapter 1 - One\n<!-- header: One -->\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\nTable: Table 1-1. T.\n')
    let at = -1
    e.state.doc.descendants((n, p) => {
      if (at < 0 && n.type.name === 'tgCell' && n.textContent === '1') at = p + 2
      return at < 0
    })
    e.commands.setTextSelection(at)
    pasteInto(e.view, clip('<p>x</p><h2>y</h2><p>z <b>w</b></p>', 'x\ny\nz w'))
    expect(textOf(e)).toContain('| 1x y z **w** | 2 |')
  })
})

describe('swapPaste', () => {
  it('says so when there is nothing to swap', () => {
    const e = makeEditor()
    expect(swapPaste(e.view, 'plain')).toBe(false)
    expect(notice()!.text).toMatch(/can't be switched/)
  })

  it('leaves the bytes of an untouched document alone', () => {
    expect(textOf(makeEditor())).toBe(CHAPTER)
  })
})
