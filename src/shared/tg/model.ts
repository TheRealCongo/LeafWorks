// The PressDoc model. The types marked "spec" are copied from docs/spec/files.md as written; the fields marked
// "addition" are additions the spec allows ("Additions are fine").

// ---------------------------------------------------------------- spec

export type Mark = 'bold' | 'italic'
/** A run of inline text. `href` makes it a link (http/https only). */
export interface Run { text: string; marks?: Mark[]; href?: string }
export type Inline = Run[]

export interface MetaEntry { key: string; value: string }

/** A table or figure caption. `number` is derived ("I-1", "3-2"); null when the caption has no number. */
export interface Caption { number: string | null; text: Inline }

interface Base {
  /** Stable for the life of the open document. Not saved in the .md. `newId()` from src/shared/ids.ts. */
  id: string
  /** Exact source text this block came from, its internal line breaks included. Absent on new blocks. */
  src?: string
  /** contentKey(block) when it was parsed. If it still matches, the serializer writes `src`. */
  srcKey?: string
  /** Blank lines after this block in the source. */
  gapAfter?: number
  /**
   * Addition. The exact text between this block's `src` and the next block's `src`: the line break that ends
   * this block and the blank lines after it, whitespace and CR included. `gapAfter` counts the blank lines in
   * it. Absent on the last block of the file (that text is `PressDoc.tail`) and on new blocks.
   */
  gapSrc?: string
  /**
   * Addition. References in this block (in map form: "1-23", "Table 2-1", "Chapter 4") whose target was deleted
   * or renumbered away while another block took the label. They are never rewritten, and preflight reports
   * them as `broken-reference` until the text changes. Never saved in the .md.
   */
  danglingRefs?: string[]
}

export type Block = Base & (
  | { type: 'front'; which: 'Preface' | 'Introduction' }
  | { type: 'part'; kind: 'chapter' | 'appendix'; num: string; title: string; header: string }   // num derived: "3" | "B"
  | { type: 'band'; section: boolean; numeral: string | null; title: Inline }                    // "Section IV - Title" when section
  | { type: 'subhead'; text: Inline }
  | { type: 'para'; numbered: boolean; label: string | null; text: Inline }                      // label derived: "1-23"; text excludes it
  | { type: 'note'; text: Inline }
  | { type: 'bullet'; level: 1 | 2; text: Inline }
  | { type: 'table'; widths: number[] | null; rows: Inline[][]; caption: Caption | null }         // rows[0] is the header
  | { type: 'figure'; path: string; width: number; caption: Caption }
  | { type: 'pagebreak' }
  | { type: 'comment'; text: string }
  | { type: 'raw'; text: string }
)

export interface PressDoc {
  version: 1
  /** Absolute path, or null for an unsaved document. */
  path: string | null
  eol: '\n' | '\r\n'
  bom: boolean
  finalNewline: boolean
  meta: MetaEntry[]
  /** Exact front-matter text, `---` lines included; null when there is none. */
  metaSrc: string | null
  /** The meta as parsed, to tell whether metaSrc can be written back as-is. */
  metaKey?: string
  blocks: Block[]
  /**
   * Addition. The exact text between the front matter (or the start of the file) and the first block. With
   * front matter it starts with the line break that ends the closing `---`.
   */
  lead?: string
  /** Addition. The exact text after the last block: its line break, any trailing blank lines. */
  tail?: string
}

// ---------------------------------------------------------------- helpers

export type BlockType = Block['type']
export type BlockOf<T extends BlockType> = Extract<Block, { type: T }>

/** An empty unsaved document. */
export function emptyDoc(eol: '\n' | '\r\n' = '\n'): PressDoc {
  return { version: 1, path: null, eol, bom: false, finalNewline: true, meta: [], metaSrc: null, blocks: [] }
}

/** The value of a front-matter key (the last entry wins, as in build_guide.py), or undefined. */
export function getMeta(doc: PressDoc, key: string): string | undefined {
  let v: string | undefined
  for (const e of doc.meta) if (e.key === key) v = e.value
  return v
}
