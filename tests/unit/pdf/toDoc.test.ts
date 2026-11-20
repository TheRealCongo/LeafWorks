import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { plainText } from '@shared/tg/inline'
import { parseTg } from '@shared/tg/parse'
import { pdfToDraft, textToDraft, titleCase } from '@shared/pdf/toDoc'
import type { TextItem } from '@shared/pdf/text'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { pdfFixture, GUIDE_PDF } from './helpers'
import { GUIDE_PATH } from '../helpers'

/** A run of text on a 612 x 792 page. `y` is from the bottom. */
const t = (str: string, x: number, y: number, size = 10, page = 1, bold = false): TextItem => ({ str, x, y, w: str.length * size * 0.5, size, bold, page })
const lines = (draft: string): string[] => draft.split('\n').filter((l) => l !== '')

describe('titleCase', () => {
  it('turns capitals into a title and leaves other text alone', () => {
    expect(titleCase('INSTALL AND SETUP')).toBe('Install and Setup')
    expect(titleCase('AI TOOLS AND AI AGENTS')).toBe('AI Tools and AI Agents')
    expect(titleCase('SETTINGS, SHORTCUTS, AND UPDATES')).toBe('Settings, Shortcuts, and Updates')
    expect(titleCase('NON-LINEAR EDITING')).toBe('Non-Linear Editing')
    expect(titleCase('Already Fine')).toBe('Already Fine')
    expect(titleCase('1234')).toBe('1234')
  })
})

describe('the Studio guide', () => {
  const bytes = new Uint8Array(readFileSync(GUIDE_PDF))
  const md = readFileSync(GUIDE_PATH, 'utf8')
  const labelsOf = (text: string): string[] => [...text.matchAll(/^((?:[PI]|\d+|[A-Z])-\d+)\. /gm)].map((m) => m[1])
  let draft = ''

  it('converts', async () => {
    draft = await pdfToDraft(bytes)
    expect(draft.length).toBeGreaterThan(50000)
  }, 60000)

  it('makes parts, bands and numbered paragraphs', () => {
    const parts = draft.match(/^# .+$/gm) ?? []
    expect(parts.filter((p) => /^# Chapter \d+ - \S/.test(p))).toHaveLength(10)
    expect(parts.filter((p) => /^# Appendix [AB] - \S/.test(p))).toHaveLength(2)
    expect(parts).toContain('# Preface')
    expect(parts).toContain('# Introduction')
    expect(parts).toContain('# Chapter 1 - Getting Started')
    expect(parts).toContain('# Appendix B - Troubleshooting and Limits')
    const bands = draft.match(/^## .+$/gm) ?? []
    expect(bands).toHaveLength(40)
    expect(bands[0]).toBe('## Section I - Install Bifrost Studio')
    expect(bands).toContain('## Section IX - Titles, Subtitles, and Text-Based Editing')
  })

  it('finds at least 90 percent of Chapter 1\'s labels (1-1 to 1-24), in order', () => {
    const wanted = Array.from({ length: 24 }, (_, i) => `1-${i + 1}`)
    expect(wanted.length).toBe(labelsOf(md).filter((l) => l.startsWith('1-')).length)
    const found = labelsOf(draft).filter((l) => l.startsWith('1-'))
    const hit = wanted.filter((l) => found.includes(l))
    expect(hit.length / wanted.length).toBeGreaterThanOrEqual(0.9)
    expect(found).toEqual(wanted)
  })

  it('finds every label in the guide, in the guide\'s order', () => {
    expect(labelsOf(draft)).toEqual(labelsOf(md))
  })

  it('keeps the bold lead-in of a numbered paragraph and joins its lines', () => {
    expect(draft).toContain('1-1. **Before you start.** Bifrost Studio comes as Bifrost-Studio-Setup.exe, a small setup program that downloads')
    expect(draft).not.toMatch(/1-5\. .*\n.*program anyway; that tool offers the download later\./) // the paragraph that runs over a page
    expect(draft).toMatch(/If a model fails to download, the installer names it, waits about four seconds, and opens the program anyway; that tool offers the download later\./)
  })

  it('reads a reference as part of its paragraph, not as the start of a new one', () => {
    expect(draft).toContain('shown in Figure 3-1. It reads JPG, PNG, TIFF, and WebP photos.')
  })

  it('writes bullets as one list, tables as checked paragraphs, figures as comments', () => {
    expect(draft).toMatch(/^- Run Bifrost-Studio-Setup\.exe\. .*\n- Setup downloads the newest version/m)
    expect((draft.match(/^- /gm) ?? []).length).toBe((md.match(/^- /gm) ?? []).length)
    expect((draft.match(/^<!-- check: table -->$/gm) ?? []).length).toBeGreaterThan(30)
    expect(draft).toContain('<!-- check: table -->\n\nPART | WHAT TO SET\n\nINSTALL LOCATION | The folder to install in.')
    expect(draft).toContain('Table: Table 1-1. Installer settings.')
    expect(draft.match(/^<!-- check: figure on page \d+ -->$/gm)).toHaveLength(8)
    expect(draft).toContain('<!-- check: figure on page 9 -->\n\nFigure 2-1. The Media page')
  })

  it('leaves out the running header, page numbers and the contents list', () => {
    expect(draft).not.toMatch(/^BIFROST STUDIO USER GUIDE/m)
    expect(draft).not.toMatch(/^\*\*BIFROST STUDIO/m)
    expect(draft).not.toMatch(/^\d{1,2}$/m)
    expect(draft).toContain('<!-- check: contents list skipped on page 1 -->')
    expect(draft).not.toContain('01 | Getting Started')
  })

  it('starts with the title and the cover title', () => {
    expect(draft.startsWith('---\ntitle: Bifrost Studio User Guide\ncover_title: BIFROST STUDIO | USER GUIDE\n---\n')).toBe(true)
  })

  it('is a draft LeafWorks can open: no unsupported markup, parts for chapters and appendixes', () => {
    const doc = parseTg(draft)
    expect(doc.blocks.filter((b) => b.type === 'raw')).toEqual([])
    const parts = doc.blocks.flatMap((b) => (b.type === 'part' ? [`${b.kind}:${b.num}`] : []))
    expect(parts).toEqual([...Array.from({ length: 10 }, (_, i) => `chapter:${i + 1}`), 'appendix:A', 'appendix:B'])
    expect(doc.blocks.filter((b) => b.type === 'front').map((b) => (b as { which: string }).which)).toEqual(['Preface', 'Introduction'])
    expect(doc.blocks.filter((b) => b.type === 'band')).toHaveLength(40)
  })

  it('reads the parts and bands as the guide itself writes them, headers included', () => {
    const shape = (text: string): string[] =>
      parseTg(text).blocks.flatMap((b) => {
        if (b.type === 'part') return [`${b.kind} ${b.num}: ${b.title} (${b.header})`]
        if (b.type === 'band') return [`band ${b.numeral}: ${plainText(b.title)}`]
        return []
      })
    expect(shape(draft)).toEqual(shape(md))
  })
})

describe('textToDraft', () => {
  it('turns the largest heading size into parts and the next into bands', () => {
    const draft = textToDraft([
      t('GETTING READY', 72, 700, 28),
      t('FIRST STEPS', 72, 660, 18),
      t('Some body text that is long enough to count.', 72, 630),
      t('Another line of body text goes right here.', 72, 616),
      t('MORE READING', 72, 560, 28, 2),
      t('Second chapter body text sits under it.', 72, 530, 10, 2)
    ])
    expect(lines(draft)).toEqual([
      '# Chapter 1 - Getting Ready',
      '## First Steps',
      'Some body text that is long enough to count. Another line of body text goes right here.',
      '# Chapter 2 - More Reading',
      'Second chapter body text sits under it.'
    ])
  })

  it('reads chapter, appendix, section and front headings by name', () => {
    const draft = textToDraft([
      t('PREFACE', 72, 700, 24),
      t('Body of the preface text here.', 72, 670),
      t('CHAPTER 7 - THE LONG ROAD', 72, 600, 24),
      t('SECTION III - ON FOOT', 72, 560, 16),
      t('Walking text goes here for a while.', 72, 530),
      t('APPENDIX C', 72, 480, 24),
      t('Maps', 72, 440, 16),
      t('Appendix body goes here as well.', 72, 410)
    ])
    expect(lines(draft)).toEqual([
      '# Preface',
      'Body of the preface text here.',
      '# Chapter 7 - The Long Road',
      '## Section III - On Foot',
      'Walking text goes here for a while.',
      '# Appendix C - Maps',
      'Appendix body goes here as well.'
    ])
  })

  it('makes a bold line at body size a subhead, and a bold lead-in stays bold', () => {
    const draft = textToDraft([
      t('A short bold line', 72, 700, 10, 1, true),
      t('1-4.', 72, 670),
      t('Lead-in.', 100, 670, 10, 1, true),
      t('and then the plain text of it.', 150, 670),
      t('2-1. A second paragraph.', 72, 640)
    ])
    expect(lines(draft)).toEqual(['### A short bold line', '1-4. **Lead-in.** and then the plain text of it.', '2-1. A second paragraph.'])
  })

  it('splits paragraphs at gaps, and joins lines and hyphenated words inside one', () => {
    const draft = textToDraft([
      t('First paragraph runs over a', 72, 700),
      t('couple of lines and a non-', 72, 686),
      t('linear word.', 72, 672),
      t('Second paragraph after a gap.', 72, 640)
    ])
    expect(lines(draft)).toEqual(['First paragraph runs over a couple of lines and a non-linear word.', 'Second paragraph after a gap.'])
  })

  it('carries a paragraph over a page break', () => {
    const draft = textToDraft(
      [
        t('1-1. A paragraph that reaches the bottom of the page and', 72, 80),
        t('goes on at the top of the next one.', 72, 700, 10, 2),
        t('1-2. The next paragraph.', 72, 670, 10, 2)
      ],
      { boxes: [1, 2].map((page) => ({ page, x0: 0, y0: 0, x1: 612, y1: 792 })) }
    )
    expect(lines(draft)).toEqual(['1-1. A paragraph that reaches the bottom of the page and goes on at the top of the next one.', '1-2. The next paragraph.'])
  })

  it('writes bullets, two levels', () => {
    const draft = textToDraft([
      t('•', 72, 700),
      t('First bullet with words', 90, 700),
      t('•', 90, 680),
      t('Nested bullet with words', 108, 680),
      t('•', 72, 660),
      t('Second bullet that wraps onto', 90, 660),
      t('another line', 90, 646)
    ])
    expect(lines(draft)).toEqual(['- First bullet with words', '  - Nested bullet with words', '- Second bullet that wraps onto another line'])
  })

  it('leaves aligned columns as paragraphs after a check comment', () => {
    const row = (a: string, b: string, c: string, y: number): TextItem[] => [t(a, 72, y, 8), t(b, 200, y, 8), t(c, 330, y, 8)]
    const draft = textToDraft([
      t('Intro line before the table, which has to be long enough to be body text:', 72, 740),
      t('another long line of body text keeps the table text from being the usual size.', 72, 726),
      ...row('NAME', 'KEYS', 'ACTION', 690),
      ...row('Play', 'Space', 'Play or pause', 674),
      ...row('Stop', 'K', 'Stop', 658),
      t('Text after the table, in body size, so that it counts as the usual size here.', 72, 610)
    ])
    expect(lines(draft)).toEqual([
      'Intro line before the table, which has to be long enough to be body text: another long line of body text keeps the table text from being the usual size.',
      '<!-- check: table -->',
      'NAME | KEYS | ACTION',
      'Play | Space | Play or pause',
      'Stop | K | Stop',
      'Text after the table, in body size, so that it counts as the usual size here.'
    ])
  })

  it('does not take a justified paragraph for a table', () => {
    const draft = textToDraft([t('word', 72, 700), t('word', 300, 700), t('another', 72, 686), t('another', 250, 686)])
    expect(draft).not.toContain('check: table')
  })

  it('writes a figure comment where the picture is', () => {
    const draft = textToDraft([t('Text above the picture here.', 72, 740), t('Figure 1-1. Caption under it.', 72, 400)], {
      images: [{ page: 1, x: 72, y: 450, w: 300, h: 250 }]
    })
    expect(lines(draft)).toEqual(['Text above the picture here.', '<!-- check: figure on page 1 -->', 'Figure 1-1. Caption under it.'])
  })

  it('leaves out lines that repeat at the top or bottom of every page, and page numbers', () => {
    const page = (n: number): TextItem[] => [t('ACME REPORT', 72, 770, 8, n), t(String(n), 300, 30, 8, n), t(`Body text for page ${n} goes here.`, 72, 600, 10, n)]
    const draft = textToDraft([1, 2, 3, 4].flatMap(page), { boxes: [1, 2, 3, 4].map((p) => ({ page: p, x0: 0, y0: 0, x1: 612, y1: 792 })) })
    expect(draft).not.toContain('ACME')
    expect(lines(draft)).toEqual([1, 2, 3, 4].map((n) => `Body text for page ${n} goes here.`))
  })

  it('uses a contents list to name chapters, and leaves it out', () => {
    const toc = (n: number, title: string, y: number, page: number): TextItem[] => [t(n < 10 ? `0${n}` : String(n), 72, y), t(title, 100, y), t(String(page), 500, y)]
    const draft = textToDraft(
      [
        t('CONTENT', 72, 700, 10, 1, true),
        ...toc(1, 'Warm Up', 680, 2),
        ...toc(2, 'Run', 664, 5),
        ...toc(3, 'Cool Down', 648, 9),
        t('QUICK START', 72, 700, 30, 2),
        t('WARM UP', 72, 660, 18, 2),
        t('Stretch before you begin the day.', 72, 630, 10, 2),
        t('QUICK RUN', 72, 700, 30, 3),
        t('RUN', 72, 660, 18, 3),
        t('Run for a while after that.', 72, 630, 10, 3)
      ],
      { boxes: [1, 2, 3].map((p) => ({ page: p, x0: 0, y0: 0, x1: 612, y1: 792 })) }
    )
    expect(lines(draft)).toEqual([
      '<!-- check: contents list skipped on page 1 -->',
      '# Chapter 1 - Warm Up',
      '<!-- header: Quick Start -->',
      'Stretch before you begin the day.',
      '# Chapter 2 - Run',
      '<!-- header: Quick Run -->',
      'Run for a while after that.'
    ])
  })

  it('works from the bare item shape: str, x, y, size, bold and page', () => {
    const draft = textToDraft([
      { str: 'GETTING READY', x: 72, y: 700, size: 28, page: 1 },
      { str: 'FIRST STEPS', x: 72, y: 660, size: 18, page: 1 },
      { str: '1-1.', x: 72, y: 620, size: 10, page: 1 },
      { str: ' ', x: 90, y: 620, size: 10, page: 1 },
      { str: 'Start.', x: 98, y: 620, size: 10, bold: true, page: 1 },
      { str: 'Then go on.', x: 130, y: 620, size: 10, page: 1 }
    ])
    expect(lines(draft)).toEqual(['# Chapter 1 - Getting Ready', '## First Steps', '1-1. **Start.** Then go on.'])
  })

  it('uses a title that is given, and returns nothing for an empty PDF', () => {
    expect(textToDraft([t('Just a line of body text here.', 72, 700)], { title: 'My Title' })).toBe('---\ntitle: My Title\n---\n\nJust a line of body text here.\n')
    expect(textToDraft([])).toBe('')
  })
})

describe('pdfToDraft on other PDFs', () => {
  it('reads sizes and bold from a real file', async () => {
    const doc = await PDFDocument.create()
    const font = await doc.embedFont(StandardFonts.Helvetica)
    const bold = await doc.embedFont(StandardFonts.HelveticaBold)
    const page = doc.addPage([612, 792])
    page.drawText('FIELD GUIDE', { x: 72, y: 700, size: 30, font: bold })
    page.drawText('Getting around', { x: 72, y: 660, size: 18, font: bold })
    page.drawText('1-1.', { x: 72, y: 620, size: 10, font })
    page.drawText('Walk.', { x: 100, y: 620, size: 10, font: bold })
    page.drawText('Put one foot in front of the other.', { x: 130, y: 620, size: 10, font })
    page.drawText('1-2. Then do it again.', { x: 72, y: 590, size: 10, font })
    const draft = await pdfToDraft(await doc.save())
    expect(lines(draft)).toEqual(['# Chapter 1 - Field Guide', '## Getting around', '1-1. **Walk.** Put one foot in front of the other.', '1-2. Then do it again.'])
  })

  it('makes a figure comment for each scanned page and nothing else', async () => {
    expect(await pdfToDraft(pdfFixture('scanned.pdf'))).toBe('---\ntitle: Scanned fixture\n---\n\n<!-- check: figure on page 1 -->\n\n<!-- check: figure on page 2 -->\n')
  })

  it('reads the text fixture', async () => {
    const draft = await pdfToDraft(pdfFixture('text.pdf'))
    expect(draft).toContain('title: Text fixture')
    expect(draft).toContain('# Chapter 2 - Contact Sheet\n\nName: Jane Q. Public\n\nAddress: 12 Elm Street, Springfield')
  })

  it('needs the password for an encrypted PDF', async () => {
    await expect(pdfToDraft(pdfFixture('encrypted.pdf'))).rejects.toMatchObject({ code: 'encrypted' })
    expect(await pdfToDraft(pdfFixture('encrypted.pdf'), { password: 'press' })).toContain('The quick brown fox')
  })
})
