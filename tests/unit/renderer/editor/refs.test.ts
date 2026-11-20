// @vitest-environment jsdom
// References in the editor: underlined as the text changes, a hover with the target's first line, Ctrl+click to go there,
// and the list the Insert reference picker shows.
import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { firstLine, goToBlock, referenceTargets, refTitle } from '@renderer/editor/refs'
import { caretIn, docOf, makeEditor, typeText } from './harness'

const SRC = [
  '# Chapter 1 - One', '<!-- header: One -->', '',
  '1-1. **Before you start.** Bifrost Studio comes as a small setup program that downloads the program itself from the web, which takes a while on slow lines.', '',
  '1-2. Work down the window, see paragraph 1-1 and Table 1-1. Or paragraphs 1-1 and 1-3; Figure 1-1 too.', '',
  '| A | B |', '| --- | --- |', '| 1 | 2 |', 'Table: Table 1-1. Installer settings.', '',
  '![Figure 1-1. The window.](figures/w.png)', '',
  '1-3. Last.', ''
].join('\n')

const spans = (e: ReturnType<typeof makeEditor>): { text: string; ref: string }[] =>
  [...e.view.dom.querySelectorAll<HTMLElement>('.tg-ref')].map((el) => ({ text: el.textContent ?? '', ref: el.dataset.ref ?? '' }))

describe('reference underlines', () => {
  it('draw each reference, with its keyword on the first label of a list', () => {
    const e = makeEditor(SRC)
    expect(spans(e)).toEqual([
      { text: 'paragraph 1-1', ref: '1-1' },
      { text: 'Table 1-1', ref: 'Table 1-1' },
      { text: 'paragraphs 1-1', ref: '1-1' },
      { text: '1-3', ref: '1-3' },
      { text: 'Figure 1-1', ref: 'Figure 1-1' }
    ])
  })

  it('follow the text as it is typed and deleted, one block at a time', () => {
    const e = makeEditor(SRC)
    caretIn(e, '1-3')
    typeText(e, ' See paragraph 1-2.')
    expect(spans(e).at(-1)).toEqual({ text: 'paragraph 1-2', ref: '1-2' })
    expect(spans(e)).toHaveLength(6)
    // Delete "paragraph " so it is no longer a reference.
    const { $from } = e.state.selection
    const from = $from.start() + $from.parent.textContent.indexOf('paragraph')
    e.view.dispatch(e.state.tr.delete(from, from + 'paragraph '.length))
    expect(spans(e)).toHaveLength(5)
  })

  it('are drawn where references live: not in a band, a subhead or a comment', () => {
    const e = makeEditor('# Chapter 1 - One\n<!-- header: One -->\n\n1-1. A.\n\n### See paragraph 1-1\n\n<!-- note: paragraph 1-1 -->\n\n> A note about paragraph 1-1.\n')
    expect(spans(e)).toEqual([{ text: 'paragraph 1-1', ref: '1-1' }])
  })
})

describe('hover and Ctrl+click', () => {
  const over = (el: Element): void => void el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  const tip = (): string | null => {
    const t = document.querySelector<HTMLElement>('.ref-tip')
    return t && !t.hidden ? t.textContent : null
  }

  it('shows the first line of the target', () => {
    const e = makeEditor(SRC)
    const [para, table, , , fig] = [...e.view.dom.querySelectorAll<HTMLElement>('.tg-ref')]
    over(para)
    expect(para.title).toBe('')
    expect(tip()).toMatch(/^Paragraph 1-1: Before you start\. Bifrost Studio comes as a small setup program .{20,}… \(Ctrl\+click goes there\)$/)
    over(table)
    expect(tip()).toBe('Table 1-1: Installer settings. (Ctrl+click goes there)')
    over(fig)
    expect(tip()).toBe('Figure 1-1: The window. (Ctrl+click goes there)')
    // It goes when the pointer leaves, and when a key is pressed.
    fig.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }))
    expect(tip()).toBeNull()
    over(fig)
    expect(tip()).not.toBeNull()
    e.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    expect(tip()).toBeNull()
  })

  it('says when the reference names nothing', () => {
    const e = makeEditor(SRC)
    caretIn(e, '1-3')
    typeText(e, ' See paragraph 1-9.')
    const el = [...e.view.dom.querySelectorAll<HTMLElement>('.tg-ref')].at(-1)!
    over(el)
    expect(tip()).toBe('Nothing is numbered 1-9 now. Check the number.')
  })

  it('keeps the hover current when the target changes', () => {
    const e = makeEditor(SRC)
    over(e.view.dom.querySelector<HTMLElement>('.tg-ref')!)
    const before = tip()
    caretIn(e, '1-1', 'start')
    typeText(e, 'X')
    over(e.view.dom.querySelector<HTMLElement>('.tg-ref')!)
    expect(tip()).not.toBe(before)
    expect(tip()).toContain('XBefore you start.')
  })

  it('goes to the target on Ctrl+click, and only then', () => {
    const e = makeEditor(SRC)
    const el = [...e.view.dom.querySelectorAll<HTMLElement>('.tg-ref')][1] // Table 1-1
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(e.state.selection.$from.parent.type.name).not.toBe('tgTableCaption')
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }))
    const table = docOf(e).blocks.find((b) => b.type === 'table')!
    expect(e.state.selection.$from.node(1).attrs.id).toBe(table.id)
  })

  it('goToBlock puts the caret in the block, or says there is none', () => {
    const e = makeEditor(SRC)
    const last = docOf(e).blocks.at(-1)!
    expect(goToBlock(e.view, last.id)).toBe(true)
    expect(e.state.selection.$from.parent.textContent).toBe('Last.')
    expect(goToBlock(e.view, 'b_nothing')).toBe(false)
  })
})

describe('referenceTargets', () => {
  it('lists the numbered paragraphs, tables and figures in order, with the text the picker types', () => {
    const doc = parseTg(SRC)
    const t = referenceTargets(doc)
    expect(t.map((x) => [x.kind, x.label, x.text])).toEqual([
      ['paragraph', '1-1', 'paragraph 1-1'],
      ['paragraph', '1-2', 'paragraph 1-2'],
      ['table', 'Table 1-1', 'Table 1-1'],
      ['figure', 'Figure 1-1', 'Figure 1-1'],
      ['paragraph', '1-3', 'paragraph 1-3']
    ])
    expect(t[0].line.startsWith('Before you start.')).toBe(true)
    expect(t[2].line).toBe('Installer settings.')
    expect(t[3].line).toBe('The window.')
  })

  it('leaves out unnumbered paragraphs and parts', () => {
    const doc = parseTg('# Chapter 1 - One\n<!-- header: One -->\n\nDeck.\n\n1-1. Real.\n')
    expect(referenceTargets(doc).map((x) => x.text)).toEqual(['paragraph 1-1'])
  })

  it('names the first line of a block briefly', () => {
    const doc = parseTg(SRC)
    const long = doc.blocks.find((b) => b.type === 'para' && b.label === '1-1')!
    expect(firstLine(long, 40)).toBe('Before you start. Bifrost Studio comes…')
    expect(refTitle(doc, '1-3')).toBe('Paragraph 1-3: Last. (Ctrl+click goes there)')
    expect(refTitle(doc, 'Chapter 1')).toBe('Chapter 1: One (Ctrl+click goes there)')
  })
})
