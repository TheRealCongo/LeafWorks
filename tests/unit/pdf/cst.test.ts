import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { addAnnotations } from '@shared/pdf/annotate'
import {
  CST_LEGEND,
  addCovers,
  coverOf,
  cstColorOf,
  cstOf,
  quadBoxes,
  readCstMarks,
  splitByColour,
  type CstBlock,
  type CstMark
} from '@shared/pdf/cst'
import { pdfToDraft, pdfToDrafts, textToDraft, textToDrafts } from '@shared/pdf/toDoc'
import type { TextItem } from '@shared/pdf/text'
import { pdfFixture } from './helpers'

/** A run of text on a 612 x 792 page. `y` is from the bottom. */
const t = (str: string, x: number, y: number, size = 12, page = 1, bold = false): TextItem => ({ str, x, y, w: str.length * size * 0.5, size, bold, page })
/** A mark over a run of text made with `t`. */
const over = (it: TextItem, color: CstMark['color']): CstMark => ({ page: it.page, color, rects: [{ x: it.x - 1, y: it.y - 3, w: (it.w ?? 0) + 2, h: it.size + 4 }] })

describe('the colours', () => {
  it('names the four CST colours the highlighter offers', () => {
    expect(CST_LEGEND.map((e) => [e.color, e.name])).toEqual([['yellow', 'Cut'], ['blue', 'Full'], ['red', 'Tighter'], ['green', 'Own guide']])
  })

  it('tells the highlighter colours and other readers\' colours apart by hue', () => {
    const rgb = (r: number, g: number, b: number): number[] => [r / 255, g / 255, b / 255]
    // The colours Press writes (annotate.ts).
    expect(cstColorOf([1, 0.92, 0.23])).toBe('yellow')
    expect(cstColorOf([0.55, 0.9, 0.45])).toBe('green')
    expect(cstColorOf([0.5, 0.75, 1])).toBe('blue')
    expect(cstColorOf([0.9, 0.2, 0.2])).toBe('red')
    // Pure and pale colours from other programs.
    expect(cstColorOf(rgb(255, 255, 0))).toBe('yellow')
    expect(cstColorOf(rgb(255, 212, 0))).toBe('yellow')
    expect(cstColorOf(rgb(0, 255, 0))).toBe('green')
    expect(cstColorOf(rgb(0, 0, 255))).toBe('blue')
    expect(cstColorOf(rgb(255, 0, 0))).toBe('red')
    expect(cstColorOf(rgb(255, 150, 150))).toBe('red')
    // Colours that are not CST: Press's pink and orange, purple, grey, black, white, and no colour at all.
    expect(cstColorOf([1, 0.6, 0.8])).toBeNull()
    expect(cstColorOf([1, 0.7, 0.3])).toBeNull()
    expect(cstColorOf(rgb(160, 80, 220))).toBeNull()
    expect(cstColorOf([0.5, 0.5, 0.5])).toBeNull()
    expect(cstColorOf([0, 0, 0])).toBeNull()
    expect(cstColorOf([1, 1, 1])).toBeNull()
    expect(cstColorOf(null)).toBeNull()
    expect(cstColorOf([])).toBeNull()
  })

  it('reads the boxes of a flat list of quads', () => {
    expect(quadBoxes([10, 20, 50, 20, 10, 8, 50, 8, 10, 40, 50, 40, 10, 28, 50, 28])).toEqual([
      { x: 10, y: 8, w: 40, h: 12 },
      { x: 10, y: 28, w: 40, h: 12 }
    ])
    expect(quadBoxes([1, 2, 3])).toEqual([])
  })
})

describe('the colour that covers most of a block', () => {
  const cover = (chars: number, by: Partial<Record<CstMark['color'], number>>) => ({ chars, by: { yellow: 0, blue: 0, red: 0, green: 0, ...by } })

  it('is the colour with the most letters under it, when it covers at least half of the block', () => {
    expect(cstOf(cover(10, { yellow: 10 }))).toBe('yellow')
    expect(cstOf(cover(10, { yellow: 6, blue: 4 }))).toBe('yellow')
    expect(cstOf(cover(10, { yellow: 4, blue: 3 }))).toBeNull()
    expect(cstOf(cover(10, { green: 5 }))).toBe('green')
    expect(cstOf(cover(10, {}))).toBeNull()
    expect(cstOf(cover(0, {}))).toBeNull()
    expect(cstOf(undefined)).toBeNull()
  })

  it('lets cutting lose a tie, because it is the colour that throws text away', () => {
    expect(cstOf(cover(10, { yellow: 5, red: 5 }))).toBe('red')
    expect(cstOf(cover(10, { yellow: 5, blue: 5 }))).toBe('blue')
    expect(cstOf(cover(10, { blue: 5, green: 5 }))).toBe('green')
  })

  it('counts the letters of runs that lie under a mark, not the spaces', () => {
    const a = t('Alpha beta', 72, 700)
    const b = t('Gamma', 72, 680)
    const c = coverOf([a, b], [over(a, 'red')])
    expect(c.chars).toBe(14)
    expect(c.by.red).toBe(9)
    expect(cstOf(c)).toBe('red') // 9 of 14 letters
    const longer = coverOf([a, t('Gamma delta epsilon', 72, 680)], [over(a, 'red')])
    expect(longer.chars).toBe(9 + 17)
    expect(cstOf(longer)).toBeNull() // 9 of 26 letters is not most of the block
  })

  it('lets a later mark over the same letters count instead of an earlier one', () => {
    const a = t('Alpha beta', 72, 700)
    const c = coverOf([a], [over(a, 'yellow'), over(a, 'green')])
    expect(c.by).toEqual({ yellow: 0, blue: 0, red: 0, green: 9 })
  })

  it('adds covers without changing either', () => {
    const x = cover(4, { red: 4 })
    const y = cover(6, { red: 1, blue: 5 })
    expect(addCovers(x, y)).toEqual(cover(10, { red: 5, blue: 5 }))
    expect(x.chars).toBe(4)
    expect(addCovers(undefined, undefined)).toBeUndefined()
    expect(addCovers(x, undefined)).toEqual(x)
  })
})

/** The fixture: one part for the scope, one for breaching, with a paragraph of each colour. */
function document(): { items: TextItem[]; rows: Record<string, TextItem> } {
  const rows: Record<string, TextItem> = {
    scope: t('Scope', 72, 700, 18, 1, true),
    alpha: t('Alpha paragraph keeps the full treatment.', 72, 660),
    bravo: t('Bravo paragraph is something the unit can skip.', 72, 630),
    charlie: t('Charlie paragraph needs to be much shorter.', 72, 600),
    breaching: t('Breaching', 72, 560, 18, 1, true),
    delta: t('Delta paragraph tells how a squad breaches.', 72, 520),
    echo: t('Echo paragraph names the breach team.', 72, 490),
    foxtrot: t('Foxtrot paragraph has no highlight at all.', 72, 450)
  }
  return { items: Object.values(rows), rows }
}

const lines = (text: string): string[] => text.split('\n').filter((l) => l !== '')

describe('Convert to document with CST highlights', () => {
  it('a PDF with no highlights converts exactly as before', () => {
    const { items } = document()
    const before = textToDraft(items)
    const out = textToDrafts(items)
    expect(out.main).toBe(before)
    expect(out.drafts).toEqual([])
    expect(out.reds).toEqual([])
    expect(out.cut).toBe(0)
    expect(textToDrafts(items, { marks: [] }).main).toBe(before)
    expect(lines(before)).toEqual([
      '# Chapter 1 - Scope',
      'Alpha paragraph keeps the full treatment.',
      'Bravo paragraph is something the unit can skip.',
      'Charlie paragraph needs to be much shorter.',
      '# Chapter 2 - Breaching',
      'Delta paragraph tells how a squad breaches.',
      'Echo paragraph names the breach team.',
      'Foxtrot paragraph has no highlight at all.'
    ])
  })

  it('leaves yellow blocks out, lists red ones, makes each run of green blocks its own draft, and keeps blue and plain ones', () => {
    const { items, rows } = document()
    const marks = [over(rows.alpha, 'blue'), over(rows.bravo, 'yellow'), over(rows.charlie, 'red'), over(rows.breaching, 'green'), over(rows.delta, 'green'), over(rows.echo, 'green')]
    const out = textToDrafts(items, { marks })
    expect(lines(out.main)).toEqual([
      '# Chapter 1 - Scope',
      'Alpha paragraph keeps the full treatment.',
      'Charlie paragraph needs to be much shorter.',
      'See Breaching.',
      'Foxtrot paragraph has no highlight at all.'
    ])
    expect(out.cut).toBe(1)
    expect(out.reds).toEqual(['Charlie paragraph needs to be much shorter.'])
    expect(out.blocks).toBe(5)
    expect(out.drafts).toHaveLength(1)
    expect(out.drafts[0].title).toBe('Breaching')
    expect(lines(out.drafts[0].text)).toEqual([
      '---',
      'title: Breaching',
      '---',
      '# Chapter 2 - Breaching',
      'Delta paragraph tells how a squad breaches.',
      'Echo paragraph names the breach team.'
    ])
  })

  it('a block takes the colour that covers most of its text', () => {
    const { items, rows } = document()
    // Only the first words of Bravo are yellow: that is not most of it, so it stays.
    const part = { page: 1, color: 'yellow' as const, rects: [{ x: 70, y: rows.bravo.y - 3, w: 60, h: 16 }] }
    expect(lines(textToDrafts(items, { marks: [part] }).main)).toContain('Bravo paragraph is something the unit can skip.')
    // A highlight over most of it cuts it.
    const most = { page: 1, color: 'yellow' as const, rects: [{ x: 70, y: rows.bravo.y - 3, w: 260, h: 16 }] }
    expect(lines(textToDrafts(items, { marks: [most] }).main)).not.toContain('Bravo paragraph is something the unit can skip.')
  })

  it('a heading is cut with its blocks, and a heading that is green opens the draft with its title', () => {
    const { items, rows } = document()
    const out = textToDrafts(items, { marks: [over(rows.scope, 'yellow'), over(rows.delta, 'green')] })
    expect(lines(out.main)).not.toContain('# Chapter 1 - Scope')
    expect(out.drafts).toHaveLength(1)
    // No heading in the run: the draft is titled from its first words.
    expect(out.drafts[0].title).toBe('Delta paragraph tells how a squad breaches')
    expect(lines(out.main)).toContain('See Delta paragraph tells how a squad breaches.')
  })

  it('two separate runs of green blocks make two drafts', () => {
    const { items, rows } = document()
    const out = textToDrafts(items, { marks: [over(rows.alpha, 'green'), over(rows.charlie, 'green')] })
    expect(out.drafts).toHaveLength(2)
    expect(lines(out.main).filter((l) => l.startsWith('See '))).toHaveLength(2)
  })

  it('names a draft with no heading and no text after the document', () => {
    const blocks: CstBlock[] = [{ text: '<!-- check: figure on page 1 -->', bullet: false, at: 0, neutral: true }]
    expect(splitByColour(blocks, 'Guide').drafts).toEqual([])
    const green = { chars: 4, by: { yellow: 0, blue: 0, red: 0, green: 4 } }
    const split = splitByColour([{ text: '- ', bullet: true, at: 0, cover: green }], 'Guide')
    expect(split.drafts[0].title).toBe('Guide, part 1')
  })

  it('keeps a figure comment with the blocks around it, and a list as one list', () => {
    const blocks: CstBlock[] = [
      { text: 'One.', bullet: false, at: 0, cover: { chars: 3, by: { yellow: 0, blue: 0, red: 0, green: 3 } } },
      { text: '<!-- check: figure on page 1 -->', bullet: false, at: 1, neutral: true },
      { text: 'Two.', bullet: false, at: 2, cover: { chars: 3, by: { yellow: 0, blue: 0, red: 0, green: 3 } } },
      { text: 'Three.', bullet: false, at: 3 }
    ]
    const split = splitByColour(blocks)
    expect(split.drafts).toHaveLength(1)
    expect(split.drafts[0].blocks.map((b) => b.text)).toEqual(['One.', '<!-- check: figure on page 1 -->', 'Two.'])
    expect(split.main.map((b) => b.text)).toEqual(['See One.', 'Three.'])
  })

  it('joins list items that were together, and not ones that a cut block parted', () => {
    const bullets = [t('\u2022 First point', 72, 700), t('\u2022 Second point', 72, 686), t('\u2022 Third point', 72, 672)]
    const plain = textToDrafts(bullets)
    expect(plain.main).toBe('- First point\n- Second point\n- Third point\n')
    const cutMiddle = textToDrafts(bullets, { marks: [over(bullets[1], 'yellow')] })
    expect(cutMiddle.main).toBe('- First point\n\n- Third point\n')
  })

  it('a table row can be cut on its own', () => {
    const rows = [
      [t('Name', 72, 700), t('Use', 300, 700)],
      [t('Alpha', 72, 686), t('First', 300, 686)],
      [t('Bravo', 72, 672), t('Second', 300, 672)]
    ]
    const items = rows.flat()
    const out = textToDrafts(items, { marks: [over(rows[2][0], 'yellow'), over(rows[2][1], 'yellow')] })
    expect(out.main).toContain('Alpha | First')
    expect(out.main).not.toContain('Bravo')
    expect(out.cut).toBe(1)
  })
})

/** The same document as a real PDF, highlighted the way the highlighter does it. */
async function pdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const page = doc.addPage([612, 792])
  for (const it of Object.values(document().rows)) page.drawText(it.str, { x: it.x, y: it.y, size: it.size, font: it.bold ? bold : font })
  return doc.save()
}

describe('a PDF read with pdf.js', () => {
  it('reads CST highlights, and skips the colours that are not CST', async () => {
    const out = await addAnnotations(
      await pdf(),
      [
        { kind: 'highlight', quote: 'Alpha paragraph keeps', color: 'blue' },
        { kind: 'highlight', quote: 'Bravo paragraph', color: 'yellow' },
        { kind: 'highlight', quote: 'Charlie paragraph', color: 'red' },
        { kind: 'highlight', quote: 'Delta paragraph', color: 'green' },
        { kind: 'highlight', quote: 'Foxtrot paragraph', color: 'pink' },
        { kind: 'underline', quote: 'Echo paragraph', color: 'green' }
      ],
      { author: 'Casey' }
    )
    const marks = await readCstMarks(out)
    expect(marks.map((m) => m.color)).toEqual(['blue', 'yellow', 'red', 'green'])
    expect(marks.every((m) => m.page === 1 && m.rects.length >= 1)).toBe(true)
  })

  it('converts the four colours, and gives the same draft as before when there are none', async () => {
    const bytes = await pdf()
    const plain = await pdfToDrafts(bytes)
    expect(plain.main).toBe(await pdfToDraft(bytes))
    expect(plain.drafts).toEqual([])
    const lit = await addAnnotations(
      bytes,
      [
        { kind: 'highlight', quote: 'Alpha paragraph keeps the full treatment.', color: 'blue' },
        { kind: 'highlight', quote: 'Bravo paragraph is something the unit can skip.', color: 'yellow' },
        { kind: 'highlight', quote: 'Charlie paragraph needs to be much shorter.', color: 'red' },
        { kind: 'highlight', quote: 'Breaching', color: 'green' },
        { kind: 'highlight', quote: 'Delta paragraph tells how a squad breaches.', color: 'green' },
        { kind: 'highlight', quote: 'Echo paragraph names the breach team.', color: 'green' }
      ],
      { author: 'Casey' }
    )
    const out = await pdfToDrafts(lit)
    expect(lines(out.main)).toEqual([
      '# Chapter 1 - Scope',
      'Alpha paragraph keeps the full treatment.',
      'Charlie paragraph needs to be much shorter.',
      'See Breaching.',
      'Foxtrot paragraph has no highlight at all.'
    ])
    expect(out.reds).toEqual(['Charlie paragraph needs to be much shorter.'])
    expect(out.cut).toBe(1)
    expect(out.drafts.map((d) => d.title)).toEqual(['Breaching'])
    expect(lines(out.drafts[0].text)).toContain('Delta paragraph tells how a squad breaches.')
  })

  it('converts a PDF that has highlights in no CST colour exactly as before', async () => {
    const bytes = await pdf()
    const lit = await addAnnotations(bytes, [{ kind: 'highlight', quote: 'Bravo paragraph', color: 'orange' }, { kind: 'highlight', quote: 'Delta paragraph', color: 'pink' }], { author: 'Casey' })
    const out = await pdfToDrafts(lit)
    expect(out.main).toBe(await pdfToDraft(bytes))
    expect(out.cut).toBe(0)
  })

  it('has no highlights to read in a PDF that never had any', async () => {
    expect(await readCstMarks(pdfFixture('text.pdf'))).toEqual([])
  })
})
