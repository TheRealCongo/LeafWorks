// The counts the WORDS readout shows: words, characters, numbered paragraphs, tables and figures. Pure: it reads a
// PressDoc and changes nothing. What counts as text is what a reader sees: labels and numbers are not typed text, so
// they are not counted.
import type { Inline } from './tg/model'
import type { PressDoc } from './tg/model'
import { plainText } from './tg/inline'

export interface DocCounts {
  words: number
  /** Characters with spaces. */
  characters: number
  /** Numbered paragraphs. */
  paragraphs: number
  tables: number
  figures: number
}

/** Runs of non-space characters. */
export function wordsIn(s: string): number {
  const m = s.match(/\S+/g)
  return m ? m.length : 0
}

/** The texts of a block that a reader sees, one entry per field. */
function texts(b: PressDoc['blocks'][number]): string[] {
  const t = (i: Inline): string => plainText(i)
  switch (b.type) {
    case 'para':
    case 'note':
    case 'bullet':
    case 'subhead':
      return [t(b.text)]
    case 'band':
      return [t(b.title)]
    case 'part':
      return [b.title]
    case 'table':
      return [...b.rows.flatMap((r) => r.map(t)), ...(b.caption ? [t(b.caption.text)] : [])]
    case 'figure':
      return [t(b.caption.text)]
    default:
      return []
  }
}

export function docCounts(doc: PressDoc): DocCounts {
  const c: DocCounts = { words: 0, characters: 0, paragraphs: 0, tables: 0, figures: 0 }
  for (const b of doc.blocks) {
    if (b.type === 'para' && b.numbered) c.paragraphs++
    else if (b.type === 'table') c.tables++
    else if (b.type === 'figure') c.figures++
    for (const s of texts(b)) {
      c.words += wordsIn(s)
      c.characters += s.length
    }
  }
  return c
}
