import { describe, expect, it } from 'vitest'
import { cliLine, exportImagesLine, mergeLine, quoteArg, sanitizeLine, splitLine, stampLine, textLine } from '@shared/pdf/cliLine'

describe('quoteArg', () => {
  it('leaves plain words and paths alone', () => {
    expect(quoteArg('report.pdf')).toBe('report.pdf')
    expect(quoteArg('C:\\Work\\a.pdf')).toBe('C:\\Work\\a.pdf')
    expect(quoteArg('1-3')).toBe('1-3')
  })
  it('quotes spaces and shell characters, and escapes quotes', () => {
    expect(quoteArg('Field Notes.pdf')).toBe('"Field Notes.pdf"')
    expect(quoteArg('{page} of {pages}')).toBe('"{page} of {pages}"')
    expect(quoteArg('1-3,7')).toBe('"1-3,7"')
    expect(quoteArg('say "hi"')).toBe('"say \\"hi\\""')
    expect(quoteArg('a&b')).toBe('"a&b"')
    expect(quoteArg('')).toBe('""')
  })
})

describe('cliLine', () => {
  it('starts with the program, pdf and the command', () => {
    expect(cliLine('info', ['a b.pdf'])).toBe('LeafWorks.exe pdf info "a b.pdf"')
  })
  it('writes flags with values, bare flags, and skips the empty ones', () => {
    expect(cliLine('x', ['a.pdf'], [['--json', true], ['--dpi', 150], ['--pages', null], ['--also', undefined], ['--keep', false]])).toBe('LeafWorks.exe pdf x a.pdf --json --dpi 150')
  })
})

describe('mergeLine', () => {
  it('lists the files in order, a page range after the file it belongs to', () => {
    expect(mergeLine([{ path: 'C:\\In\\a.pdf', pages: '1-3, 7' }, { path: 'b.pdf' }], 'Merged.pdf')).toBe('LeafWorks.exe pdf merge C:\\In\\a.pdf --pages "1-3,7" b.pdf -o Merged.pdf')
  })
  it('says when the outlines are dropped', () => {
    expect(mergeLine([{ path: 'a.pdf' }, { path: 'b.pdf' }], 'out.pdf', { outlines: false })).toBe('LeafWorks.exe pdf merge a.pdf b.pdf -o out.pdf --no-outlines')
  })
})

describe('splitLine, exportImagesLine, textLine', () => {
  it('joins the ranges and adds the folder when given', () => {
    expect(splitLine('Plan.pdf', ['1-3', ' 4-9 '], 'Parts')).toBe('LeafWorks.exe pdf split Plan.pdf --ranges "1-3,4-9" -o Parts')
    expect(splitLine('Plan.pdf', ['2'])).toBe('LeafWorks.exe pdf split Plan.pdf --ranges 2')
  })
  it('exports pictures at a resolution', () => {
    expect(exportImagesLine('Plan.pdf', '1 - 3', 150, 'Pictures')).toBe('LeafWorks.exe pdf export-images Plan.pdf --pages 1-3 --dpi 150 -o Pictures')
  })
  it('writes the text of the whole file to a text file', () => {
    expect(textLine('Plan.pdf', 'Plan notes.txt')).toBe('LeafWorks.exe pdf text Plan.pdf > "Plan notes.txt"')
  })
})

describe('stampLine', () => {
  it('names each slot that has text, the watermark with its strength, and the running number', () => {
    const line = stampLine(['a.pdf', 'b.pdf'], 'Marked', {
      header: { center: 'UNIT USE ONLY' },
      footer: { right: 'Page {page} of {pages}' },
      watermark: { text: 'DRAFT', opacity: 0.2 },
      numbering: { prefix: 'TG-', digits: 4, start: 7 }
    })
    expect(line).toBe(
      'LeafWorks.exe pdf stamp a.pdf b.pdf --header-center "UNIT USE ONLY" --footer-right "Page {page} of {pages}" --watermark DRAFT --opacity 0.2 --number-prefix TG- --digits 4 --start 7 -o Marked'
    )
  })
  it('writes the pages a mark is limited to, whichever way they were given', () => {
    const m = { footer: { center: 'x' } }
    expect(stampLine(['a.pdf'], 'o.pdf', { ...m, pages: '2 - 4' })).toContain('--pages 2-4')
    expect(stampLine(['a.pdf'], 'o.pdf', { ...m, pages: [1, 3, 7] })).toContain('--pages "1,3,7"')
    expect(stampLine(['a.pdf'], 'o.pdf', { ...m, pages: 5 })).toContain('--pages 5')
    expect(stampLine(['a.pdf'], 'o.pdf', { ...m, pages: 'all' })).not.toContain('--pages')
  })
  it('leaves out what is not set', () => {
    expect(stampLine(['a.pdf'], 'out.pdf', { footer: { center: '{page}' } })).toBe('LeafWorks.exe pdf stamp a.pdf --footer-center "{page}" -o out.pdf')
  })
})

describe('sanitizeLine', () => {
  const defaults = { info: true, attachments: true, scripts: true, annotations: false, forms: false, outline: false }
  it('needs no flag for the defaults', () => {
    expect(sanitizeLine('a.pdf', 'out.pdf', defaults)).toBe('LeafWorks.exe pdf sanitize a.pdf -o out.pdf')
  })
  it('names what is added and what is kept', () => {
    expect(sanitizeLine('a.pdf', 'out.pdf', { ...defaults, annotations: true, outline: true, info: false })).toBe('LeafWorks.exe pdf sanitize a.pdf --also "annotations,outline" --keep info -o out.pdf')
  })
})
