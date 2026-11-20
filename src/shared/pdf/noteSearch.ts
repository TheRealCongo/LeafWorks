// Find in notes ("Include notes", #60): the text people wrote in notes, free text and comments, searched with the same
// options as the page text. pdf.js's Find reads page text only, so Press looks through the notes itself.

export interface SearchableNote {
  page: number
  text: string
}

export interface NoteHit {
  page: number
  /** How many times the query occurs in this note. */
  count: number
  /** The text around the first occurrence. */
  context: string
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The notes that contain `query`, one hit per note, in the order given. Spaces in the query match any run of
 * whitespace. With `wholeWord` the match can't touch a letter or digit on either side.
 */
export function searchNotes(notes: SearchableNote[], query: string, opts: { matchCase?: boolean; wholeWord?: boolean } = {}): NoteHit[] {
  const q = query.trim().replace(/\s+/g, ' ')
  if (!q) return []
  const body = escapeRe(q).replace(/ /g, '\\s+')
  const re = new RegExp(opts.wholeWord ? `(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])` : body, `gu${opts.matchCase ? '' : 'i'}`)
  const out: NoteHit[] = []
  for (const n of notes) {
    const flat = n.text.replace(/\s+/g, ' ')
    const found = [...flat.matchAll(re)]
    if (found.length === 0) continue
    const at = found[0].index ?? 0
    const len = found[0][0].length
    out.push({ page: n.page, count: found.length, context: `${flat.slice(Math.max(0, at - 24), at)}${flat.slice(at, at + len)}${flat.slice(at + len, at + len + 36)}` })
  }
  return out
}
