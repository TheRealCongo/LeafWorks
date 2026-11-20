// Ported from RoadWorks src/renderer/features/export/exporters.ts (2.2.5).
//
// pdf-lib's standard fonts only encode WinAnsi. Text drawn with them goes through pdfSafe first.

/** Anything WinAnsi can't show becomes '?'. */
export function pdfSafe(s: string): string {
  return s.replace(/[^\x20-\x7E\xA0-\xFF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u20AC]/g, '?')
}

/** Splits text into lines no wider than maxWidth at the given size. */
export function wrapText(text: string, maxWidth: number, width: (s: string) => number): string[] {
  const lines: string[] = []
  for (const para of text.split('\n')) {
    let line = ''
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? line + ' ' + word : word
      if (width(next) <= maxWidth) {
        line = next
        continue
      }
      if (line) lines.push(line)
      // A single word wider than the line: hard-break it.
      let w = word
      while (width(w) > maxWidth && w.length > 1) {
        let cut = w.length - 1
        while (cut > 1 && width(w.slice(0, cut)) > maxWidth) cut--
        lines.push(w.slice(0, cut))
        w = w.slice(cut)
      }
      line = w
    }
    lines.push(line)
  }
  return lines
}
