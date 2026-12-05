// @vitest-environment jsdom
// Print Layout (src/renderer/word/printLayout.ts and pageMarks.ts): sheet geometry for Letter and A4 landscape, the
// spacer sizes that put each page's first line at its sheet's top margin (a paragraph that starts a page, a paragraph
// split across two pages, text that has run past a page start), the sheet count, which spacer each start gets (a
// whole table row when the layout names one), and which header or footer each sheet shows with its page number.
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { SHEET_GAP, fillPageFields, sheetCount, sheetGeom, sheetTop, spacerHeights, storyKind } from '@renderer/word/printLayout'
import { WordPageMarks, setPageMarks } from '@renderer/word/pageMarks'
import { wordExtensions } from '@renderer/word/schema'

const LETTER = { width: 12240, height: 15840, top: 1440, right: 1440, bottom: 1440, left: 1440 }
const A4_LANDSCAPE = { width: 16838, height: 11906, top: 1134, right: 1134, bottom: 1134, left: 1134 }

describe('sheet geometry', () => {
  it('draws Letter as 816 by 1056 pixels with one-inch margins, each sheet a gap below the last', () => {
    const g = sheetGeom(LETTER)
    expect(g).toEqual({ width: 816, height: 1056, top: 96, right: 96, bottom: 96, left: 96, gap: SHEET_GAP })
    expect([1, 2, 3].map((p) => sheetTop(p, g))).toEqual([0, 1056 + SHEET_GAP, 2 * (1056 + SHEET_GAP)])
  })

  it('draws A4 landscape 1123 pixels wide and 794 high', () => {
    const g = sheetGeom(A4_LANDSCAPE)
    expect(Math.round(g.width)).toBe(1123)
    expect(Math.round(g.height)).toBe(794)
    expect(g.top).toBeCloseTo(75.6, 5)
    expect(sheetTop(2, g)).toBeCloseTo(g.height + SHEET_GAP, 5)
  })
})

describe('spacer heights', () => {
  const g = sheetGeom(LETTER)

  it('moves a paragraph that starts page 2 to the second sheet, below its top margin', () => {
    // The paragraph's box would start 900 px down; page 2's text starts at 1076 + 96.
    const { heights, over } = spacerHeights([{ page: 2, raw: 900 }], g)
    expect(heights).toEqual([1056 + SHEET_GAP + 96 - 900])
    expect(over).toBe(false)
  })

  it('counts the spacers above when it sizes the next one', () => {
    const { heights } = spacerHeights([{ page: 2, raw: 900 }, { page: 3, raw: 1800 }], g)
    const first = 1172 - 900
    expect(heights[0]).toBe(first)
    // Page 3's text sits at 1800 + the first spacer without its own; it has to reach 2 * 1076 + 96.
    expect(heights[1]).toBe(2 * 1076 + 96 - (1800 + first))
    expect(1800 + heights[0] + heights[1]).toBe(sheetTop(3, g) + g.top)
  })

  it('splits a paragraph across two sheets: the block after the last line on page 1 reaches page 2', () => {
    // A gap block is where a line ends, inside the paragraph: the same rule puts the next line at the margin.
    const { heights } = spacerHeights([{ page: 2, raw: 955.5 }], g)
    expect(955.5 + heights[0]).toBe(sheetTop(2, g) + g.top)
  })

  it('gives a start the text has already run past no spacer, and says the layout is behind', () => {
    const { heights, over } = spacerHeights([{ page: 2, raw: 1300 }, { page: 3, raw: 1400 }], g)
    expect(heights[0]).toBe(0)
    expect(over).toBe(true)
    // The next start is sized from where the text really is, so it still lands on its sheet.
    expect(1400 + heights[1]).toBe(sheetTop(3, g) + g.top)
  })
})

describe('sheet count', () => {
  const g = sheetGeom(LETTER)

  it('draws as many sheets as the layout found pages', () => {
    expect(sheetCount(3, 2 * 1076 + 500, g)).toBe(3)
    expect(sheetCount(0, 10, g)).toBe(1)
  })

  it('adds a sheet while the text runs past the last one before the next layout', () => {
    expect(sheetCount(1, 1056, g)).toBe(1)
    expect(sheetCount(1, 1057, g)).toBe(2)
    expect(sheetCount(2, 1056 + SHEET_GAP + 1056 + 40, g)).toBe(3)
  })
})

describe('headers and footers on the sheets', () => {
  it('picks the first page story, the even pages story and the default as Word does', () => {
    expect([1, 2, 3].map((p) => storyKind(p, { titlePg: false, evenOdd: false }))).toEqual(['default', 'default', 'default'])
    expect([1, 2, 3].map((p) => storyKind(p, { titlePg: true, evenOdd: false }))).toEqual(['first', 'default', 'default'])
    expect([1, 2, 3, 4].map((p) => storyKind(p, { titlePg: true, evenOdd: true }))).toEqual(['first', 'even', 'default', 'even'])
  })

  it('fills the page number and the page count, in the section number format and from its first number', () => {
    const html = '<p>Page <span data-wfield="PAGE"></span> of <span data-wfield="NUMPAGES"></span></p>'
    expect(fillPageFields(html, 2, 2, { pageStart: null, pageFmt: 'decimal' })).toBe('<p>Page <span data-wfield="PAGE">2</span> of <span data-wfield="NUMPAGES">2</span></p>')
    expect(fillPageFields(html, 3, 5, { pageStart: 1, pageFmt: 'lowerRoman' })).toContain('>iii</span> of <span data-wfield="NUMPAGES">5<')
    expect(fillPageFields(html, 1, 4, { pageStart: 7, pageFmt: 'decimal' })).toContain('>7</span>')
  })
})

describe('page starts in the editor', () => {
  let editor: Editor | null = null
  afterEach(() => {
    editor?.destroy()
    editor = null
  })

  const open = (): Editor => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    editor = new Editor({
      element: host,
      extensions: wordExtensions([WordPageMarks]),
      content: {
        type: 'doc',
        content: [
          { type: 'wParagraph', content: [{ type: 'text', text: 'First page.' }] },
          { type: 'wParagraph', content: [{ type: 'text', text: 'Second page starts here.' }] },
          { type: 'wParagraph', content: [{ type: 'text', text: 'Split: one half and the other half.' }] },
          {
            type: 'wTable',
            attrs: { lead: [], borders: true },
            content: [{ type: 'wRow', attrs: { lead: [] }, content: [{ type: 'wCell', content: [{ type: 'wParagraph', content: [{ type: 'text', text: 'Cell' }] }] }] }]
          }
        ]
      }
    })
    return editor
  }

  it('marks a paragraph or table row that starts a sheet, and puts an empty block inside a split paragraph', () => {
    const e = open()
    setPageMarks(e.view, [{ page: 2, wpi: 1, offset: 0 }, { page: 3, wpi: 2, offset: 16 }, { page: 4, wpi: 3, offset: 0 }], 'print')
    const dom = e.view.dom
    const start = dom.querySelector<HTMLElement>('.lw-wsheet-start[data-sheet="2"]')!
    expect(start.tagName).toBe('P')
    expect(start.textContent).toBe('Second page starts here.')
    const gap = dom.querySelector<HTMLElement>('.lw-wsheet-gap[data-sheet="3"]')!
    expect(gap.closest('.lw-wp')!.textContent).toBe('Split: one half and the other half.')
    // The block holds no text, so it sits exactly where page 3's characters start.
    expect(gap.textContent).toBe('')
    expect(gap.previousSibling?.textContent).toBe('Split: one half ')
    const row = dom.querySelector<HTMLElement>('[data-sheet="4"]')!
    expect(row.tagName).toBe('TR')
    // No page lines in Print Layout, and the text is untouched.
    expect(dom.querySelectorAll('.lw-wpage-mark')).toHaveLength(0)
    expect(e.state.doc.textBetween(0, e.state.doc.content.size, '\n')).toBe('First page.\nSecond page starts here.\nSplit: one half and the other half.\nCell')
  })

  it('moves the whole row the layout names when a page starts with a table row', () => {
    const e = open()
    // The map names the row (index 0) and the paragraph in its cell: the row gets the start.
    setPageMarks(e.view, [{ page: 2, wpi: 3, offset: 0, row: 0 }], 'print')
    const starts = Array.from(e.view.dom.querySelectorAll<HTMLElement>('[data-sheet]'))
    expect(starts.map((el) => [el.tagName, el.dataset.sheet])).toEqual([['TR', '2']])
  })

  it('draws page lines instead in the continuous view', () => {
    const e = open()
    setPageMarks(e.view, [{ page: 2, wpi: 1, offset: 0 }], 'print')
    setPageMarks(e.view, [{ page: 2, wpi: 1, offset: 0 }], 'continuous')
    expect(e.view.dom.querySelectorAll('[data-sheet]')).toHaveLength(0)
    expect(Array.from(e.view.dom.querySelectorAll<HTMLElement>('.lw-wpage-mark'), (m) => m.dataset.page)).toEqual(['2'])
  })
})
