// Text for the speech engine (Read aloud).

/** Splits text into pieces the speech engine reads in one go (long ones can stop early), at sentence ends where it can. */
export function speechChunks(text: string, max = 220): string[] {
  const out: string[] = []
  let cur = ''
  for (const part of text.match(/[^.!?;:]+[.!?;:]*\s*/g) ?? []) {
    const words = part.length > max ? part.split(/(?<=\s)/) : [part]
    for (const w of words) {
      if (cur && (cur + w).length > max) {
        out.push(cur.trim())
        cur = ''
      }
      cur += w
    }
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}
