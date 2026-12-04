// Finding words in the text of pages (Search many PDFs). Pure: the caller reads each page's text.

export interface TextHit {
  /** From 1. */
  page: number
  /** The words round the hit, with the hit at `from`..`to` inside it. */
  snippet: string
  from: number
  to: number
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Every place `query` is on the pages, with some words either side. */
export function searchPages(pages: string[], query: string, opts: { matchCase?: boolean; wholeWords?: boolean; around?: number } = {}): TextHit[] {
  const q = query.trim().replace(/\s+/g, ' ')
  if (!q) return []
  const pattern = escape(q).replace(/ /g, '\\s+')
  const re = new RegExp(opts.wholeWords ? `(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])` : pattern, opts.matchCase ? 'gu' : 'giu')
  const around = opts.around ?? 40
  const hits: TextHit[] = []
  pages.forEach((raw, i) => {
    const text = raw.replace(/\s+/g, ' ')
    for (const m of text.matchAll(re)) {
      const start = Math.max(0, m.index - around)
      const end = Math.min(text.length, m.index + m[0].length + around)
      const pre = start > 0 ? '...' : ''
      const body = text.slice(start, end)
      const lead = body.length - body.trimStart().length
      const from = pre.length + m.index - start - lead
      hits.push({ page: i + 1, snippet: `${pre}${body.trim()}${end < text.length ? '...' : ''}`, from, to: from + m[0].length })
    }
  })
  return hits
}
