// Block-level three-way merge, for "Changed on disk": base = the text as last loaded or saved,
// ours = the editor's text, theirs = the file on disk. A block is a TG block with the blank lines after it, so two
// people editing different paragraphs merge cleanly and edits to the same paragraph show up as a conflict.
import { diff3Merge } from 'node-diff3'
import { parseTg } from './tg/parse'

export type MergePart = { ok: string } | { conflict: { ours: string; base: string; theirs: string } }

export interface MergeResult {
  /** True when there is no conflict: `mergedText` gives the text. */
  clean: boolean
  /** In file order. Joining the `ok` parts and the chosen side of each conflict makes the merged text. */
  parts: MergePart[]
}

export type MergePick = 'ours' | 'theirs' | 'both'

/**
 * Cuts a document into chunks that join back to exactly `src`. Chunk 0 is the front matter (with a leading BOM and
 * the blank lines after it) when there is one. Every other chunk runs from a block's first source line up to the
 * next block's first line, so the blank lines after a block belong to it.
 */
export function splitBlocks(src: string): string[] {
  if (src === '') return []
  const doc = parseTg(src)
  const head = (doc.bom ? '\uFEFF' : '') + (doc.metaSrc ?? '') + (doc.lead ?? '')
  const last = doc.blocks.length - 1
  const chunks = doc.blocks.map((b, i) => (b.src ?? '') + (i < last ? (b.gapSrc ?? '') : (doc.tail ?? '')))
  // Without front matter, a BOM or blank lines before the first block belong to that block.
  if (doc.metaSrc !== null || chunks.length === 0) chunks.unshift(head)
  else chunks[0] = head + chunks[0]
  // The parser keeps every character, so this holds; if it ever did not, one chunk is safer than losing text.
  return chunks.join('') === src ? chunks : [src]
}

/**
 * Merges `ours` and `theirs`, which both come from `base`. A block changed on one side only is taken from that
 * side; the same change on both sides counts once; a block changed differently on both sides is a conflict. Like
 * git, changes in neighbouring blocks, or an insert next to a changed block, also conflict.
 */
export function mergeTg(base: string, ours: string, theirs: string): MergeResult {
  const regions = diff3Merge(splitBlocks(ours), splitBlocks(base), splitBlocks(theirs), { excludeFalseConflicts: true })
  const parts: MergePart[] = regions.map((r) =>
    r.conflict
      ? { conflict: { ours: r.conflict.a.join(''), base: r.conflict.o.join(''), theirs: r.conflict.b.join('') } }
      : { ok: (r.ok ?? []).join('') }
  )
  return { clean: !parts.some((p) => 'conflict' in p), parts }
}

/** Ours then theirs. A last block without a line break would run into the next one, so one is added. */
function both(ours: string, theirs: string): string {
  if (!ours || !theirs || ours.endsWith('\n')) return ours + theirs
  return ours + (ours.includes('\r\n') || theirs.includes('\r\n') ? '\r\n' : '\n') + theirs
}

/** The merged text with one pick for each conflict, in order. */
export function resolveMerge(r: MergeResult, picks: MergePick[]): string {
  const conflicts = r.parts.filter((p) => 'conflict' in p).length
  if (picks.length !== conflicts) {
    throw new Error(`Choose ours, theirs or both for each conflict: ${conflicts} to settle, ${picks.length} chosen.`)
  }
  let n = 0
  return r.parts
    .map((p) => {
      if ('ok' in p) return p.ok
      const pick = picks[n++]
      if (pick === 'ours') return p.conflict.ours
      if (pick === 'theirs') return p.conflict.theirs
      return both(p.conflict.ours, p.conflict.theirs)
    })
    .join('')
}

/** The merged text, or null when there are conflicts to settle first. */
export function mergedText(r: MergeResult): string | null {
  return r.clean ? resolveMerge(r, []) : null
}
