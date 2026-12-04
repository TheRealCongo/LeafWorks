// Writing changes into page drawings: removing glyphs while every other glyph stays exactly where it was, drawing
// new text at a text state, black boxes, a page's own trimmed copy of its resources, and a survey of which fonts and
// codes a whole document uses (for embedding and PDF/A checks).

import { PDFArray, PDFDict, PDFName, PDFRef, PDFStream } from 'pdf-lib'
import type { PDFContext, PDFDocument, PDFObject, PDFPage } from 'pdf-lib'
import type { Rect } from '../types'
import { fontInfo, type FontInfo } from './fontInfo'
import type { Glyph, PageModel, ResourceKind, TextState } from './interpret'
import { KNOWN_OPS } from './interpret'
import { formContent, isUnsupported, no, readPageContent, type PageContent, type Unsupported } from './stream'
import { bytesOf, inlineEntry, isName, isStr, num, opBytes, parseOps, type Edit, type InlineImage, type Operand } from './syntax'

export { splice } from './syntax'

const N = (n: string): PDFName => PDFName.of(n)

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

// ---------------------------------------------------------------- removing glyphs

type Token = { glyph: Glyph; bytes: Uint8Array } | { n: number }

/**
 * The edits that remove `drop` from the drawing while every remaining glyph keeps its place. Each op that loses a
 * glyph is rewritten as a TJ. Each contiguous run of dropped glyphs becomes ONE TJ number: the sum of the run's
 * advances (with their Tc and Tw) and of the TJ numbers inside or touching it, so the file keeps no trace of each
 * removed character's width, the kerning around it, or a word space. ' becomes T* then TJ; " becomes aw Tw ac Tc T*
 * then TJ. Glyphs inside forms, and text at size 0 or horizontal scale 0, are Unsupported.
 */
export function dropGlyphs(model: PageModel, drop: Set<Glyph>): Edit[] | Unsupported {
  const byOp = new Map<number, Glyph[]>()
  for (const g of model.glyphs) {
    if (g.form) continue
    const list = byOp.get(g.op)
    if (list) list.push(g)
    else byOp.set(g.op, [g])
  }
  const edits: Edit[] = []
  const ops = new Set<number>()
  for (const g of drop) {
    if (g.form) return no('Some of the text to remove is inside a form, which LeafWorks can’t rewrite yet.')
    ops.add(g.op)
  }
  for (const o of [...ops].sort((a, b) => a - b)) {
    const op = model.ops[o]
    const glyphs = byOp.get(o) ?? []
    const st = model.stateBefore(o).text
    const size = glyphs[0]?.size ?? st.size
    const th = st.Th
    if (size === 0 || th === 0) return no('Text on this page is drawn at size zero, which LeafWorks can’t rewrite.')

    // The op's strings and numbers in drawing order, with each glyph's own bytes.
    const elements: Operand[] = op.op === 'TJ' ? (Array.isArray(op.args[0]) ? op.args[0] : []) : [op.args[op.args.length - 1]]
    const tokens: Token[] = []
    elements.forEach((el, k) => {
      if (typeof el === 'number') tokens.push({ n: el })
      else if (isStr(el)) for (const g of glyphs.filter((x) => x.item === k)) tokens.push({ glyph: g, bytes: el.bytes.subarray(g.at, g.at + g.len) })
    })

    const out: Operand[] = []
    let text: Uint8Array[] = []
    let gap: Token[] = []
    const flushText = (): void => {
      if (text.length > 0) out.push({ bytes: concat(text), hex: true })
      text = []
    }
    const flushGap = (): void => {
      if (gap.length === 0) return
      flushText()
      if (gap.some((t) => 'glyph' in t)) {
        // Text-space distance the gap moved the pen, written back as one number.
        let d = 0
        for (const t of gap) d += 'glyph' in t ? t.glyph.advance : (-t.n / 1000) * size * th
        out.push(-(d * 1000) / (size * th))
      } else for (const t of gap) out.push((t as { n: number }).n)
      gap = []
    }
    for (const t of tokens) {
      if ('glyph' in t && !drop.has(t.glyph)) {
        flushGap()
        text.push(t.bytes)
      } else gap.push(t)
    }
    flushGap()
    flushText()

    const parts: Uint8Array[] = []
    if (op.op === '"') parts.push(opBytes('Tw', [op.args[0]]), opBytes('Tc', [op.args[1]]))
    if (op.op === '"' || op.op === "'") parts.push(opBytes('T*', []))
    parts.push(opBytes('TJ', [out]))
    edits.push({ s: op.s, e: op.e, bytes: concat(parts) })
  }
  return edits
}

// ---------------------------------------------------------------- drawing

/**
 * Draws `codes` (already encoded for the font) at a text state, inside a text object: selects the font with Tc and
 * Tw at 0, shows the codes, moves the pen `shift` more text-space units (so text after it can stay where it was),
 * then puts back the font, size, Tc and Tw of `at`. `at.font` must be a font chosen with Tf.
 */
export function showText(at: TextState, font: { name: string; size: number }, codes: Uint8Array, shift = 0): Uint8Array {
  const th = at.Th || 1
  const parts: Uint8Array[] = [opBytes('Tf', [{ name: font.name }, font.size])]
  if (at.Tc !== 0) parts.push(opBytes('Tc', [0]))
  if (at.Tw !== 0) parts.push(opBytes('Tw', [0]))
  const show: Operand[] = [{ bytes: codes, hex: true }]
  if (shift !== 0 && font.size !== 0) show.push(-(shift * 1000) / (font.size * th))
  parts.push(opBytes('TJ', [show]))
  if (at.font) parts.push(opBytes('Tf', [{ name: at.font.name }, at.size]))
  if (at.Tc !== 0) parts.push(opBytes('Tc', [at.Tc]))
  if (at.Tw !== 0) parts.push(opBytes('Tw', [at.Tw]))
  return concat(parts)
}

/** Black rectangles in user space: q 0 g x y w h re ... f Q. The caller wraps the page's own drawing in q ... Q first. */
export function blackBoxes(rects: Rect[]): Uint8Array {
  if (rects.length === 0) return new Uint8Array(0)
  return bytesOf('q 0 g\n' + rects.map((r) => `${num(r.x)} ${num(r.y)} ${num(r.w)} ${num(r.h)} re\n`).join('') + 'f\nQ\n')
}

const KINDS: ResourceKind[] = ['Font', 'XObject', 'ExtGState', 'Properties', 'Shading', 'Pattern', 'ColorSpace']

/**
 * Gives the page its own /Resources holding only the names in `used` (other entries, such as /ProcSet, are kept).
 * The page's old dictionary, which other pages may share or inherit, is not changed.
 */
export function trimResources(page: PDFPage, used: Record<ResourceKind, Set<string>>): void {
  const ctx = page.node.context
  const res = page.node.Resources()
  const out = ctx.obj({}) as unknown as PDFDict
  if (res) {
    for (const [key, value] of res.entries()) {
      const k = key.decodeText() as ResourceKind
      if (!KINDS.includes(k)) {
        out.set(key, value)
        continue
      }
      const cat = ctx.lookup(value)
      if (!(cat instanceof PDFDict)) continue
      const kept = ctx.obj({}) as unknown as PDFDict
      for (const name of used[k]) {
        const v = cat.get(N(name))
        if (v !== undefined) kept.set(N(name), v)
      }
      if (kept.keys().length > 0) out.set(key, kept)
    }
  }
  page.node.set(N('Resources'), out)
}

// ---------------------------------------------------------------- what a document uses

export interface UsedFont {
  dict: PDFDict
  ref?: PDFRef
  info: FontInfo | Unsupported
  /** Every code drawn with the font. */
  codes: Set<number>
  /** Every text rendering mode (Tr) it was drawn with. */
  renderModes: Set<number>
  embedded: boolean
  /** True when every drawn code maps to text. */
  unicodeComplete: boolean
}

export interface ContentProblem {
  kind: 'undecodable' | 'ps-operator' | 'undefined-operator' | 'lzw-inline-image' | 'type3' | 'unsupported-font'
  /** From 1. */
  page?: number
  why: string
}

/** True when the font dictionary (or its glyph font) carries a font program; Type3 fonts always do. */
function hasProgram(ctx: PDFContext, d: PDFDict): boolean {
  const sub = d.lookup(N('Subtype'))
  if (sub instanceof PDFName && sub.decodeText() === 'Type3') return true
  let fdHolder: PDFObject | undefined = d
  const kids = d.lookup(N('DescendantFonts'))
  if (kids instanceof PDFArray) fdHolder = ctx.lookup(kids.get(0))
  if (!(fdHolder instanceof PDFDict)) return false
  const fd = fdHolder.lookup(N('FontDescriptor'))
  if (!(fd instanceof PDFDict)) return false
  return ['FontFile', 'FontFile2', 'FontFile3'].some((k) => fd.get(N(k)) !== undefined)
}

const LZW = new Set(['LZW', 'LZWDecode'])

/**
 * Every font a document draws with: the codes and render modes it is used with, whether it is embedded, and
 * whether every used code maps to text. Walks pages, form XObjects, tiling patterns, soft-mask groups, annotation
 * appearance streams (N, R and D) and Type3 glyph procedures. Also lists what a converter must look at: undecodable
 * streams, PostScript, operators PDF doesn't define, LZW inline images, Type3 and unreadable fonts.
 */
export function contentUse(doc: PDFDocument): { fonts: UsedFont[]; problems: ContentProblem[] } {
  const ctx = doc.context
  const fonts = new Map<PDFDict, UsedFont>()
  const problems: ContentProblem[] = []
  const walked = new Set<PDFObject>()

  const problem = (p: ContentProblem): void => {
    if (!problems.some((q) => q.kind === p.kind && q.page === p.page && q.why === p.why)) problems.push(p)
  }

  const lookupIn = (res: PDFDict | undefined, kind: string, name: string): { raw?: PDFObject; value?: PDFObject } => {
    const cat = res?.lookup(N(kind))
    if (!(cat instanceof PDFDict)) return {}
    const raw = cat.get(N(name))
    return { raw, value: raw === undefined ? undefined : ctx.lookup(raw) }
  }

  const stream = (s: PDFObject | undefined, outer: PDFDict | undefined, page: number | undefined): void => {
    if (!(s instanceof PDFStream) || walked.has(s)) return
    walked.add(s)
    const c = formContent(s, outer)
    if (isUnsupported(c)) problem({ kind: 'undecodable', page, why: c.why })
    else walk(c, page)
  }

  const useFont = (dict: PDFDict, raw: PDFObject | undefined, name: string, page: number | undefined, res: PDFDict | undefined): UsedFont => {
    let u = fonts.get(dict)
    if (!u) {
      const info = fontInfo(name, dict, ctx)
      u = { dict, info, codes: new Set(), renderModes: new Set(), embedded: hasProgram(ctx, dict), unicodeComplete: false }
      if (raw instanceof PDFRef) u.ref = raw
      fonts.set(dict, u)
      if (isUnsupported(info)) {
        const sub = dict.lookup(N('Subtype'))
        if (sub instanceof PDFName && sub.decodeText() === 'Type3') {
          problem({ kind: 'type3', page, why: info.why })
          const procs = dict.lookup(N('CharProcs'))
          const own = dict.lookup(N('Resources'))
          if (procs instanceof PDFDict) for (const [, p] of procs.entries()) stream(ctx.lookup(p), own instanceof PDFDict ? own : res, page)
        } else problem({ kind: 'unsupported-font', page, why: info.why })
      }
    }
    return u
  }

  function walk(content: PageContent, page: number | undefined): void {
    const res = content.resources
    const ops = parseOps(content.bytes)
    let font: UsedFont | undefined
    let tr = 0
    const stack: { font?: UsedFont; tr: number }[] = []
    let compat = 0
    const shown = (s: Operand | undefined): void => {
      if (!font || !isStr(s)) return
      const codes = isUnsupported(font.info) ? Array.from(s.bytes) : font.info.split(s).map((c) => c.code)
      for (const c of codes) font.codes.add(c)
      font.renderModes.add(tr)
    }
    for (const op of ops) {
      const a = op.args
      switch (op.op) {
        case 'q':
          stack.push({ font, tr })
          break
        case 'Q': {
          const s = stack.pop()
          if (s) ({ font, tr } = s)
          break
        }
        case 'Tf': {
          const name = isName(a[0]) ? a[0].name : ''
          const { raw, value } = lookupIn(res, 'Font', name)
          font = value instanceof PDFDict ? useFont(value, raw, name, page, res) : undefined
          break
        }
        case 'Tr':
          tr = typeof a[0] === 'number' ? a[0] : 0
          break
        case 'gs': {
          const name = isName(a[0]) ? a[0].name : ''
          const { value } = lookupIn(res, 'ExtGState', name)
          if (!(value instanceof PDFDict)) break
          const f = value.lookup(N('Font'))
          if (f instanceof PDFArray) {
            const d = ctx.lookup(f.get(0))
            if (d instanceof PDFDict) font = useFont(d, f.get(0), name, page, res)
          }
          const sm = value.lookup(N('SMask'))
          if (sm instanceof PDFDict) stream(sm.lookup(N('G')), res, page)
          break
        }
        case 'Tj':
        case "'":
          shown(a[0])
          break
        case '"':
          shown(a[2])
          break
        case 'TJ':
          if (Array.isArray(a[0])) a[0].forEach(shown)
          break
        case 'Do': {
          const name = isName(a[0]) ? a[0].name : ''
          const { value } = lookupIn(res, 'XObject', name)
          if (!(value instanceof PDFStream)) break
          const sub = value.dict.lookup(N('Subtype'))
          const kind = sub instanceof PDFName ? sub.decodeText() : ''
          if (kind === 'Form') stream(value, res, page)
          else if (kind === 'PS') problem({ kind: 'ps-operator', page, why: 'A PostScript XObject is drawn, which PDF/A forbids.' })
          break
        }
        case 'scn':
        case 'SCN': {
          const last = a[a.length - 1]
          if (isName(last)) stream(lookupIn(res, 'Pattern', last.name).value, res, page)
          break
        }
        case 'BI': {
          const f = inlineEntry((op as InlineImage).dict, 'Filter')
          const names = (Array.isArray(f) ? f : [f]).filter(isName).map((x) => x.name)
          if (names.some((x) => LZW.has(x))) problem({ kind: 'lzw-inline-image', page, why: 'An inline picture is compressed with LZW, which PDF/A forbids.' })
          break
        }
        case 'PS':
          problem({ kind: 'ps-operator', page, why: 'The drawing holds PostScript code (the PS operator), which PDF/A forbids.' })
          break
        case 'BX':
          compat++
          break
        case 'EX':
          compat = Math.max(0, compat - 1)
          break
        default:
          if (!KNOWN_OPS.has(op.op) && compat === 0) problem({ kind: 'undefined-operator', page, why: `The drawing uses an operator PDF doesn’t define (${op.op}).` })
      }
    }
  }

  doc.getPages().forEach((page, i) => {
    const n = i + 1
    const c = readPageContent(page)
    if (isUnsupported(c)) problem({ kind: 'undecodable', page: n, why: c.why })
    else walk(c, n)
    const annots = page.node.lookup(N('Annots'))
    if (!(annots instanceof PDFArray)) return
    for (const a of annots.asArray()) {
      const annot = ctx.lookup(a)
      const ap = annot instanceof PDFDict ? annot.lookup(N('AP')) : undefined
      if (!(ap instanceof PDFDict)) continue
      for (const key of ['N', 'R', 'D']) {
        const v = ap.lookup(N(key))
        if (v instanceof PDFStream) stream(v, undefined, n)
        else if (v instanceof PDFDict) for (const [, s] of v.entries()) stream(ctx.lookup(s), undefined, n)
      }
    }
  })

  for (const u of fonts.values()) {
    const info = u.info
    u.unicodeComplete =
      !isUnsupported(info) &&
      [...u.codes].every((c) => {
        const t = info.unicode(c)
        return t !== undefined && t !== '' && t !== '�'
      })
  }
  return { fonts: [...fonts.values()], problems }
}
