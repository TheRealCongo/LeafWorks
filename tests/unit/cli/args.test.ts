import { describe, expect, it } from 'vitest'
import {
  EXIT_FAILED,
  EXIT_ISSUES,
  EXIT_OK,
  PROGRAM,
  cliArgs,
  helpText,
  isCliInvocation,
  parseCommandLine,
  parsePageList,
  usageErrorText,
  type Command
} from '@shared/cli/args'

/** The command a command line means; fails the test if it is a usage error. */
function ok(...args: string[]): Command {
  const r = parseCommandLine(args)
  if (!r.ok) throw new Error(`${args.join(' ')} -> ${r.message}`)
  return r.command
}
/** The message for a command line that is wrong. */
function wrong(...args: string[]): string {
  const r = parseCommandLine(args)
  if (r.ok) throw new Error(`${args.join(' ')} should be a usage error but is ${JSON.stringify(r.command)}`)
  return r.message
}

describe('exit codes', () => {
  it('are 0 clean, 1 issues found, 2 could not run', () => {
    expect([EXIT_OK, EXIT_ISSUES, EXIT_FAILED]).toEqual([0, 1, 2])
  })
})

describe('export', () => {
  it('takes a document and nothing else', () => {
    expect(ok('export', 'guide.md')).toEqual({ command: 'export', doc: 'guide.md', force: false, json: false })
  })

  it('takes -o, --style, --page, --force and --json', () => {
    expect(ok('export', 'guide.md', '-o', 'out.pdf', '--style', 'paper', '--page', 'a4', '--force', '--json')).toEqual({
      command: 'export',
      doc: 'guide.md',
      out: 'out.pdf',
      style: 'paper',
      page: 'a4',
      force: true,
      json: true
    })
  })

  it('takes options before the document and in any order', () => {
    expect(ok('export', '--json', '-o', 'o.pdf', 'guide.md')).toEqual({
      command: 'export',
      doc: 'guide.md',
      out: 'o.pdf',
      force: false,
      json: true
    })
  })

  it('takes --name=value for the long options', () => {
    expect(ok('export', 'guide.md', '--style=opord', '--page=LETTER')).toMatchObject({ style: 'opord', page: 'letter' })
  })

  it('takes Windows paths with backslashes, drive letters and spaces as they are', () => {
    const doc = 'C:\\Users\\Sam Smith\\Documents\\Guide.md'
    const out = 'D:\\Build\\Guide.PDF'
    expect(ok('export', doc, '-o', out)).toMatchObject({ doc, out })
    expect(ok('export', '..\\docs\\guide.MD')).toMatchObject({ doc: '..\\docs\\guide.MD' })
    expect(ok('export', '\\\\server\\share\\guide.md')).toMatchObject({ doc: '\\\\server\\share\\guide.md' })
  })

  it('needs a document, one only, and a .md', () => {
    expect(wrong('export')).toBe('export needs a .md document.')
    expect(wrong('export', 'a.md', 'b.md')).toBe('export takes one file, but you gave 2.')
    expect(wrong('export', 'guide.txt')).toBe('export needs a .md document, but "guide.txt" is not one.')
    expect(wrong('export', 'file.pdf')).toBe('export needs a .md document, but "file.pdf" is not one.')
  })

  it('checks the paper size and the output name', () => {
    expect(wrong('export', 'a.md', '--page', 'legal')).toBe('--page must be letter or a4, not "legal".')
    expect(wrong('export', 'a.md', '-o', 'out.txt')).toBe('export writes a PDF; "out.txt" does not end in .pdf.')
  })

  it('says what an option needs, given twice or not known', () => {
    expect(wrong('export', 'a.md', '-o')).toBe('-o needs the PDF to write after it.')
    expect(wrong('export', 'a.md', '-o', '--json')).toBe('-o needs the PDF to write after it.')
    expect(wrong('export', 'a.md', '--style')).toBe('--style needs a style id after it.')
    expect(wrong('export', 'a.md', '--style=')).toBe('--style needs a style id after it.')
    expect(wrong('export', 'a.md', '-o', 'a.pdf', '-o', 'b.pdf')).toBe('The option -o is given twice.')
    expect(wrong('export', 'a.md', '--json=1')).toBe('The option --json does not take a value.')
    expect(wrong('export', 'a.md', '--fast')).toBe('export has no option "--fast".')
    expect(wrong('export', 'a.md', '-x')).toBe('export has no option "-x".')
  })

  it('takes a file name that starts with a dash after --', () => {
    expect(ok('export', '--', '-draft.md')).toMatchObject({ doc: '-draft.md' })
  })
})

describe('check', () => {
  it('takes a .md document or a .pdf file', () => {
    expect(ok('check', 'guide.md')).toEqual({ command: 'check', file: 'guide.md', kind: 'md', json: false })
    expect(ok('check', 'C:\\out\\Guide.PDF', '--json')).toEqual({ command: 'check', file: 'C:\\out\\Guide.PDF', kind: 'pdf', json: true })
    expect(ok('check', 'guide.md', '--style', 'opord')).toMatchObject({ style: 'opord' })
  })

  it('needs one .md or .pdf file', () => {
    expect(wrong('check')).toBe('check needs a .md document or a .pdf file.')
    expect(wrong('check', 'notes.txt')).toBe('check needs a .md document or a .pdf file, but "notes.txt" is neither.')
    expect(wrong('check', 'a.md', 'b.md')).toBe('check takes one file, but you gave 2.')
    expect(wrong('check', 'a.md', '-o', 'x.pdf')).toBe('check has no option "-o".')
  })
})

describe('renumber', () => {
  it('writes the file, or with --dry-run only prints the map', () => {
    expect(ok('renumber', 'guide.md')).toEqual({ command: 'renumber', doc: 'guide.md', dryRun: false })
    expect(ok('renumber', 'guide.md', '--dry-run')).toEqual({ command: 'renumber', doc: 'guide.md', dryRun: true })
    expect(ok('renumber', '--dry-run', 'guide.md')).toMatchObject({ dryRun: true })
  })

  it('needs a .md document', () => {
    expect(wrong('renumber')).toBe('renumber needs a .md document.')
    expect(wrong('renumber', 'guide.pdf')).toBe('renumber needs a .md document, but "guide.pdf" is not one.')
    expect(wrong('renumber', 'guide.md', '--json')).toBe('renumber has no option "--json".')
  })
})

describe('package', () => {
  it('needs a document and -o a .leafworks file', () => {
    expect(ok('package', 'guide.md', '-o', 'guide.leafworks')).toEqual({ command: 'package', doc: 'guide.md', out: 'guide.leafworks' })
    expect(wrong('package', 'guide.md')).toBe('package needs -o followed by a .leafworks package.')
    expect(wrong('package', 'guide.md', '-o', 'guide.zip')).toBe('package writes a .leafworks package; "guide.zip" does not end in .leafworks.')
    expect(wrong('package', '-o', 'g.leafworks')).toBe('package needs a .md document.')
  })

  it('takes -o before or after the document, in either letter case of the extension, and one document only', () => {
    expect(ok('package', '-o', 'out\\guide.LEAFWORKS', 'guide.md')).toEqual({ command: 'package', doc: 'guide.md', out: 'out\\guide.LEAFWORKS' })
    expect(ok('package', 'sub dir\\Guide.MD', '-o', 'g.leafworks')).toEqual({ command: 'package', doc: 'sub dir\\Guide.MD', out: 'g.leafworks' })
    expect(wrong('package', 'a.md', 'b.md', '-o', 'g.leafworks')).toBe('package takes one file, but you gave 2.')
    expect(wrong('package', 'guide.pdf', '-o', 'g.leafworks')).toBe('package needs a .md document, but "guide.pdf" is not one.')
    expect(wrong('package', 'guide.md', '-o', 'g.leafworks', '--json')).toBe('package has no option "--json".')
  })

  it('is a command word, so a start with it is a command-line run', () => {
    expect(isCliInvocation(['LeafWorks.exe', 'package', 'a.md', '-o', 'a.leafworks'])).toBe(true)
    expect(isCliInvocation(['LeafWorks.exe', 'a.press'])).toBe(false)
  })

  it('has help that says when it exits 0, 1 and 2', () => {
    const text = helpText('package')
    expect(text).toContain('Usage: LeafWorks.exe package <doc.md> -o <out.leafworks>')
    expect(text).toContain('Exits 0 when the package was written, 1 when it was written but a file the document refers to is missing, 2 when it could not run.')
  })
})

describe('pdf', () => {
  it('needs a known subcommand', () => {
    expect(wrong('pdf')).toBe('pdf needs a command: merge, split, pages, text, fill, info, stamp, sanitize, export-images.')
    expect(wrong('pdf', 'zip')).toBe('pdf has no command "zip"; use merge, split, pages, text, fill, info, stamp, sanitize, export-images.')
  })

  it('merge joins two or more PDFs into -o', () => {
    expect(ok('pdf', 'merge', 'a.pdf', 'b.pdf', 'c.pdf', '-o', 'out.pdf')).toEqual({
      command: 'pdf merge',
      inputs: [{ path: 'a.pdf' }, { path: 'b.pdf' }, { path: 'c.pdf' }],
      outlines: true,
      out: 'out.pdf'
    })
    expect(ok('pdf', 'merge', '-o', 'D:\\x\\out.pdf', 'C:\\a b\\a.pdf', 'C:\\a b\\b.pdf')).toEqual({
      command: 'pdf merge',
      inputs: [{ path: 'C:\\a b\\a.pdf' }, { path: 'C:\\a b\\b.pdf' }],
      outlines: true,
      out: 'D:\\x\\out.pdf'
    })
    expect(wrong('pdf', 'merge', 'a.pdf', '-o', 'out.pdf')).toBe('pdf merge needs at least two PDFs to join, or one PDF with --pages to take pages from.')
    expect(wrong('pdf', 'merge', '-o', 'out.pdf')).toBe('pdf merge needs at least two PDFs to join, or one PDF with --pages to take pages from.')
    expect(ok('pdf', 'merge', 'a.pdf', '--pages', '2-4', '-o', 'extract.pdf')).toEqual({
      command: 'pdf merge',
      inputs: [{ path: 'a.pdf', pages: '2-4' }],
      outlines: true,
      out: 'extract.pdf'
    })
    expect(wrong('pdf', 'merge', 'a.pdf', 'b.pdf')).toBe('pdf merge needs -o followed by a PDF.')
    expect(wrong('pdf', 'merge', 'a.pdf', 'b.txt', '-o', 'o.pdf')).toBe('pdf merge joins PDFs, but "b.txt" is not one.')
    expect(wrong('pdf', 'merge', 'a.pdf', 'b.pdf', '-o', 'out')).toBe('pdf merge writes a PDF; "out" does not end in .pdf.')
  })

  it('merge: a --pages option belongs to the file before it, and --no-outlines drops the outlines', () => {
    expect(ok('pdf', 'merge', 'a.pdf', '--pages', '1-3, 7', 'b.pdf', 'c.pdf', '--pages=2', '--no-outlines', '-o', 'out.pdf')).toEqual({
      command: 'pdf merge',
      inputs: [{ path: 'a.pdf', pages: '1-3,7' }, { path: 'b.pdf' }, { path: 'c.pdf', pages: '2' }],
      outlines: false,
      out: 'out.pdf'
    })
    expect(wrong('pdf', 'merge', '--pages', '1', 'a.pdf', 'b.pdf', '-o', 'o.pdf')).toBe('--pages belongs to the file before it, so write it after a file.')
    expect(wrong('pdf', 'merge', 'a.pdf', '--pages', '1', '--pages', '2', 'b.pdf', '-o', 'o.pdf')).toBe('The option --pages is given twice for a.pdf.')
    expect(wrong('pdf', 'merge', 'a.pdf', '--pages', '3-1', 'b.pdf', '-o', 'o.pdf')).toBe('--pages for a.pdf must list pages like 1-3,7, but "3-1" does not.')
    expect(wrong('pdf', 'merge', 'a.pdf', '--pages')).toBe('--pages needs page numbers such as 1-3,7 after it.')
  })

  it('split makes one file per range, into -o or beside the input', () => {
    expect(ok('pdf', 'split', 'in.pdf', '--ranges', '1-3,4-9')).toEqual({ command: 'pdf split', input: 'in.pdf', ranges: ['1-3', '4-9'] })
    expect(ok('pdf', 'split', 'in.pdf', '--ranges=1-3, 7', '-o', 'C:\\parts')).toEqual({
      command: 'pdf split',
      input: 'in.pdf',
      ranges: ['1-3', '7'],
      outDir: 'C:\\parts'
    })
    expect(wrong('pdf', 'split', 'in.pdf')).toBe('pdf split needs --ranges followed by page ranges such as 1-3,4-9.')
    expect(wrong('pdf', 'split', 'in.pdf', '--ranges', '3-1')).toBe('--ranges must list pages like 1-3,4-9, but "3-1" does not.')
    expect(wrong('pdf', 'split', 'in.pdf', '--ranges', '0-2')).toBe('--ranges must list pages like 1-3,4-9, but "0-2" does not.')
    expect(wrong('pdf', 'split', 'in.pdf', '--ranges', 'a')).toBe('--ranges must list pages like 1-3,4-9, but "a" does not.')
    expect(wrong('pdf', 'split', '--ranges', '1-3')).toBe('pdf split needs a PDF.')
  })

  it('pages takes an ops file and -o', () => {
    expect(ok('pdf', 'pages', 'in.pdf', '--ops', 'ops.json', '-o', 'out.pdf')).toEqual({
      command: 'pdf pages',
      input: 'in.pdf',
      ops: 'ops.json',
      out: 'out.pdf'
    })
    expect(wrong('pdf', 'pages', 'in.pdf', '-o', 'o.pdf')).toBe('pdf pages needs --ops followed by the JSON file with the page edits.')
    expect(wrong('pdf', 'pages', 'in.pdf', '--ops', 'ops.json')).toBe('pdf pages needs -o followed by a PDF.')
  })

  it('text takes an optional page list', () => {
    expect(ok('pdf', 'text', 'in.pdf')).toEqual({ command: 'pdf text', input: 'in.pdf' })
    expect(ok('pdf', 'text', 'in.pdf', '--pages', '1-5')).toEqual({ command: 'pdf text', input: 'in.pdf', pages: '1-5' })
    expect(ok('pdf', 'text', 'in.pdf', '--pages', '1-3, 7')).toMatchObject({ pages: '1-3,7' })
    expect(wrong('pdf', 'text', 'in.pdf', '--pages', 'all')).toBe('--pages must list pages like 1-5 or 1-3,7, but "all" does not.')
    expect(wrong('pdf', 'text', 'in.pdf', '--pages')).toBe('--pages needs page numbers such as 1-5 after it.')
  })

  it('fill takes a values file, -o and --flatten', () => {
    expect(ok('pdf', 'fill', 'form.pdf', '--values', 'values.json', '-o', 'filled.pdf')).toEqual({
      command: 'pdf fill',
      input: 'form.pdf',
      values: 'values.json',
      flatten: false,
      out: 'filled.pdf'
    })
    expect(ok('pdf', 'fill', 'form.pdf', '--values', 'v.json', '--flatten', '-o', 'f.pdf')).toMatchObject({ flatten: true })
    expect(wrong('pdf', 'fill', 'form.pdf', '-o', 'f.pdf')).toBe('pdf fill needs --values followed by the JSON file with the field values.')
  })

  it('info takes --json', () => {
    expect(ok('pdf', 'info', 'in.pdf')).toEqual({ command: 'pdf info', input: 'in.pdf', json: false })
    expect(ok('pdf', 'info', 'in.pdf', '--json')).toEqual({ command: 'pdf info', input: 'in.pdf', json: true })
    expect(wrong('pdf', 'info')).toBe('pdf info needs a PDF.')
    expect(wrong('pdf', 'info', 'in.docx')).toBe('pdf info needs a PDF, but "in.docx" is not one.')
  })

  it('wants the input to be a .pdf, whatever the case', () => {
    expect(ok('pdf', 'info', 'IN.PDF')).toMatchObject({ input: 'IN.PDF' })
  })
})

describe('pdf stamp', () => {
  it('reads the slots, the watermark, the running number and the pages', () => {
    expect(
      ok('pdf', 'stamp', 'a.pdf', '--header-left', 'TG', '--header-right', '{date}', '--footer-center', 'Page {page} of {pages}', '--watermark', 'DRAFT', '--opacity', '0.3', '--number-prefix', 'TG-', '--digits', '5', '--start', '7', '--pages', '1-5', '-o', 'out.pdf')
    ).toEqual({
      command: 'pdf stamp',
      inputs: ['a.pdf'],
      marks: {
        header: { left: 'TG', right: '{date}' },
        footer: { center: 'Page {page} of {pages}' },
        watermark: { text: 'DRAFT', opacity: 0.3 },
        numbering: { prefix: 'TG-', digits: 5, start: 7 },
        pages: '1-5'
      },
      out: 'out.pdf'
    })
  })

  it('takes several files and then a folder, and a value that starts with a dash after =', () => {
    expect(ok('pdf', 'stamp', 'a.pdf', 'b.pdf', '--footer-center=- {page} -', '-o', 'C:\\out dir')).toEqual({
      command: 'pdf stamp',
      inputs: ['a.pdf', 'b.pdf'],
      marks: { footer: { center: '- {page} -' } },
      out: 'C:\\out dir'
    })
    expect(ok('pdf', 'stamp', 'a.pdf', '--footer-left', '{number}', '--start', '0', '-o', 'o.pdf')).toMatchObject({ marks: { numbering: { start: 0 } } })
  })

  it('says what is missing or wrong', () => {
    expect(wrong('pdf', 'stamp', '-o', 'o.pdf')).toBe('pdf stamp needs at least one PDF.')
    expect(wrong('pdf', 'stamp', 'a.txt', '--footer-center', 'x', '-o', 'o.pdf')).toBe('pdf stamp marks PDFs, but "a.txt" is not one.')
    expect(wrong('pdf', 'stamp', 'a.pdf', '-o', 'o.pdf')).toContain('pdf stamp needs something to draw')
    expect(wrong('pdf', 'stamp', 'a.pdf', '--footer-center', 'x', '--opacity', '0.5', '-o', 'o.pdf')).toBe('--opacity belongs to --watermark, which is not given.')
    expect(wrong('pdf', 'stamp', 'a.pdf', '--watermark', 'X', '--opacity', '2', '-o', 'o.pdf')).toBe('--opacity must be a number from 0.02 to 1, not "2".')
    expect(wrong('pdf', 'stamp', 'a.pdf', '--footer-center', 'x', '--digits', '0', '-o', 'o.pdf')).toBe('--digits must be a whole number from 1 to 12, not "0".')
    expect(wrong('pdf', 'stamp', 'a.pdf', '--footer-center', 'x', '--start', 'one', '-o', 'o.pdf')).toBe('--start must be a whole number from 0 to 999999999, not "one".')
    expect(wrong('pdf', 'stamp', 'a.pdf', '--footer-center', 'x', '--pages', 'x', '-o', 'o.pdf')).toBe('--pages must list pages like 1-5 or 1-3,7, but "x" does not.')
    expect(wrong('pdf', 'stamp', 'a.pdf', '--footer-center', 'x')).toBe('pdf stamp needs -o followed by the PDF to write.')
    expect(wrong('pdf', 'stamp', 'a.pdf', '--footer-center', 'x', '-o', 'folder')).toBe('pdf stamp writes a PDF; "folder" does not end in .pdf.')
    expect(wrong('pdf', 'stamp', 'a.pdf', 'b.pdf', '--footer-center', 'x', '-o', 'o.pdf')).toBe('pdf stamp with several files writes into a folder, but "o.pdf" ends in .pdf.')
    expect(wrong('pdf', 'stamp', 'a.pdf', '--footer-middle', 'x', '-o', 'o.pdf')).toBe('pdf stamp has no option "--footer-middle".')
    expect(wrong('pdf', 'stamp', 'a.pdf', '--footer-center')).toBe('--footer-center needs the footer text after it.')
  })
})

describe('pdf sanitize', () => {
  it('removes information, attachments and scripts unless told otherwise', () => {
    expect(ok('pdf', 'sanitize', 'in.pdf', '-o', 'out.pdf')).toEqual({
      command: 'pdf sanitize',
      input: 'in.pdf',
      options: { info: true, attachments: true, scripts: true, annotations: false, forms: false, outline: false },
      out: 'out.pdf'
    })
  })

  it('--also adds removals and --keep takes defaults away', () => {
    expect(ok('pdf', 'sanitize', 'in.pdf', '--also', 'annotations,forms, outline', '--keep=info,scripts', '-o', 'out.pdf')).toMatchObject({
      options: { info: false, attachments: true, scripts: false, annotations: true, forms: true, outline: true }
    })
  })

  it('says what a list may hold', () => {
    expect(wrong('pdf', 'sanitize', 'in.pdf', '--also', 'info', '-o', 'o.pdf')).toBe('--also takes annotations, forms, outline; "info" is not one of them.')
    expect(wrong('pdf', 'sanitize', 'in.pdf', '--keep', 'forms', '-o', 'o.pdf')).toBe('--keep takes info, attachments, scripts; "forms" is not one of them.')
    expect(wrong('pdf', 'sanitize', 'in.pdf')).toBe('pdf sanitize needs -o followed by a PDF.')
    expect(wrong('pdf', 'sanitize', '-o', 'o.pdf')).toBe('pdf sanitize needs a PDF.')
    expect(wrong('pdf', 'sanitize', 'a.pdf', 'b.pdf', '-o', 'o.pdf')).toBe('pdf sanitize takes one file, but you gave 2.')
  })
})

describe('pdf export-images', () => {
  it('defaults to every page at 150 dpi beside the PDF', () => {
    expect(ok('pdf', 'export-images', 'in.pdf')).toEqual({ command: 'pdf export-images', input: 'in.pdf', dpi: 150 })
  })

  it('takes --pages, --dpi and -o', () => {
    expect(ok('pdf', 'export-images', 'in.pdf', '--pages', '1-3, 7', '--dpi=300', '-o', 'C:\\pics')).toEqual({
      command: 'pdf export-images',
      input: 'in.pdf',
      pages: '1-3,7',
      dpi: 300,
      outDir: 'C:\\pics'
    })
  })

  it('keeps the resolution between 72 and 300', () => {
    expect(ok('pdf', 'export-images', 'in.pdf', '--dpi', '72')).toMatchObject({ dpi: 72 })
    expect(wrong('pdf', 'export-images', 'in.pdf', '--dpi', '71')).toBe('--dpi must be a whole number from 72 to 300, not "71".')
    expect(wrong('pdf', 'export-images', 'in.pdf', '--dpi', '301')).toBe('--dpi must be a whole number from 72 to 300, not "301".')
    expect(wrong('pdf', 'export-images', 'in.pdf', '--dpi', 'high')).toBe('--dpi must be a whole number from 72 to 300, not "high".')
    expect(wrong('pdf', 'export-images', 'in.pdf', '--pages', '0')).toBe('--pages must list pages like 1-3 or 1-3,7, but "0" does not.')
    expect(wrong('pdf', 'export-images')).toBe('pdf export-images needs a PDF.')
  })
})

describe('mcp, --version and help', () => {
  it('mcp takes nothing', () => {
    expect(ok('mcp')).toEqual({ command: 'mcp' })
    expect(wrong('mcp', 'extra')).toBe('mcp takes no arguments.')
    expect(wrong('mcp', '--port')).toBe('mcp has no option "--port".')
  })

  it('--version stands alone', () => {
    expect(ok('--version')).toEqual({ command: 'version' })
    expect(wrong('--version', 'x')).toBe('--version takes no other arguments.')
  })

  it('a bare version is the version command too, not a file to open', () => {
    expect(ok('version')).toEqual({ command: 'version' })
    expect(wrong('version', 'x')).toBe('version takes no other arguments.')
    expect(isCliInvocation(['LeafWorks.exe', 'version'])).toBe(true)
  })

  it('help shows the list, or the help for one command', () => {
    expect(ok('help')).toEqual({ command: 'help' })
    expect(ok('--help')).toEqual({ command: 'help' })
    expect(ok('-h')).toEqual({ command: 'help' })
    expect(ok('help', 'export')).toEqual({ command: 'help', topic: 'export' })
    expect(ok('help', 'pdf')).toEqual({ command: 'help', topic: 'pdf' })
    expect(ok('help', 'pdf', 'merge')).toEqual({ command: 'help', topic: 'pdf merge' })
    expect(wrong('help', 'fly')).toBe('There is no command "fly" to give help for.')
    expect(wrong('help', 'pdf', 'zip')).toBe('There is no command "pdf zip" to give help for.')
  })

  it('shows the help for a command asked with --help or -h', () => {
    expect(ok('export', '--help')).toEqual({ command: 'help', topic: 'export' })
    expect(ok('check', 'a.md', '-h')).toEqual({ command: 'help', topic: 'check' })
    expect(ok('pdf', '--help')).toEqual({ command: 'help', topic: 'pdf' })
    expect(ok('pdf', 'merge', '-h')).toEqual({ command: 'help', topic: 'pdf merge' })
    expect(ok('mcp', '--help')).toEqual({ command: 'help', topic: 'mcp' })
  })
})

describe('bad command lines', () => {
  it('says there is nothing to run, or no such command', () => {
    expect(wrong()).toBe('Give a command to run.')
    expect(wrong('explode')).toBe('"explode" is not a command. Run LeafWorks.exe help to see the commands.')
    expect(wrong('C:\\docs\\guide.md')).toBe('"C:\\docs\\guide.md" is not a command. Run LeafWorks.exe help to see the commands.')
    expect(wrong('Export', 'a.md')).toContain('"Export" is not a command')
  })

  it('shows the help of the command that was wrong, or the list when there is no such command', () => {
    const r = parseCommandLine(['export'])
    if (r.ok) throw new Error('expected a usage error')
    expect(r.usage).toBe(helpText('export'))
    expect(usageErrorText(r)).toBe(`export needs a .md document.\n\n${helpText('export')}`)
    const none = parseCommandLine(['explode'])
    if (none.ok) throw new Error('expected a usage error')
    expect(none.usage).toBe(helpText())
    const sub = parseCommandLine(['pdf', 'merge', 'a.pdf'])
    if (sub.ok) throw new Error('expected a usage error')
    expect(sub.usage).toBe(helpText('pdf merge'))
  })

  it('ignores the app and Electron switches', () => {
    expect(ok('--user-data-dir=C:\\Temp\\press test', 'check', 'a.md', '--no-sandbox')).toEqual({
      command: 'check',
      file: 'a.md',
      kind: 'md',
      json: false
    })
    expect(ok('check', '--user-data-dir', 'C:\\Temp\\x', 'a.pdf', '--background')).toMatchObject({ file: 'a.pdf', kind: 'pdf' })
  })
})

describe('help text', () => {
  const topics = ['export', 'check', 'renumber', 'package', 'pdf', 'pdf merge', 'pdf split', 'pdf pages', 'pdf text', 'pdf fill', 'pdf info', 'pdf stamp', 'pdf sanitize', 'pdf export-images', 'mcp']

  it('lists the commands', () => {
    const text = helpText()
    for (const word of ['export', 'check', 'renumber', 'package', 'pdf', 'mcp', 'help', '--version', '--json']) expect(text).toContain(word)
    expect(text).toContain('Exit codes: 0 when all is well, 1 when problems are found, 2 when the command could not run.')
    expect(helpText(undefined)).toBe(text)
    expect(helpText('nonsense')).toBe(text)
  })

  it('has a usage line, plain words and the exit codes for every command', () => {
    for (const topic of topics) {
      const text = helpText(topic)
      expect(text, topic).toContain(`Usage: ${PROGRAM} ${topic}`)
      expect(text, topic).toMatch(/Exits 0 |Runs until /)
    }
  })

  it('shows every option a command takes', () => {
    expect(helpText('export')).toContain('--page letter|a4')
    for (const flag of ['-o out.pdf', '--style id', '--force', '--json']) expect(helpText('export')).toContain(flag)
    expect(helpText('renumber')).toContain('--dry-run')
    expect(helpText('pdf split')).toContain('--ranges 1-3,4-9')
    expect(helpText('pdf pages')).toContain('--ops ops.json')
    expect(helpText('pdf fill')).toContain('--values values.json')
    expect(helpText('pdf fill')).toContain('--flatten')
    expect(helpText('pdf text')).toContain('--pages 1-5')
    expect(helpText('pdf')).toContain('pdf merge')
  })

  it('matches the usage lines in the spec', () => {
    expect(helpText('export')).toContain('export <doc.md> [-o out.pdf] [--style id] [--page letter|a4] [--force] [--json]')
    expect(helpText('check')).toContain('check <doc.md | file.pdf> [--style id] [--json]')
    expect(helpText('package')).toContain('package <doc.md> -o <out.leafworks>')
    expect(helpText('pdf merge')).toContain('pdf merge <a.pdf> [--pages 1-3,7] <b.pdf>... [--no-outlines] -o <out.pdf>')
    expect(helpText('pdf stamp')).toContain('[--watermark <text> [--opacity 0.15]] [--number-prefix <p>] [--digits 4] [--start 1] [--pages 1-5] -o <out.pdf | dir>')
    expect(helpText('pdf sanitize')).toContain('pdf sanitize <in.pdf> [--also annotations,forms,outline] [--keep info,attachments,scripts] -o <out.pdf>')
    expect(helpText('pdf export-images')).toContain('pdf export-images <in.pdf> [--pages 1-3] [--dpi 150] [-o dir]')
    expect(helpText('pdf pages')).toContain('pdf pages <in.pdf> --ops ops.json -o <out.pdf>')
    expect(helpText('pdf fill')).toContain('pdf fill <in.pdf> --values values.json [--flatten] -o <out.pdf>')
  })
})

describe('parsePageList', () => {
  it('reads page numbers and ranges', () => {
    expect(parsePageList('1-3,7')).toEqual(['1-3', '7'])
    expect(parsePageList(' 2 , 4-4 ')).toEqual(['2', '4-4'])
    expect(parsePageList('12')).toEqual(['12'])
  })

  it('rejects anything else', () => {
    for (const text of ['', '0', '3-1', '1-', '-3', '1,,2', '1,', 'a', '1-2-3', '1.5', '1 2']) expect(parsePageList(text), text).toBeNull()
  })
})

describe('isCliInvocation', () => {
  const exe = 'C:\\Program Files\\LeafWorks\\LeafWorks.exe'
  const start = (...args: string[]): boolean => isCliInvocation([exe, ...args])

  it('is true for each command', () => {
    for (const cmd of [['export', 'a.md'], ['check', 'a.pdf'], ['renumber', 'a.md'], ['package', 'a.md', '-o', 'a.leafworks'], ['pdf', 'info', 'a.pdf'], ['pdf', 'stamp', 'a.pdf', '--watermark', 'X', '-o', 'b.pdf'], ['mcp'], ['help'], ['help', 'export']]) {
      expect(start(...cmd), cmd.join(' ')).toBe(true)
    }
  })

  it('is true for --version and --help', () => {
    expect(start('--version')).toBe(true)
    expect(start('--help')).toBe(true)
    expect(start('-h')).toBe(true)
  })

  it('is false for a normal start of the app', () => {
    expect(start()).toBe(false)
    expect(start('--background')).toBe(false)
    expect(start('--user-data-dir=C:\\Temp\\press')).toBe(false)
    expect(start('--user-data-dir', 'C:\\Temp\\press')).toBe(false)
    expect(start('--background', '--user-data-dir=C:\\Temp\\press')).toBe(false)
  })

  it('is false for a file to open, whatever its path looks like', () => {
    expect(start('guide.md')).toBe(false)
    expect(start('Guide.PDF')).toBe(false)
    expect(start('C:\\Users\\Sam Smith\\Documents\\Guide.md')).toBe(false)
    expect(start('D:\\Packages\\ops.press')).toBe(false)
    expect(start('\\\\server\\share\\check.md')).toBe(false)
    expect(start('C:/Users/Sam/export.pdf')).toBe(false)
    expect(start('C:\\Users\\Sam\\export')).toBe(false)
    expect(start('.\\check\\a.md')).toBe(false)
    expect(start('a.md', 'b.pdf')).toBe(false)
    expect(start('a.md', 'export')).toBe(false)
    expect(start('--background', 'C:\\docs\\a.md')).toBe(false)
  })

  it('looks past app and Electron switches to the command', () => {
    expect(start('--user-data-dir=C:\\Temp\\press test', 'check', 'a.md')).toBe(true)
    expect(start('--user-data-dir', 'C:\\Temp\\press', 'export', 'a.md')).toBe(true)
    expect(start('--no-sandbox', 'export', 'a.md')).toBe(true)
    expect(start('--remote-debugging-port=9222', 'mcp')).toBe(true)
  })

  it('is false when the first thing is a switch it does not know', () => {
    expect(start('--force-device-scale-factor=1', 'export', 'a.md')).toBe(false)
  })

  it('skips the app path when Electron runs a source folder', () => {
    expect(isCliInvocation(['C:\\repo\\node_modules\\electron\\dist\\electron.exe', '.', 'export', 'a.md'], true)).toBe(true)
    expect(isCliInvocation(['C:\\repo\\node_modules\\electron\\dist\\electron.exe', '.'], true)).toBe(false)
    expect(isCliInvocation(['C:\\repo\\node_modules\\electron\\dist\\electron.exe', '.', 'C:\\docs\\a.md'], true)).toBe(false)
    // Without defaultApp the app path is taken as the first argument.
    expect(isCliInvocation(['electron.exe', '.', 'export', 'a.md'])).toBe(false)
  })

  it('takes the program name as argv[0], so a command word there does not count', () => {
    expect(isCliInvocation(['export'])).toBe(false)
  })
})

describe('cliArgs', () => {
  it('gives the arguments after the program without the app switches', () => {
    expect(cliArgs(['LeafWorks.exe', '--user-data-dir=C:\\x y', 'check', 'a.md', '--json'])).toEqual(['check', 'a.md', '--json'])
    expect(cliArgs(['LeafWorks.exe', 'export', 'a.md', '--no-sandbox'])).toEqual(['export', 'a.md'])
    expect(cliArgs(['electron.exe', '.', 'mcp'], true)).toEqual(['mcp'])
    expect(cliArgs(['LeafWorks.exe'])).toEqual([])
  })

  it('feeds parseCommandLine', () => {
    const r = parseCommandLine(cliArgs(['LeafWorks.exe', '--background', 'pdf', 'info', 'C:\\a b\\x.pdf', '--json']))
    expect(r).toEqual({ ok: true, command: { command: 'pdf info', input: 'C:\\a b\\x.pdf', json: true } })
  })
})
