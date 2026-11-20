// The PDF page's "Copy command" lines (src/shared/pdf/cliLine.ts) must be commands the command line accepts.
import { describe, expect, it } from 'vitest'
import { parseCommandLine } from '@shared/cli/args'
import { exportImagesLine, mergeLine, sanitizeLine, splitLine, stampLine, textLine } from '@shared/pdf/cliLine'

/** Splits a line the way a shell does for these lines: spaces separate, double quotes group, \" is a quote. */
function words(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let quoted = false
  let any = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === '\\' && line[i + 1] === '"') {
      cur += '"'
      i++
    } else if (c === '"') {
      quoted = !quoted
      any = true
    } else if (c === ' ' && !quoted) {
      if (cur || any) out.push(cur)
      cur = ''
      any = false
    } else cur += c
  }
  if (cur || any) out.push(cur)
  return out
}

/** The command a copied line means. */
function parse(line: string): ReturnType<typeof parseCommandLine> {
  const [exe, ...args] = words(line)
  expect(exe).toBe('LeafWorks.exe')
  return parseCommandLine(args)
}

function ok(line: string): Record<string, any> {
  const r = parse(line)
  if (!r.ok) throw new Error(`${line} -> ${r.message}`)
  return r.command
}

describe('Copy command lines run on the command line', () => {
  it('merge, with pages for a file, one file with pages, and no outlines', () => {
    expect(ok(mergeLine([{ path: 'C:\\My docs\\a.pdf', pages: '1-3, 7' }, { path: 'b.pdf' }], 'out (merged).pdf'))).toEqual({
      command: 'pdf merge',
      inputs: [{ path: 'C:\\My docs\\a.pdf', pages: '1-3,7' }, { path: 'b.pdf' }],
      outlines: true,
      out: 'out (merged).pdf'
    })
    expect(ok(mergeLine([{ path: 'a.pdf', pages: '2,4' }], 'a (extracted).pdf'))).toMatchObject({ inputs: [{ path: 'a.pdf', pages: '2,4' }] })
    expect(ok(mergeLine([{ path: 'a.pdf' }, { path: 'b.pdf' }], 'o.pdf', { outlines: false }))).toMatchObject({ outlines: false })
  })

  it('split, text, export images and sanitize', () => {
    expect(ok(splitLine('C:\\My docs\\in.pdf', ['1-3', '4-9'], 'Parts'))).toEqual({ command: 'pdf split', input: 'C:\\My docs\\in.pdf', ranges: ['1-3', '4-9'], outDir: 'Parts' })
    expect(ok(textLine('in.pdf', 'in.txt').replace(/ > .*$/, ''))).toEqual({ command: 'pdf text', input: 'in.pdf' })
    expect(ok(exportImagesLine('in.pdf', '1-3,7', 200, 'Pictures'))).toEqual({ command: 'pdf export-images', input: 'in.pdf', pages: '1-3,7', dpi: 200, outDir: 'Pictures' })
    expect(ok(sanitizeLine('in.pdf', 'in (edited).pdf', { info: true, attachments: true, scripts: true, annotations: false, forms: false, outline: false }))).toMatchObject({
      command: 'pdf sanitize',
      options: { info: true, attachments: true, scripts: true, annotations: false, forms: false, outline: false }
    })
    expect(ok(sanitizeLine('in.pdf', 'o.pdf', { info: false, attachments: true, scripts: false, annotations: true, forms: true, outline: true }))).toMatchObject({
      options: { info: false, attachments: true, scripts: false, annotations: true, forms: true, outline: true }
    })
  })

  it('stamp, for one file and for several with a running number', () => {
    const marks = {
      header: { left: 'TG {file}', right: '{date}' },
      footer: { center: 'Page {page} of {pages}' },
      watermark: { text: 'DRAFT', opacity: 0.2 },
      numbering: { prefix: 'TG-', digits: 5, start: 7 },
      pages: '1-5'
    }
    expect(ok(stampLine(['a b.pdf'], 'a b (edited).pdf', marks))).toEqual({ command: 'pdf stamp', inputs: ['a b.pdf'], marks, out: 'a b (edited).pdf' })
    expect(ok(stampLine(['a.pdf', 'b.pdf'], 'Marked', { footer: { center: '{number}' }, numbering: { digits: 4, start: 1 } }))).toMatchObject({
      inputs: ['a.pdf', 'b.pdf'],
      out: 'Marked',
      marks: { footer: { center: '{number}' }, numbering: { digits: 4, start: 1 } }
    })
  })
})
