// Taking out of a redacted file's fonts every character it no longer draws. A font subset made in the order the
// text first used its characters (pdf-lib does this, so LeafWorks' own PDFs) would otherwise spell the removed words
// in order: in its ToUnicode map, in its /W widths and in the outlines of its glyphs. For each Type0 Identity-H font
// the codes nothing draws are dropped from ToUnicode, /W, CIDSet and a CIDToGIDMap stream, and their glyphs are
// blanked in an embedded TrueType program (kept glyphs, and the parts composite glyphs are built from, are untouched).

import { PDFArray, PDFDict, PDFName, PDFNumber, PDFStream } from 'pdf-lib'
import type { PDFContext, PDFDocument, PDFObject } from 'pdf-lib'
import { contentUse, readStream } from './content'
import { parseToUnicode } from './content/fontInfo'
import { isUnsupported } from './content/stream'

const N = (n: string): PDFName => PDFName.of(n)

// ---------------------------------------------------------------- TrueType outlines

const tagAt = (b: Uint8Array, at: number): string => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3])

function checksum(data: Uint8Array): number {
  let sum = 0
  for (let i = 0; i < data.length; i += 4) {
    const word = ((data[i] ?? 0) << 24) | ((data[i + 1] ?? 0) << 16) | ((data[i + 2] ?? 0) << 8) | (data[i + 3] ?? 0)
    sum = (sum + (word >>> 0)) >>> 0
  }
  return sum
}

/**
 * The TrueType program `ttf` with every glyph not in `keep` (glyph ids) made empty, with no advance width. Glyph 0
 * and the glyphs a kept composite glyph is built from stay. Glyph names (post format 2) are dropped. Undefined when
 * the program isn't TrueType, can't be read, or its licence (OS/2 fsType) forbids subsetting.
 */
export function blankGlyphs(ttf: Uint8Array, keep: Set<number>): Uint8Array | undefined {
  try {
    const v = new DataView(ttf.buffer, ttf.byteOffset, ttf.byteLength)
    const version = v.getUint32(0)
    if (version !== 0x00010000 && version !== 0x74727565) return undefined
    const count = v.getUint16(4)
    const tables: { tag: string; off: number; len: number }[] = []
    for (let i = 0; i < count; i++) {
      const rec = 12 + 16 * i
      const off = v.getUint32(rec + 8)
      const len = v.getUint32(rec + 12)
      if (off + len > ttf.length) return undefined
      tables.push({ tag: tagAt(ttf, rec), off, len })
    }
    const table = (tag: string): { off: number; len: number } | undefined => tables.find((t) => t.tag === tag)
    const [head, maxp, loca, glyf] = [table('head'), table('maxp'), table('loca'), table('glyf')]
    if (!head || !maxp || !loca || !glyf) return undefined
    const os2 = table('OS/2')
    if (os2 && os2.len >= 10 && (v.getUint16(os2.off + 8) & 0x0100) !== 0) return undefined
    const longLoca = v.getInt16(head.off + 50) === 1
    const glyphs = v.getUint16(maxp.off + 4)
    if (loca.len < (glyphs + 1) * (longLoca ? 4 : 2)) return undefined
    const at = (g: number): number => (longLoca ? v.getUint32(loca.off + 4 * g) : v.getUint16(loca.off + 2 * g) * 2)
    const span = (g: number): [number, number] => {
      const s = at(g)
      const e = at(g + 1)
      if (e < s || e > glyf.len) throw new Error('bad loca')
      return [glyf.off + s, glyf.off + e]
    }

    // Glyph 0, the kept glyphs and, through composite glyphs, everything they are built from.
    const kept = new Set<number>()
    const todo = [0, ...keep]
    while (todo.length > 0) {
      const g = todo.pop() as number
      if (g < 0 || g >= glyphs || kept.has(g)) continue
      kept.add(g)
      const [s, e] = span(g)
      if (e - s < 10 || v.getInt16(s) >= 0) continue
      let p = s + 10
      let flags = 0
      do {
        if (p + 4 > e) break
        flags = v.getUint16(p)
        todo.push(v.getUint16(p + 2))
        p += 4 + (flags & 0x1 ? 4 : 2) + (flags & 0x8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0)
      } while (flags & 0x20)
    }

    const parts: Uint8Array[] = []
    const newLoca = new Uint8Array((glyphs + 1) * 4)
    const locaView = new DataView(newLoca.buffer)
    let size = 0
    for (let g = 0; g < glyphs; g++) {
      locaView.setUint32(4 * g, size)
      if (!kept.has(g)) continue
      const [s, e] = span(g)
      const padded = (e - s + 3) & ~3
      const part = new Uint8Array(padded)
      part.set(ttf.subarray(s, e))
      parts.push(part)
      size += padded
    }
    locaView.setUint32(4 * glyphs, size)
    const newGlyf = new Uint8Array(size)
    let w = 0
    for (const p of parts) {
      newGlyf.set(p, w)
      w += p.length
    }

    const replaced = new Map<string, Uint8Array>([
      ['glyf', newGlyf],
      ['loca', newLoca]
    ])
    const newHead = ttf.slice(head.off, head.off + head.len)
    const headView = new DataView(newHead.buffer)
    headView.setUint32(8, 0) // checkSumAdjustment, stale once tables change
    headView.setInt16(50, 1) // long loca offsets
    replaced.set('head', newHead)
    const hhea = table('hhea')
    const hmtx = table('hmtx')
    if (hhea && hmtx) {
      const metrics = v.getUint16(hhea.off + 34)
      const newHmtx = ttf.slice(hmtx.off, hmtx.off + hmtx.len)
      const hv = new DataView(newHmtx.buffer)
      for (let g = 0; g < glyphs; g++) {
        if (kept.has(g)) continue
        if (g < metrics && 4 * g + 4 <= newHmtx.length) hv.setUint32(4 * g, 0)
        else if (g >= metrics) {
          const lsb = 4 * metrics + 2 * (g - metrics)
          if (lsb + 2 <= newHmtx.length) hv.setUint16(lsb, 0)
        }
      }
      replaced.set('hmtx', newHmtx)
    }
    const post = table('post')
    if (post && post.len >= 32 && v.getUint32(post.off) === 0x00020000) {
      const newPost = ttf.slice(post.off, post.off + 32)
      new DataView(newPost.buffer).setUint32(0, 0x00030000)
      replaced.set('post', newPost)
    }

    const datas = tables.map((t) => replaced.get(t.tag) ?? ttf.subarray(t.off, t.off + t.len))
    const total = 12 + 16 * count + datas.reduce((n, d) => n + ((d.length + 3) & ~3), 0)
    const out = new Uint8Array(total)
    const ov = new DataView(out.buffer)
    out.set(ttf.subarray(0, 12))
    let off = 12 + 16 * count
    tables.forEach((t, i) => {
      const rec = 12 + 16 * i
      const d = datas[i]
      for (let k = 0; k < 4; k++) out[rec + k] = t.tag.charCodeAt(k)
      ov.setUint32(rec + 4, checksum(d))
      ov.setUint32(rec + 8, off)
      ov.setUint32(rec + 12, d.length)
      out.set(d, off)
      off += (d.length + 3) & ~3
    })
    return out
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------- the PDF side

const hex4 = (n: number): string => n.toString(16).toUpperCase().padStart(4, '0')

/** A ToUnicode CMap for two-byte codes, from code to text. */
function toUnicodeCMap(map: Map<number, string>): string {
  const lines: string[] = []
  const entries = [...map].sort((a, b) => a[0] - b[0])
  for (let i = 0; i < entries.length; i += 100) {
    const chunk = entries.slice(i, i + 100)
    lines.push(`${chunk.length} beginbfchar`)
    for (const [code, text] of chunk) lines.push(`<${hex4(code)}> <${[...text].map((c) => c.split('').map((u) => hex4(u.charCodeAt(0))).join('')).join('')}>`)
    lines.push('endbfchar')
  }
  return [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
    ...lines,
    'endcmap',
    'CMapName currentdict /CMap defineresource pop',
    'end',
    'end'
  ].join('\n')
}

/** The widths a /W array gives, by CID. */
function widthsOf(w: PDFArray, ctx: PDFContext): Map<number, number> {
  const out = new Map<number, number>()
  const items = w.asArray().map((o) => ctx.lookup(o))
  const n = (o: PDFObject | undefined): number | undefined => (o instanceof PDFNumber ? o.asNumber() : undefined)
  for (let i = 0; i < items.length; ) {
    const first = n(items[i])
    const next = items[i + 1]
    if (first === undefined) break
    if (next instanceof PDFArray) {
      next.asArray().forEach((x, k) => {
        const width = n(ctx.lookup(x))
        if (width !== undefined) out.set(first + k, width)
      })
      i += 2
    } else {
      const last = n(next)
      const width = n(items[i + 2])
      if (last === undefined || width === undefined) break
      for (let c = first; c <= last && c - first < 65536; c++) out.set(c, width)
      i += 3
    }
  }
  return out
}

/**
 * Drops from every Type0 Identity-H font in `doc` the codes nothing in the document draws (pages, forms, patterns,
 * soft masks, annotation appearances), and blanks their glyphs in an embedded TrueType program. Does nothing when a
 * drawing in the document can't be read, since it might draw any code.
 */
export function trimFonts(doc: PDFDocument): void {
  const ctx = doc.context
  const use = contentUse(doc)
  if (use.problems.some((p) => p.kind === 'undecodable')) return
  const drawn = new Map<PDFDict, Set<number>>(use.fonts.map((u) => [u.dict, u.codes]))
  const candidates = new Set<PDFDict>(drawn.keys())
  for (const [, o] of ctx.enumerateIndirectObjects()) if (o instanceof PDFDict) candidates.add(o)

  // CIDs drawn, gathered per descendant font (two Type0 fonts may share one).
  const kids = new Map<PDFDict, { codes: Set<number>; parents: PDFDict[] }>()
  for (const d of candidates) {
    if (d.lookup(N('Subtype'))?.toString() !== '/Type0' || d.lookup(N('Encoding'))?.toString() !== '/Identity-H') continue
    const list = d.lookup(N('DescendantFonts'))
    const kid = list instanceof PDFArray ? ctx.lookup(list.get(0)) : undefined
    if (!(kid instanceof PDFDict)) continue
    const k = kids.get(kid) ?? { codes: new Set<number>(), parents: [] }
    for (const c of drawn.get(d) ?? []) k.codes.add(c)
    k.parents.push(d)
    kids.set(kid, k)
  }

  // Glyph ids to keep, gathered per font program (two descendants may share one).
  const programs = new Map<PDFStream, { descriptors: PDFDict[]; gids: Set<number> }>()
  for (const [kid, { codes, parents }] of kids) {
    for (const parent of parents) {
      const tu = parent.lookup(N('ToUnicode'))
      if (!(tu instanceof PDFStream)) continue
      const raw = readStream(tu)
      if (isUnsupported(raw)) continue
      const map = parseToUnicode(raw)
      for (const code of [...map.keys()]) if (!codes.has(code)) map.delete(code)
      parent.set(N('ToUnicode'), ctx.register(ctx.flateStream(toUnicodeCMap(map))))
    }
    const w = kid.lookup(N('W'))
    if (w instanceof PDFArray) {
      const widths = widthsOf(w, ctx)
      const out: (number | number[])[] = []
      for (const c of [...codes].filter((x) => widths.has(x)).sort((a, b) => a - b)) {
        const last = out[out.length - 2]
        const run = out[out.length - 1]
        if (typeof last === 'number' && Array.isArray(run) && last + run.length === c) run.push(widths.get(c) as number)
        else out.push(c, [widths.get(c) as number])
      }
      kid.set(N('W'), ctx.obj(out))
    }
    let gidOf = (cid: number): number => cid
    const map = kid.lookup(N('CIDToGIDMap'))
    if (map instanceof PDFStream) {
      const raw = readStream(map)
      if (isUnsupported(raw)) continue
      gidOf = (cid) => (2 * cid + 1 < raw.length ? (raw[2 * cid] << 8) | raw[2 * cid + 1] : 0)
      const kept = new Uint8Array(raw.length)
      for (const c of codes) if (2 * c + 1 < raw.length) kept.set(raw.subarray(2 * c, 2 * c + 2), 2 * c)
      kid.set(N('CIDToGIDMap'), ctx.register(ctx.flateStream(kept)))
    }
    const fd = kid.lookup(N('FontDescriptor'))
    if (!(fd instanceof PDFDict)) continue
    const set = fd.lookup(N('CIDSet'))
    if (set instanceof PDFStream) {
      const bits = new Uint8Array(Math.floor(Math.max(0, ...codes) / 8) + 1)
      for (const c of [0, ...codes]) bits[c >> 3] |= 0x80 >> (c & 7)
      fd.set(N('CIDSet'), ctx.register(ctx.flateStream(bits)))
    }
    const program = fd.lookup(N('FontFile2'))
    if (!(program instanceof PDFStream)) continue
    const p = programs.get(program) ?? { descriptors: [], gids: new Set<number>() }
    for (const c of codes) p.gids.add(gidOf(c))
    p.descriptors.push(fd)
    programs.set(program, p)
  }

  for (const [program, { descriptors, gids }] of programs) {
    const raw = readStream(program)
    if (isUnsupported(raw)) continue
    const blanked = blankGlyphs(raw, gids)
    if (!blanked) continue
    const ref = ctx.register(ctx.flateStream(blanked, { Length1: blanked.length }))
    for (const fd of descriptors) fd.set(N('FontFile2'), ref)
  }
}
