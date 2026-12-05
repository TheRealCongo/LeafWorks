/**
 * PressDoc <-> ProseMirror. The editor never parses Markdown itself: documents come in as PressDocs (parseTg) and
 * go back out as PressDocs (serializeTg writes the file).
 *
 * - docToPm(doc, schema): one top-level node per block, with the block's id and derived numbers as attributes.
 * - pmToDoc(pm, base, keep): the blocks back, and the front matter from the document's `meta` attribute. The other
 *   document-level fields (line endings, the front matter's source text...) come from `base`; each block's source
 *   fields (src, srcKey, gapAfter, gapSrc, danglingRefs) come from `keep`, by id, so blocks nobody changed are written
 *   back byte for byte.
 *
 * Conversions are cached per ProseMirror node: unchanged top-level nodes keep their identity across
 * transactions, so typing converts only the block being typed in.
 */
import type { Mark as PmMark, Node as PmNode, Schema } from '@tiptap/pm/model'
import type { Block, Caption, Inline, Mark, MetaEntry, PressDoc, Run } from '@shared/tg/model'
import { normalizeInline } from '@shared/tg/inline'
import { newId } from '@shared/ids'
import { NODE } from './schema'

/** Source fields kept per block id across edits, undo and redo. */
export type SourceFields = Pick<Block, 'src' | 'srcKey' | 'gapAfter' | 'gapSrc' | 'danglingRefs'>
export type KeepMap = Map<string, SourceFields>

/** Records the source fields of every block in `doc` (new blocks have none). */
export function rememberSources(doc: PressDoc, keep: KeepMap = new Map()): KeepMap {
  for (const b of doc.blocks) {
    if (b.src === undefined && b.srcKey === undefined && b.gapSrc === undefined && b.danglingRefs === undefined) continue
    keep.set(b.id, { src: b.src, srcKey: b.srcKey, gapAfter: b.gapAfter, gapSrc: b.gapSrc, danglingRefs: b.danglingRefs })
  }
  return keep
}

// ---------------------------------------------------------------- inline

export function inlineToPm(schema: Schema, i: Inline): PmNode[] {
  const out: PmNode[] = []
  for (const r of normalizeInline(i)) {
    if (!r.text) continue
    const marks: PmMark[] = []
    if (r.marks?.includes('bold')) marks.push(schema.marks.bold.create())
    if (r.marks?.includes('italic')) marks.push(schema.marks.italic.create())
    if (r.href) marks.push(schema.marks.link.create({ href: r.href }))
    out.push(schema.text(r.text, marks))
  }
  return out
}

export function pmToInline(node: PmNode): Inline {
  const runs: Run[] = []
  node.forEach((child) => {
    if (!child.isText || !child.text) return
    const marks: Mark[] = []
    let href: string | undefined
    for (const m of child.marks) {
      if (m.type.name === 'bold') marks.push('bold')
      else if (m.type.name === 'italic') marks.push('italic')
      else if (m.type.name === 'link' && typeof m.attrs.href === 'string') href = m.attrs.href
    }
    const run: Run = { text: child.text }
    if (marks.length) run.marks = marks
    if (href) run.href = href
    runs.push(run)
  })
  return normalizeInline(runs)
}

const plainNodes = (schema: Schema, s: string): PmNode[] => (s ? [schema.text(s)] : [])

// ---------------------------------------------------------------- blocks to nodes

export function blockToPm(schema: Schema, b: Block): PmNode {
  const n = schema.nodes
  switch (b.type) {
    case 'front': return n[NODE.front].create({ id: b.id, which: b.which })
    case 'part': return n[NODE.part].create({ id: b.id, kind: b.kind, num: b.num, header: b.header }, plainNodes(schema, b.title))
    case 'band': return n[NODE.band].create({ id: b.id, section: b.section, numeral: b.numeral }, inlineToPm(schema, b.title))
    case 'subhead': return n[NODE.subhead].create({ id: b.id }, inlineToPm(schema, b.text))
    case 'para': return n[NODE.para].create({ id: b.id, numbered: b.numbered, label: b.label }, inlineToPm(schema, b.text))
    case 'note': return n[NODE.note].create({ id: b.id }, inlineToPm(schema, b.text))
    case 'bullet': return n[NODE.bullet].create({ id: b.id, level: b.level }, inlineToPm(schema, b.text))
    case 'table': {
      const rows = b.rows.map((row) => n.tgRow.create(null, row.map((cell) => n.tgCell.create(null, inlineToPm(schema, cell)))))
      const content = b.caption ? [...rows, n.tgTableCaption.create({ number: b.caption.number }, inlineToPm(schema, b.caption.text))] : rows
      return n[NODE.table].create({ id: b.id, widths: b.widths }, content)
    }
    case 'figure':
      return n[NODE.figure].create(
        { id: b.id, path: b.path, width: b.width, number: b.caption.number },
        n.tgFigCaption.create({ number: b.caption.number }, inlineToPm(schema, b.caption.text))
      )
    case 'pagebreak': return n[NODE.pagebreak].create({ id: b.id })
    case 'comment': return n[NODE.comment].create({ id: b.id }, plainNodes(schema, b.text))
    case 'raw': return n[NODE.raw].create({ id: b.id }, plainNodes(schema, b.text))
  }
}

export function docToPm(doc: PressDoc, schema: Schema): PmNode {
  const blocks = doc.blocks.length ? doc.blocks.map((b) => blockToPm(schema, b)) : [blockToPm(schema, { id: newId('b_'), type: 'para', numbered: false, label: null, text: [] })]
  return schema.topNodeType.create({ meta: doc.meta }, blocks)
}

/** The front matter the editor's document holds (its `meta` attribute). */
export function metaOf(pm: PmNode): MetaEntry[] {
  return Array.isArray(pm.attrs.meta) ? (pm.attrs.meta as MetaEntry[]) : []
}

/** Whether two front matters hold the same keys and values, in the same order. */
export function sameMeta(a: readonly MetaEntry[], b: readonly MetaEntry[]): boolean {
  return a.length === b.length && a.every((e, k) => e.key === b[k].key && e.value === b[k].value)
}

// ---------------------------------------------------------------- nodes to blocks

const cache = new WeakMap<PmNode, Block>()

/** A block without its id: Omit spread over every block type. */
type BlockBody = Block extends unknown ? (Block extends infer B ? (B extends unknown ? Omit<B, 'id'> : never) : never) : never

function nodeBlock(node: PmNode): BlockBody {
  const a = node.attrs
  switch (node.type.name) {
    case NODE.front: return { type: 'front', which: a.which === 'Introduction' ? 'Introduction' : 'Preface' }
    case NODE.part: return { type: 'part', kind: a.kind === 'appendix' ? 'appendix' : 'chapter', num: String(a.num ?? ''), title: node.textContent, header: String(a.header ?? '') }
    case NODE.band: return { type: 'band', section: !!a.section, numeral: a.section ? (a.numeral ?? null) : null, title: pmToInline(node) }
    case NODE.subhead: return { type: 'subhead', text: pmToInline(node) }
    case NODE.para: return { type: 'para', numbered: !!a.numbered, label: a.numbered ? (a.label ?? null) : null, text: pmToInline(node) }
    case NODE.note: return { type: 'note', text: pmToInline(node) }
    case NODE.bullet: return { type: 'bullet', level: a.level === 2 ? 2 : 1, text: pmToInline(node) }
    case NODE.table: {
      const rows: Inline[][] = []
      let caption: Caption | null = null
      node.forEach((child) => {
        if (child.type.name === 'tgRow') {
          const row: Inline[] = []
          child.forEach((cell) => row.push(pmToInline(cell)))
          rows.push(row)
        } else if (child.type.name === 'tgTableCaption') {
          caption = { number: child.attrs.number ?? null, text: pmToInline(child) }
        }
      })
      return { type: 'table', widths: Array.isArray(a.widths) ? [...(a.widths as number[])] : null, rows, caption }
    }
    case NODE.figure: {
      const cap = node.firstChild
      return { type: 'figure', path: String(a.path ?? ''), width: Number(a.width ?? 100), caption: { number: a.number ?? null, text: cap ? pmToInline(cap) : [] } }
    }
    case NODE.pagebreak: return { type: 'pagebreak' }
    case NODE.comment: return { type: 'comment', text: node.textContent }
    case NODE.raw: return { type: 'raw', text: node.textContent }
    default: return { type: 'raw', text: node.textContent }
  }
}

/** One top-level node as a block, with its kept source fields. */
export function pmToBlock(node: PmNode, keep: KeepMap): Block {
  const hit = cache.get(node)
  const id = (node.attrs.id as string | null) ?? null
  if (hit && hit.id === id) {
    const k = id ? keep.get(id) : undefined
    if (!k || k.src === hit.src) return hit
  }
  const b = nodeBlock(node) as Block
  b.id = id ?? newId('b_')
  const k = keep.get(b.id)
  if (k) {
    if (k.src !== undefined) b.src = k.src
    if (k.srcKey !== undefined) b.srcKey = k.srcKey
    if (k.gapAfter !== undefined) b.gapAfter = k.gapAfter
    if (k.gapSrc !== undefined) b.gapSrc = k.gapSrc
    if (k.danglingRefs !== undefined) b.danglingRefs = k.danglingRefs
  }
  cache.set(node, b)
  return b
}

export function pmToDoc(pm: PmNode, base: PressDoc, keep: KeepMap): PressDoc {
  const blocks: Block[] = []
  pm.forEach((node) => blocks.push(pmToBlock(node, keep)))
  const meta = metaOf(pm)
  return { ...base, meta: sameMeta(meta, base.meta) ? base.meta : meta, blocks }
}

/** Whether the top-level block at `pos` sits in a chapter or appendix: the last part before it is not a front part. */
export function inChapter(doc: PmNode, pos: number): boolean {
  let kind = ''
  doc.forEach((node, offset) => {
    if (offset >= pos) return
    if (node.type.name === NODE.part) kind = String(node.attrs.kind)
    else if (node.type.name === NODE.front) kind = 'front'
  })
  return kind === 'chapter' || kind === 'appendix'
}

/**
 * A document-shape signature: what renumbering depends on. While it stays the same (typing inside a block), no
 * number can change, so the editor skips renumbering.
 */
export function structureKey(doc: PressDoc): string {
  let s = ''
  for (const b of doc.blocks) {
    switch (b.type) {
      case 'para': s += b.numbered ? `P${b.label ?? '?'}|` : 'p|'; break
      case 'band': s += b.section ? `S${b.numeral ?? '?'}|` : 'b|'; break
      case 'part': s += `${b.kind === 'chapter' ? 'C' : 'A'}${b.num}|`; break
      case 'front': s += `F${b.which}|`; break
      case 'table': s += b.caption ? `T${b.caption.number ?? '?'}|` : 't|'; break
      case 'figure': s += `G${b.caption.number ?? '?'}|`; break
      default: s += '.|'
    }
  }
  return s
}
