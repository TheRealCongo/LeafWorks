// The command line that does what a Tools dialog is about to do ("Copy command", #84). Pure: the dialogs hand over what
// they hold and get the line back, quoted for cmd.exe and PowerShell alike. The commands are listed in
// docs/spec/agent-tools.md, "The command line".

import type { PageMarks } from './stamp'

const EXE = 'LeafWorks.exe'

/**
 * One argument, in double quotes when it holds a space or a character the shells treat as their own. PowerShell reads
 * a bare `1-3,7` as a list and a bare `{page}` as a script block, so commas and braces are quoted too.
 */
export function quoteArg(arg: string): string {
  if (arg !== '' && !/[\s"&|<>^%(){};,]/.test(arg)) return arg
  return `"${arg.replace(/"/g, '\\"')}"`
}

/** A flag and its value. `true` gives the bare flag; no value, `null` and `false` leave it out. */
export type Flag = [name: string, value?: string | number | boolean | null]

/** `LeafWorks.exe pdf <command> <words...> <flags...>` */
export function cliLine(command: string, words: string[], flags: Flag[] = []): string {
  const parts = [EXE, 'pdf', command, ...words.map(quoteArg)]
  for (const [name, value] of flags) {
    if (value === undefined || value === null || value === false) continue
    if (value === true) parts.push(name)
    else parts.push(name, quoteArg(String(value)))
  }
  return parts.join(' ')
}

export interface MergeSource {
  path: string
  /** Pages to take, as typed (`1-3,7`); empty or absent for all. */
  pages?: string
}

/** `pdf merge a.pdf --pages 1-3 b.pdf -o out.pdf`: a `--pages` flag belongs to the file before it. */
export function mergeLine(inputs: MergeSource[], out: string, opts: { outlines?: boolean } = {}): string {
  const parts: string[] = [EXE, 'pdf', 'merge']
  for (const i of inputs) {
    parts.push(quoteArg(i.path))
    if (i.pages?.trim()) parts.push('--pages', quoteArg(i.pages.replace(/\s+/g, '')))
  }
  parts.push('-o', quoteArg(out))
  if (opts.outlines === false) parts.push('--no-outlines')
  return parts.join(' ')
}

/** `pdf split in.pdf --ranges 1-3,4-9 -o dir`. */
export function splitLine(input: string, ranges: string[], dir?: string): string {
  return cliLine('split', [input], [['--ranges', ranges.map((r) => r.replace(/\s+/g, '')).join(',')], ['-o', dir]])
}

/** `pdf stamp in.pdf --footer-center "{page} of {pages}" -o out.pdf`. With several inputs `out` is a folder. */
export function stampLine(inputs: string[], out: string, m: PageMarks): string {
  const pages = m.pages === undefined || m.pages === 'all' ? '' : Array.isArray(m.pages) ? m.pages.join(',') : String(m.pages)
  const flags: Flag[] = [
    ['--header-left', m.header?.left || null],
    ['--header-center', m.header?.center || null],
    ['--header-right', m.header?.right || null],
    ['--footer-left', m.footer?.left || null],
    ['--footer-center', m.footer?.center || null],
    ['--footer-right', m.footer?.right || null],
    ['--watermark', m.watermark?.text || null],
    ['--opacity', m.watermark?.text ? m.watermark.opacity : null],
    ['--number-prefix', m.numbering ? m.numbering.prefix || null : null],
    ['--digits', m.numbering ? m.numbering.digits : null],
    ['--start', m.numbering ? m.numbering.start : null],
    ['--pages', pages.replace(/\s+/g, '') || null],
    ['-o', out]
  ]
  return cliLine('stamp', inputs, flags)
}

export interface SanitizeArgs {
  info: boolean
  attachments: boolean
  scripts: boolean
  annotations: boolean
  forms: boolean
  outline: boolean
}

/** `pdf sanitize in.pdf -o out.pdf`: the defaults need no flag; `--also` and `--keep` name the differences. */
export function sanitizeLine(input: string, out: string, o: SanitizeArgs): string {
  const also = (['annotations', 'forms', 'outline'] as const).filter((k) => o[k])
  const keep = (['info', 'attachments', 'scripts'] as const).filter((k) => !o[k])
  return cliLine('sanitize', [input], [['--also', also.join(',') || null], ['--keep', keep.join(',') || null], ['-o', out]])
}

/** `pdf export-images in.pdf --pages 1-3 --dpi 150 -o dir`. */
export function exportImagesLine(input: string, pages: string, dpi: number, dir?: string): string {
  return cliLine('export-images', [input], [['--pages', pages.replace(/\s+/g, '') || null], ['--dpi', dpi], ['-o', dir]])
}

/** `pdf text in.pdf > in.txt`, the text of every page as a file. */
export function textLine(input: string, outTxt: string): string {
  return `${cliLine('text', [input])} > ${quoteArg(outTxt)}`
}
