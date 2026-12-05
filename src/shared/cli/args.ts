/**
 * The command line: `LeafWorks.exe <command> [args]` (docs/spec/agent-tools.md, "The command line").
 *
 * This file only reads the arguments. It turns them into a typed command, or into a usage error that says what is
 * wrong, and it holds the help text. Running the command is src/main/cli.ts. Paths stay as typed; main resolves them
 * against the working folder.
 */

import type { PageMarks } from '../pdf/stamp'
import type { SanitizeOptions } from '../pdf/sanitize'

/** The program's file name, as it appears in messages. */
export const PROGRAM = 'LeafWorks.exe'

/** Exit codes: nothing wrong, problems found (preflight errors, failed checks), couldn't run. */
export const EXIT_OK = 0
export const EXIT_ISSUES = 1
export const EXIT_FAILED = 2

export type PaperSize = 'letter' | 'a4'

export type Command =
  | { command: 'export'; doc: string; out?: string; style?: string; page?: PaperSize; force: boolean; json: boolean }
  | { command: 'check'; file: string; kind: 'md' | 'pdf'; style?: string; json: boolean }
  | { command: 'renumber'; doc: string; dryRun: boolean }
  | { command: 'package'; doc: string; out: string }
  | { command: 'pdf merge'; inputs: { path: string; pages?: string }[]; outlines: boolean; out: string }
  | { command: 'pdf split'; input: string; ranges: string[]; outDir?: string }
  | { command: 'pdf pages'; input: string; ops: string; out: string }
  | { command: 'pdf text'; input: string; pages?: string }
  | { command: 'pdf fill'; input: string; values: string; flatten: boolean; out: string }
  | { command: 'pdf info'; input: string; json: boolean }
  | { command: 'pdf stamp'; inputs: string[]; marks: PageMarks; out: string }
  | { command: 'pdf sanitize'; input: string; options: Required<SanitizeOptions>; out: string }
  | { command: 'pdf export-images'; input: string; pages?: string; dpi: number; outDir?: string }
  | { command: 'mcp' }
  | { command: 'version' }
  | { command: 'help'; topic?: string }

/** Something the arguments got wrong: `message` says what and `usage` is the help for the command. */
export interface UsageError {
  ok: false
  message: string
  usage: string
}

export type ParseResult = { ok: true; command: Command } | UsageError

/** What to write to stderr for a usage error. */
export function usageErrorText(e: UsageError): string {
  return `${e.message}\n\n${e.usage}`
}

// Telling a command-line start from a normal start

/** The first words that make a start a command-line run. A .md or .pdf path is never one: it is a file to open. */
const COMMAND_WORDS = new Set(['export', 'check', 'renumber', 'package', 'pdf', 'mcp', 'help', 'version'])
const HELP_FLAGS = new Set(['--version', '--help', '-h'])

/** Switches for the app or for Electron itself. The command line ignores them. */
const APP_SWITCHES = new Set([
  'background',
  'user-data-dir',
  'remote-debugging-port',
  'inspect',
  'inspect-brk',
  'no-sandbox',
  'disable-gpu',
  'enable-logging'
])

function appSwitchName(arg: string): string | null {
  const m = /^--([a-z-]+)(?:=.*)?$/.exec(arg)
  return m && APP_SWITCHES.has(m[1]) ? m[1] : null
}

/** The arguments without the app and Electron switches. `--user-data-dir <path>` takes its value with it. */
function withoutAppSwitches(args: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const name = appSwitchName(args[i])
    if (name === null) out.push(args[i])
    else if (name === 'user-data-dir' && !args[i].includes('=') && i + 1 < args.length) i++
  }
  return out
}

/**
 * The command-line arguments of a process start: everything after the program (argv[0]), without the app switches.
 * When Electron runs a source folder (`electron .`, process.defaultApp), argv[1] is the app path and is skipped too.
 */
export function cliArgs(argv: string[], defaultApp = false): string[] {
  return withoutAppSwitches(argv.slice(defaultApp ? 2 : 1))
}

/**
 * True when this start is a command (`LeafWorks.exe export doc.md`), false when it is a normal start of the app.
 * A normal start can carry file paths to open (`LeafWorks.exe C:\docs\guide.md`) and switches such as
 * --background and --user-data-dir; neither makes it a command. Only a command word, `--version` or help as the
 * first argument does.
 */
export function isCliInvocation(argv: string[], defaultApp = false): boolean {
  const [first] = cliArgs(argv, defaultApp)
  return first !== undefined && (COMMAND_WORDS.has(first) || HELP_FLAGS.has(first))
}

// Page lists

/** "1-3,7" as ["1-3", "7"], or null when it isn't a list of page numbers and ranges counting from 1. */
export function parsePageList(text: string): string[] | null {
  const parts = text.split(',').map((p) => p.trim())
  for (const part of parts) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part)
    if (!m || Number(m[1]) < 1 || (m[2] !== undefined && Number(m[2]) < Number(m[1]))) return null
  }
  return parts
}

// Help

interface Topic {
  /** The words after the program: "export", "pdf merge". */
  name: string
  usage: string
  /** What the command does, in plain words. */
  about: string[]
  /** Arguments and options, each as [what is typed, what it means]. */
  options: [string, string][]
  /** What the exit codes mean for this command. */
  exits: string
}

const EXITS_PLAIN = 'Exits 0 when it worked and 2 when it could not run (a bad argument, a missing file).'

const TOPICS: Topic[] = [
  {
    name: 'export',
    usage: 'export <doc.md> [-o out.pdf] [--style id] [--page letter|a4] [--force] [--json]',
    about: [
      'Builds the PDF for a TG Markdown document and runs the PDF checks on it.',
      'If the document is open in LeafWorks with unsaved changes, this uses the file on disk and says so on stderr.'
    ],
    options: [
      ['<doc.md>', 'The document to build.'],
      ['-o out.pdf', 'Where to write the PDF. Default: beside the document, with the same name.'],
      ['--style id', "Use this style instead of the document's own, such as guide."],
      ['--page letter|a4', "The paper size. Default: the style's."],
      ['--force', 'Build the PDF even when the document has errors. Without it, errors stop the export.'],
      ['--json', 'Print one JSON object instead of text.']
    ],
    exits: 'Exits 0 when the export is clean, 1 when the document or the PDF has errors, 2 when it could not run.'
  },
  {
    name: 'check',
    usage: 'check <doc.md | file.pdf> [--style id] [--json]',
    about: [
      'Checks a document (the source checks, with the line of each problem) or a PDF (the PDF checks).',
      'If the document is open in LeafWorks with unsaved changes, this uses the file on disk and says so on stderr.'
    ],
    options: [
      ['<doc.md | file.pdf>', 'What to check.'],
      ['--style id', "Check against this style instead of the document's own."],
      ['--json', 'Print one JSON object instead of text.']
    ],
    exits: 'Exits 0 when there are no errors, 1 when it finds errors, 2 when it could not run.'
  },
  {
    name: 'renumber',
    usage: 'renumber <doc.md> [--dry-run]',
    about: ['Renumbers the labels, section numerals, captions and references in a document and writes the file.'],
    options: [
      ['<doc.md>', 'The document to renumber.'],
      ['--dry-run', 'Change nothing; print the map of old labels to new ones.']
    ],
    exits: EXITS_PLAIN
  },
  {
    name: 'package',
    usage: 'package <doc.md> -o <out.leafworks>',
    about: ["Packs a document, its review file and every file it uses into one .leafworks file."],
    options: [
      ['<doc.md>', 'The document to pack.'],
      ['-o out.leafworks', 'The package to write. A package that is there is replaced.']
    ],
    exits: 'Exits 0 when the package was written, 1 when it was written but a file the document refers to is missing, 2 when it could not run.'
  },
  {
    name: 'pdf',
    usage: 'pdf <merge|split|pages|text|fill|info|stamp|sanitize|export-images> ...',
    about: [
      'Works with PDF files. These commands never change their input; each writes a new file or prints.',
      `Run ${PROGRAM} help pdf <command> for one of them.`
    ],
    options: [
      ['pdf merge', 'Join PDFs into one.'],
      ['pdf split', 'Split a PDF into one file per page range.'],
      ['pdf pages', 'Rotate, delete, move or insert pages.'],
      ['pdf text', 'Print the text of a PDF.'],
      ['pdf fill', 'Fill in a PDF form.'],
      ['pdf info', 'Show the pages, form fields and other details of a PDF.'],
      ['pdf stamp', 'Add header and footer text, a watermark or a running number to the pages.'],
      ['pdf sanitize', 'Remove hidden information: document details, attachments, scripts and more.'],
      ['pdf export-images', 'Save pages as PNG pictures.']
    ],
    exits: EXITS_PLAIN
  },
  {
    name: 'pdf merge',
    usage: 'pdf merge <a.pdf> [--pages 1-3,7] <b.pdf>... [--no-outlines] -o <out.pdf>',
    about: [
      'Joins two or more PDFs, in the order given, into a new PDF. One PDF with --pages makes a new PDF of just those pages.',
      'A --pages option belongs to the file before it. The outlines of the files are kept, one entry for each file.'
    ],
    options: [
      ['<a.pdf> <b.pdf>...', 'The PDFs to join.'],
      ['--pages 1-3,7', 'Only these pages of the file before it. Default: all of them.'],
      ['--no-outlines', "Leave the files' outlines out."],
      ['-o out.pdf', 'The PDF to write.']
    ],
    exits: EXITS_PLAIN
  },
  {
    name: 'pdf split',
    usage: 'pdf split <in.pdf> --ranges 1-3,4-9 [-o dir]',
    about: ['Splits a PDF into one new file for each page range.'],
    options: [
      ['<in.pdf>', 'The PDF to split.'],
      ['--ranges 1-3,4-9', 'The page ranges, separated by commas. Each range makes one file.'],
      ['-o dir', 'The folder for the new files. Default: beside the PDF.']
    ],
    exits: EXITS_PLAIN
  },
  {
    name: 'pdf pages',
    usage: 'pdf pages <in.pdf> --ops ops.json -o <out.pdf>',
    about: [
      'Rotates, deletes, moves or inserts pages, and writes a new PDF.',
      'ops.json holds the same list of edits as the pdf_pages tool. They apply in order, and page numbers refer to',
      'the document as it is at that step.'
    ],
    options: [
      ['<in.pdf>', 'The PDF to edit.'],
      ['--ops ops.json', 'The file with the list of page edits.'],
      ['-o out.pdf', 'The PDF to write.']
    ],
    exits: EXITS_PLAIN
  },
  {
    name: 'pdf text',
    usage: 'pdf text <in.pdf> [--pages 1-5]',
    about: ['Prints the text of each page. A page with no text layer prints nothing.'],
    options: [
      ['<in.pdf>', 'The PDF to read.'],
      ['--pages 1-5', 'Only these pages, such as 1-3,7. Default: all of them.']
    ],
    exits: EXITS_PLAIN
  },
  {
    name: 'pdf fill',
    usage: 'pdf fill <in.pdf> --values values.json [--flatten] -o <out.pdf>',
    about: [
      'Fills in the form fields of a PDF and writes a new PDF.',
      'values.json is an object of field names and values. A name that is not a field in the PDF is an error that',
      'lists the real ones.'
    ],
    options: [
      ['<in.pdf>', 'The PDF with the form.'],
      ['--values values.json', 'The file with the field values.'],
      ['--flatten', 'Turn the fields into plain page content so they can no longer be edited.'],
      ['-o out.pdf', 'The PDF to write.']
    ],
    exits: EXITS_PLAIN
  },
  {
    name: 'pdf info',
    usage: 'pdf info <in.pdf> [--json]',
    about: ['Shows the number of pages and their sizes, the title, whether it is encrypted, the form fields and more.'],
    options: [
      ['<in.pdf>', 'The PDF to look at.'],
      ['--json', 'Print one JSON object instead of text.']
    ],
    exits: EXITS_PLAIN
  },
  {
    name: 'pdf stamp',
    usage:
      'pdf stamp <in.pdf>... [--header-left|--header-center|--header-right <text>] [--footer-left|--footer-center|--footer-right <text>] ' +
      '[--watermark <text> [--opacity 0.15]] [--number-prefix <p>] [--digits 4] [--start 1] [--pages 1-5] -o <out.pdf | dir>',
    about: [
      'Draws page marks into the pages and writes new PDFs. The text may hold {page}, {pages}, {date}, {file} and {number}.',
      'With several files the running number carries on from one file into the next, and -o is a folder.'
    ],
    options: [
      ['<in.pdf>...', 'The PDFs to mark.'],
      ['--header-left|center|right text', 'Text at the top of each page.'],
      ['--footer-left|center|right text', 'Text at the bottom of each page.'],
      ['--watermark text', 'A diagonal watermark across each page.'],
      ['--opacity 0.15', 'How strong the watermark is, from 0.02 to 1. Default: 0.15.'],
      ['--number-prefix p', 'Text before the running number, such as TG-.'],
      ['--digits 4', 'How many digits the running number has. Default: 4.'],
      ['--start 1', 'The number on the first marked page. Default: 1.'],
      ['--pages 1-5', 'Only these pages. Default: all of them.'],
      ['-o out.pdf | dir', 'The PDF to write, or with several files the folder to write them in.']
    ],
    exits: EXITS_PLAIN
  },
  {
    name: 'pdf sanitize',
    usage: 'pdf sanitize <in.pdf> [--also annotations,forms,outline] [--keep info,attachments,scripts] -o <out.pdf>',
    about: [
      'Removes hidden information and writes a new PDF. With no options it removes the document information and XMP,',
      'attachments, and scripts and actions. The pages and their text stay.'
    ],
    options: [
      ['<in.pdf>', 'The PDF to clean.'],
      ['--also list', 'Remove more: annotations (notes and markup), forms (typed values) and outline (bookmarks).'],
      ['--keep list', 'Keep some of the default removals: info, attachments or scripts.'],
      ['-o out.pdf', 'The PDF to write.']
    ],
    exits: EXITS_PLAIN
  },
  {
    name: 'pdf export-images',
    usage: 'pdf export-images <in.pdf> [--pages 1-3] [--dpi 150] [-o dir]',
    about: ['Saves pages as PNG pictures named "<name> (page N).png". Making them needs a display; on Linux use xvfb-run.'],
    options: [
      ['<in.pdf>', 'The PDF to draw.'],
      ['--pages 1-3', 'Only these pages, such as 1-3,7. Default: all of them.'],
      ['--dpi 150', 'The resolution, from 72 to 300. Default: 150.'],
      ['-o dir', 'The folder for the pictures. Default: beside the PDF.']
    ],
    exits: EXITS_PLAIN
  },
  {
    name: 'mcp',
    usage: 'mcp',
    about: [
      'Runs the stdio bridge that AI apps use to reach LeafWorks. It starts LeafWorks in the background when it is not',
      'running. BaseWorks sets AI apps up for you; use this for an app it does not know.'
    ],
    options: [],
    exits: 'Runs until the AI app closes it.'
  }
]

const TOPIC_BY_NAME = new Map(TOPICS.map((t) => [t.name, t]))

const GENERAL_HELP = [
  'LeafWorks command line',
  '',
  `Usage: ${PROGRAM} <command> [arguments]`,
  '',
  'Commands:',
  '  export <doc.md>       Build a PDF from a document and check it.',
  '  check <file>          Check a document (.md) or a PDF.',
  '  renumber <doc.md>     Renumber paragraphs, tables and references in the file.',
  '  package <doc.md>      Pack a document and everything it uses into a .leafworks file.',
  '  pdf <command>         Work with PDFs: merge, split, pages, text, fill, info, stamp, sanitize or export-images.',
  '  mcp                   Run the stdio bridge that AI apps use to reach LeafWorks.',
  '  help [command]        Show this list, or the help for one command.',
  '  version, --version    Show the version.',
  '',
  'Add --json to export, check and pdf info to get one JSON object instead of text.',
  'Exit codes: 0 when all is well, 1 when problems are found, 2 when the command could not run.'
].join('\n')

/** The help for a command ("export", "pdf merge"), or the list of commands when there is no topic. */
export function helpText(topic?: string): string {
  if (!topic) return GENERAL_HELP
  const t = TOPIC_BY_NAME.get(topic)
  if (!t) return GENERAL_HELP
  const width = Math.max(0, ...t.options.map(([flag]) => flag.length)) + 2
  const lines = [`Usage: ${PROGRAM} ${t.usage}`, '', ...t.about]
  if (t.options.length) lines.push('', ...t.options.map(([flag, text]) => `  ${flag.padEnd(width)}${text}`))
  lines.push('', t.exits)
  return lines.join('\n')
}

/** The usage line of a command, for errors. */
function usageOf(topic: string): string {
  const t = TOPIC_BY_NAME.get(topic)
  return t ? helpText(topic) : GENERAL_HELP
}

// Reading options

interface OptDef {
  /** The name the value is stored under. */
  key: string
  /** For an option that takes a value: what it is, as it reads in "needs ___ after it". */
  takes?: string
  /** The option belongs to the file written before it (pdf merge --pages). */
  perFile?: boolean
}

type OptTable = Record<string, OptDef>

type Opts = Record<string, string | true>

interface Scan {
  files: string[]
  opts: Opts
  /** Options that belong to a file, by the file's place in `files`. */
  fileOpts: Opts[]
}

const HELP_REQUEST = Symbol('help')

/** Splits arguments into files and options. Returns HELP_REQUEST for -h or --help, or an error message. */
function scan(name: string, args: string[], table: OptTable): Scan | typeof HELP_REQUEST | string {
  const files: string[] = []
  const opts: Opts = {}
  const fileOpts: Opts[] = []
  let literal = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (literal || arg === '-' || !arg.startsWith('-')) {
      files.push(arg)
      continue
    }
    if (arg === '--') {
      literal = true
      continue
    }
    if (arg === '-h' || arg === '--help') return HELP_REQUEST
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1
    const flag = eq === -1 ? arg : arg.slice(0, eq)
    const def = table[flag]
    if (!def) return `${name} has no option "${flag}".`
    if (def.perFile && files.length === 0) return `${flag} belongs to the file before it, so write it after a file.`
    const target = def.perFile ? (fileOpts[files.length - 1] ??= {}) : opts
    if (def.key in target) return def.perFile ? `The option ${flag} is given twice for ${files[files.length - 1]}.` : `The option ${flag} is given twice.`
    if (!def.takes) {
      if (eq !== -1) return `The option ${flag} does not take a value.`
      target[def.key] = true
      continue
    }
    let value: string | undefined
    if (eq !== -1) value = arg.slice(eq + 1)
    else if (i + 1 < args.length && !args[i + 1].startsWith('-')) value = args[++i]
    if (value === undefined || value === '') return `${flag} needs ${def.takes} after it.`
    target[def.key] = value
  }
  return { files, opts, fileOpts }
}

const hasExt = (path: string, ext: string): boolean => path.toLowerCase().endsWith(ext)

const OUT_PDF: OptDef = { key: 'out', takes: 'the PDF to write' }
const STYLE: OptDef = { key: 'style', takes: 'a style id' }
const JSON_FLAG: OptDef = { key: 'json' }
const RANGES: OptDef = { key: 'ranges', takes: 'page ranges such as 1-3,4-9' }
const OPS_FILE: OptDef = { key: 'ops', takes: 'the JSON file with the page edits' }
const VALUES_FILE: OptDef = { key: 'values', takes: 'the JSON file with the field values' }
const PAGE_SIZE: OptDef = { key: 'page', takes: 'letter or a4' }
const EXPORT_OPTS: OptTable = {
  '-o': OUT_PDF,
  '--style': STYLE,
  '--page': PAGE_SIZE,
  '--force': { key: 'force' },
  '--json': JSON_FLAG
}
const slot = (key: string, what: string): OptDef => ({ key, takes: what })
const STAMP_OPTS: OptTable = {
  '--header-left': slot('hl', 'the header text'),
  '--header-center': slot('hc', 'the header text'),
  '--header-right': slot('hr', 'the header text'),
  '--footer-left': slot('fl', 'the footer text'),
  '--footer-center': slot('fc', 'the footer text'),
  '--footer-right': slot('fr', 'the footer text'),
  '--watermark': slot('watermark', 'the watermark text'),
  '--opacity': slot('opacity', 'a number from 0.02 to 1'),
  '--number-prefix': slot('prefix', 'the text before the number'),
  '--digits': slot('digits', 'a number of digits'),
  '--start': slot('start', 'the first number'),
  '--pages': slot('pages', 'page numbers such as 1-5'),
  '-o': slot('out', 'a PDF or a folder')
}
const SPLIT_OPTS: OptTable = { '--ranges': RANGES, '-o': { key: 'out', takes: 'a folder' } }
const FILL_OPTS: OptTable = { '--values': VALUES_FILE, '--flatten': { key: 'flatten' }, '-o': OUT_PDF }

/** The one file a command works on, checked for its extension. */
function oneFile(name: string, files: string[], noun: string, ext: string): null | { error: string } {
  if (files.length === 0) return { error: `${name} needs ${noun}.` }
  if (files.length > 1) return { error: `${name} takes one file, but you gave ${files.length}.` }
  if (!hasExt(files[0], ext)) return { error: `${name} needs ${noun}, but "${files[0]}" is not one.` }
  return null
}

type Parser = (args: string[]) => Command | string | typeof HELP_REQUEST

/** Reads the arguments of one command. `build` gets the files and options once they scan cleanly. */
function reader(name: string, table: OptTable, build: (files: string[], opts: Opts, fileOpts: Opts[]) => Command | string): Parser {
  return (args) => {
    const s = scan(name, args, table)
    return s === HELP_REQUEST || typeof s === 'string' ? s : build(s.files, s.opts, s.fileOpts)
  }
}

/** The file a command works on, as its path, or the error message. */
function pick(name: string, files: string[], noun: string, ext: string): { path: string } | { error: string } {
  const problem = oneFile(name, files, noun, ext)
  return problem === null ? { path: files[0] } : problem
}

function required(name: string, opts: Opts, flag: string, key: string, what: string): string | { error: string } {
  const v = opts[key]
  return typeof v === 'string' ? v : { error: `${name} needs ${flag} followed by ${what}.` }
}

const isError = (v: unknown): v is { error: string } => typeof v === 'object' && v !== null && 'error' in v

function outWithExt(name: string, opts: Opts, ext: string, what: string): string | { error: string } {
  const out = required(name, opts, '-o', 'out', what)
  if (isError(out)) return out
  return hasExt(out, ext) ? out : { error: `${name} writes ${what}; "${out}" does not end in ${ext}.` }
}

const PARSERS: Record<string, Parser> = {
  export: reader('export', EXPORT_OPTS, (files, opts) => {
    const doc = pick('export', files, 'a .md document', '.md')
    if (isError(doc)) return doc.error
    const page = typeof opts.page === 'string' ? opts.page.toLowerCase() : undefined
    if (page !== undefined && page !== 'letter' && page !== 'a4') return `--page must be letter or a4, not "${opts.page}".`
    if (typeof opts.out === 'string' && !hasExt(opts.out, '.pdf')) {
      return `export writes a PDF; "${opts.out}" does not end in .pdf.`
    }
    return {
      command: 'export',
      doc: doc.path,
      ...(typeof opts.out === 'string' ? { out: opts.out } : {}),
      ...(typeof opts.style === 'string' ? { style: opts.style } : {}),
      ...(page ? { page } : {}),
      force: opts.force === true,
      json: opts.json === true
    }
  }),

  check: reader('check', { '--style': STYLE, '--json': JSON_FLAG }, (files, opts) => {
    if (files.length === 1 && !hasExt(files[0], '.md') && !hasExt(files[0], '.pdf')) {
      return `check needs a .md document or a .pdf file, but "${files[0]}" is neither.`
    }
    const file = pick('check', files, 'a .md document or a .pdf file', '')
    if (isError(file)) return file.error
    return {
      command: 'check',
      file: file.path,
      kind: hasExt(file.path, '.pdf') ? 'pdf' : 'md',
      ...(typeof opts.style === 'string' ? { style: opts.style } : {}),
      json: opts.json === true
    }
  }),

  renumber: reader('renumber', { '--dry-run': { key: 'dryRun' } }, (files, opts) => {
    const doc = pick('renumber', files, 'a .md document', '.md')
    return isError(doc) ? doc.error : { command: 'renumber', doc: doc.path, dryRun: opts.dryRun === true }
  }),

  package: reader('package', { '-o': { key: 'out', takes: 'the .leafworks file to write' } }, (files, opts) => {
    const doc = pick('package', files, 'a .md document', '.md')
    if (isError(doc)) return doc.error
    const out = outWithExt('package', opts, '.leafworks', 'a .leafworks package')
    return isError(out) ? out.error : { command: 'package', doc: doc.path, out }
  }),

  'pdf merge': reader('pdf merge', { '-o': OUT_PDF, '--pages': { key: 'pages', takes: 'page numbers such as 1-3,7', perFile: true }, '--no-outlines': { key: 'noOutlines' } }, (files, opts, fileOpts) => {
    // One PDF with --pages is how "extract these pages" is written (the PDF page's Copy command).
    if (files.length < 2 && !(files.length === 1 && fileOpts[0]?.pages !== undefined)) {
      return 'pdf merge needs at least two PDFs to join, or one PDF with --pages to take pages from.'
    }
    const notPdf = files.find((f) => !hasExt(f, '.pdf'))
    if (notPdf !== undefined) return `pdf merge joins PDFs, but "${notPdf}" is not one.`
    const inputs: { path: string; pages?: string }[] = []
    for (let i = 0; i < files.length; i++) {
      const text = fileOpts[i]?.pages
      if (typeof text !== 'string') {
        inputs.push({ path: files[i] })
        continue
      }
      const pages = parsePageList(text)
      if (!pages) return `--pages for ${files[i]} must list pages like 1-3,7, but "${text}" does not.`
      inputs.push({ path: files[i], pages: pages.join(',') })
    }
    const out = outWithExt('pdf merge', opts, '.pdf', 'a PDF')
    return isError(out) ? out.error : { command: 'pdf merge', inputs, outlines: opts.noOutlines !== true, out }
  }),

  'pdf split': reader('pdf split', SPLIT_OPTS, (files, opts) => {
    const input = pick('pdf split', files, 'a PDF', '.pdf')
    if (isError(input)) return input.error
    const text = required('pdf split', opts, '--ranges', 'ranges', 'page ranges such as 1-3,4-9')
    if (isError(text)) return text.error
    const ranges = parsePageList(text)
    if (!ranges) return `--ranges must list pages like 1-3,4-9, but "${text}" does not.`
    return { command: 'pdf split', input: input.path, ranges, ...(typeof opts.out === 'string' ? { outDir: opts.out } : {}) }
  }),

  'pdf pages': reader('pdf pages', { '--ops': OPS_FILE, '-o': OUT_PDF }, (files, opts) => {
    const input = pick('pdf pages', files, 'a PDF', '.pdf')
    if (isError(input)) return input.error
    const ops = required('pdf pages', opts, '--ops', 'ops', 'the JSON file with the page edits')
    if (isError(ops)) return ops.error
    const out = outWithExt('pdf pages', opts, '.pdf', 'a PDF')
    return isError(out) ? out.error : { command: 'pdf pages', input: input.path, ops, out }
  }),

  'pdf text': reader('pdf text', { '--pages': { key: 'pages', takes: 'page numbers such as 1-5' } }, (files, opts) => {
    const input = pick('pdf text', files, 'a PDF', '.pdf')
    if (isError(input)) return input.error
    if (typeof opts.pages !== 'string') return { command: 'pdf text', input: input.path }
    const pages = parsePageList(opts.pages)
    if (!pages) return `--pages must list pages like 1-5 or 1-3,7, but "${opts.pages}" does not.`
    return { command: 'pdf text', input: input.path, pages: pages.join(',') }
  }),

  'pdf fill': reader('pdf fill', FILL_OPTS, (files, opts) => {
    const input = pick('pdf fill', files, 'a PDF', '.pdf')
    if (isError(input)) return input.error
    const values = required('pdf fill', opts, '--values', 'values', 'the JSON file with the field values')
    if (isError(values)) return values.error
    const out = outWithExt('pdf fill', opts, '.pdf', 'a PDF')
    return isError(out) ? out.error : { command: 'pdf fill', input: input.path, values, flatten: opts.flatten === true, out }
  }),

  'pdf info': reader('pdf info', { '--json': JSON_FLAG }, (files, opts) => {
    const input = pick('pdf info', files, 'a PDF', '.pdf')
    return isError(input) ? input.error : { command: 'pdf info', input: input.path, json: opts.json === true }
  }),

  'pdf stamp': reader('pdf stamp', STAMP_OPTS, (files, opts) => {
    if (files.length === 0) return 'pdf stamp needs at least one PDF.'
    const notPdf = files.find((f) => !hasExt(f, '.pdf'))
    if (notPdf !== undefined) return `pdf stamp marks PDFs, but "${notPdf}" is not one.`
    const text = (key: string): string | undefined => (typeof opts[key] === 'string' ? (opts[key] as string) : undefined)
    const slots = (l: string, c: string, r: string): { left?: string; center?: string; right?: string } | undefined => {
      const s = { ...(text(l) ? { left: text(l) } : {}), ...(text(c) ? { center: text(c) } : {}), ...(text(r) ? { right: text(r) } : {}) }
      return Object.keys(s).length ? s : undefined
    }
    const header = slots('hl', 'hc', 'hr')
    const footer = slots('fl', 'fc', 'fr')
    const watermark = text('watermark')
    if (!header && !footer && !watermark) return 'pdf stamp needs something to draw: a header (--header-center), a footer (--footer-center) or a --watermark.'
    if (text('opacity') !== undefined && !watermark) return '--opacity belongs to --watermark, which is not given.'
    const opacity = text('opacity') === undefined ? undefined : Number(text('opacity'))
    if (opacity !== undefined && !(opacity >= 0.02 && opacity <= 1)) return `--opacity must be a number from 0.02 to 1, not "${text('opacity')}".`
    const whole = (key: string, flag: string, min: number, max: number): number | undefined | string => {
      const v = text(key)
      if (v === undefined) return undefined
      const n = Number(v)
      return /^\d+$/.test(v) && n >= min && n <= max ? n : `${flag} must be a whole number from ${min} to ${max}, not "${v}".`
    }
    const digits = whole('digits', '--digits', 1, 12)
    if (typeof digits === 'string') return digits
    const start = whole('start', '--start', 0, 999999999)
    if (typeof start === 'string') return start
    const prefix = text('prefix')
    const pagesText = text('pages')
    const pages = pagesText === undefined ? undefined : parsePageList(pagesText)
    if (pagesText !== undefined && !pages) return `--pages must list pages like 1-5 or 1-3,7, but "${pagesText}" does not.`
    const out = required('pdf stamp', opts, '-o', 'out', files.length > 1 ? 'a folder for the new PDFs' : 'the PDF to write')
    if (isError(out)) return out.error
    if (files.length > 1 && hasExt(out, '.pdf')) return `pdf stamp with several files writes into a folder, but "${out}" ends in .pdf.`
    if (files.length === 1 && !hasExt(out, '.pdf')) return `pdf stamp writes a PDF; "${out}" does not end in .pdf.`
    const marks: PageMarks = {
      ...(header ? { header } : {}),
      ...(footer ? { footer } : {}),
      ...(watermark ? { watermark: { text: watermark, ...(opacity !== undefined ? { opacity } : {}) } } : {}),
      ...(prefix !== undefined || digits !== undefined || start !== undefined
        ? { numbering: { ...(prefix !== undefined ? { prefix } : {}), ...(digits !== undefined ? { digits } : {}), ...(start !== undefined ? { start } : {}) } }
        : {}),
      ...(pages ? { pages: pages.join(',') } : {})
    }
    return { command: 'pdf stamp', inputs: files, marks, out }
  }),

  'pdf sanitize': reader('pdf sanitize', { '--also': { key: 'also', takes: 'a list such as annotations,forms' }, '--keep': { key: 'keep', takes: 'a list such as info,scripts' }, '-o': OUT_PDF }, (files, opts) => {
    const input = pick('pdf sanitize', files, 'a PDF', '.pdf')
    if (isError(input)) return input.error
    const list = (key: string, flag: string, allowed: readonly string[]): string[] | string => {
      const v = opts[key]
      if (typeof v !== 'string') return []
      const names = v.split(',').map((n) => n.trim().toLowerCase()).filter(Boolean)
      const bad = names.find((n) => !allowed.includes(n))
      return bad === undefined ? names : `${flag} takes ${allowed.join(', ')}; "${bad}" is not one of them.`
    }
    const also = list('also', '--also', ['annotations', 'forms', 'outline'])
    if (typeof also === 'string') return also
    const keep = list('keep', '--keep', ['info', 'attachments', 'scripts'])
    if (typeof keep === 'string') return keep
    const out = outWithExt('pdf sanitize', opts, '.pdf', 'a PDF')
    if (isError(out)) return out.error
    return {
      command: 'pdf sanitize',
      input: input.path,
      options: {
        info: !keep.includes('info'),
        attachments: !keep.includes('attachments'),
        scripts: !keep.includes('scripts'),
        annotations: also.includes('annotations'),
        forms: also.includes('forms'),
        outline: also.includes('outline')
      },
      out
    }
  }),

  'pdf export-images': reader(
    'pdf export-images',
    { '--pages': { key: 'pages', takes: 'page numbers such as 1-3' }, '--dpi': { key: 'dpi', takes: 'a resolution from 72 to 300' }, '-o': { key: 'out', takes: 'a folder' } },
    (files, opts) => {
      const input = pick('pdf export-images', files, 'a PDF', '.pdf')
      if (isError(input)) return input.error
      const pages = typeof opts.pages === 'string' ? parsePageList(opts.pages) : undefined
      if (typeof opts.pages === 'string' && !pages) return `--pages must list pages like 1-3 or 1-3,7, but "${opts.pages}" does not.`
      const dpiText = typeof opts.dpi === 'string' ? opts.dpi : '150'
      const dpi = Number(dpiText)
      if (!/^\d+$/.test(dpiText) || dpi < 72 || dpi > 300) return `--dpi must be a whole number from 72 to 300, not "${dpiText}".`
      return {
        command: 'pdf export-images',
        input: input.path,
        ...(pages ? { pages: pages.join(',') } : {}),
        dpi,
        ...(typeof opts.out === 'string' ? { outDir: opts.out } : {})
      }
    }
  ),

  mcp: reader('mcp', {}, (files) => (files.length ? 'mcp takes no arguments.' : { command: 'mcp' }))
}

const PDF_COMMANDS = ['merge', 'split', 'pages', 'text', 'fill', 'info', 'stamp', 'sanitize', 'export-images']

function fail(message: string, topic?: string): UsageError {
  return { ok: false, message, usage: usageOf(topic ?? '') }
}

/** `help`, `help export`, `help pdf merge`. */
function parseHelp(rest: string[]): ParseResult {
  if (rest.length === 0) return { ok: true, command: { command: 'help' } }
  const topic = rest.join(' ')
  if (TOPIC_BY_NAME.has(topic)) return { ok: true, command: { command: 'help', topic } }
  return fail(`There is no command "${topic}" to give help for.`)
}

/**
 * Reads the command line (the arguments after the program) into a command, or says what is wrong with it. The
 * app and Electron switches (--background, --user-data-dir, ...) are ignored.
 */
export function parseCommandLine(argv: string[]): ParseResult {
  const args = withoutAppSwitches(argv)
  const [first, ...rest] = args
  if (first === undefined) return fail('Give a command to run.')
  if (first === '--version' || first === 'version') {
    return rest.length ? fail(`${first} takes no other arguments.`) : { ok: true, command: { command: 'version' } }
  }
  if (first === '--help' || first === '-h' || first === 'help') return parseHelp(first === 'help' ? rest : [])

  let name = first
  let tail = rest
  if (first === 'pdf') {
    const [sub, ...after] = rest
    if (sub === undefined) return fail(`pdf needs a command: ${PDF_COMMANDS.join(', ')}.`, 'pdf')
    if (sub === '-h' || sub === '--help') return { ok: true, command: { command: 'help', topic: 'pdf' } }
    if (!PDF_COMMANDS.includes(sub)) return fail(`pdf has no command "${sub}"; use ${PDF_COMMANDS.join(', ')}.`, 'pdf')
    name = `pdf ${sub}`
    tail = after
  }
  const parser = PARSERS[name]
  if (!parser) return fail(`"${first}" is not a command. Run ${PROGRAM} help to see the commands.`)

  const parsed = parser(tail)
  if (parsed === HELP_REQUEST) return { ok: true, command: { command: 'help', topic: name } }
  if (typeof parsed === 'string') return fail(parsed, name)
  return { ok: true, command: parsed }
}
