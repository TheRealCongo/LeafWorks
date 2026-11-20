// The shapes of a writing kit (docs/spec/kits.md). Pure: main reads a kit's files into a `KitFiles` map, `loadKit`
// (load.ts) checks them and returns a `Kit`, and `assemble` (assemble.ts) makes a document from a kit and the answers.

/** The kinds of part a question can have. */
export const PART_KINDS = ['line', 'text', 'paragraphs', 'pick'] as const
export type PartKind = (typeof PART_KINDS)[number]

/** How the items of a `paragraphs` part are numbered. */
export const NUMBER_MODES = ['tg', 'list', 'none'] as const
export type NumberMode = (typeof NUMBER_MODES)[number]

/** Where a finished document shows how a part is written: the text under `heading` in `file`. */
export interface PartExample {
  /** Relative to the kit folder, with forward slashes: `examples/EXCO TG 1 Reporting Contact.md`. */
  file: string
  heading: string
}

export interface KitPart {
  /** The part's `{{placeholder}}` name in the template, and the key of its answer. */
  id: string
  question: string
  help?: string
  kind: PartKind
  /** For `paragraphs`: how the items are numbered. `none` when the kit file doesn't say. */
  number?: NumberMode
  /** For `pick`: the key of the list in `Kit.lists`. */
  list?: string
  example?: PartExample
  /** An empty answer removes the placeholder's line instead of leaving `[<question>]`. */
  optional: boolean
}

export interface KitType {
  id: string
  label: string
  /** Only for listing: Doctrine, S3, Memo. */
  group: string
  /** Path of the template, relative to the kit folder. */
  template: string
  /** Paths of finished documents of this type, relative to the kit folder. */
  examples: string[]
  parts: KitPart[]
}

/** A kit's files by path relative to the kit folder (forward slashes), as text. */
export type KitFiles = Readonly<Record<string, string>>

export interface Kit {
  id: string
  unit: { name: string; short: string }
  lists: Record<string, string[]>
  types: KitType[]
  /** Every text file in the kit folder (templates, examples, terms.json), by relative path. */
  files: Record<string, string>
}

/** What the member typed, by part id: a string for `line`, `text` and `pick`; the items for `paragraphs`. */
export type Answers = Record<string, string | string[] | undefined>

/** One thing wrong with a kit, with the file and the field it is in. */
export interface KitProblem {
  file: string
  field: string
  message: string
}

/** A kit that can't be used. `message` is plain words naming the first problem; `problems` has every one. */
export class KitError extends Error {
  constructor(
    readonly folder: string,
    readonly problems: KitProblem[]
  ) {
    super(kitMessage(folder, problems))
    this.name = 'KitError'
  }
}

/** `kit.json, types[0].parts[1].kind: must be line, text, paragraphs or pick, not "lines"` (a message has no full stop). */
export function describeProblem(p: KitProblem): string {
  return `${p.file}, ${p.field}: ${p.message}`
}

function kitMessage(folder: string, problems: KitProblem[]): string {
  const first = problems[0]
  const more = problems.length > 1 ? ` (and ${problems.length - 1} more)` : ''
  return `Couldn't use the kit ${folder}. ${describeProblem(first)}${more}. Fix that and open the Library again.`
}
