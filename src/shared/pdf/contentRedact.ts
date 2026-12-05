// Redacting a page while keeping its text: the glyphs under the marks are taken out of the page's drawing (each
// removed run becomes one pen move, so the text after it stays where it was), replacement text that could repeat
// them is stripped, the black boxes are drawn on top, and the page keeps only the keys and resources a page needs.
// Anything this can't clean safely is refused with the reason in plain words, and the caller makes that page a
// picture instead.

import { PDFArray, PDFDict, PDFName, PDFStream } from 'pdf-lib'
import type { PDFContext, PDFObject, PDFPage } from 'pdf-lib'
import type { Rect } from './types'
import {
  blackBoxes,
  dropGlyphs,
  interpret,
  opBytes,
  parseOps,
  readPageContent,
  setPageContent,
  splice,
  trimResources,
  type Edit,
  type Glyph,
  type Op,
  type Operand,
  type PageContent,
  type PageModel,
  type ResourceKind,
  type Unsupported
} from './content'
import { standardFont } from './content/fontInfo'
import { apply, KNOWN_OPS } from './content/interpret'
import { formContent, isUnsupported, no } from './content/stream'
import { inlineEntry, isDict, isName, isStr, type InlineImage } from './content/syntax'

/** How a marked page was redacted: its text kept, or made a picture of itself (and why). Pages count from 1. */
export interface PageWay {
  page: number
  way: 'text' | 'picture'
  why?: string
}

/** The page keys a redacted page keeps. Everything else (annotations, thumbnails, attached files, private data) goes. */
const PAGE_KEYS = new Set(['Type', 'Parent', 'MediaBox', 'CropBox', 'BleedBox', 'TrimBox', 'ArtBox', 'Rotate', 'UserUnit', 'Group', 'Resources', 'Contents'])

/** The entries a transparency group dictionary has (its type, colour space, isolated and knockout flags). */
const GROUP_KEYS = ['Type', 'S', 'CS', 'I', 'K']

/** Keys a page can take from its parents in the page tree; set on the page itself so nothing untrimmed is inherited. */
const INHERITED = ['Resources', 'MediaBox', 'CropBox', 'Rotate']

/** Replacement texts a marked-content section can carry: what it says, its description, the expansion of an abbreviation. */
const STAND_INS = ['ActualText', 'Alt', 'E']

const N = (key: string): PDFName => PDFName.of(key)

/** True when two boxes share more than `eps` in both directions. */
function overlaps(a: Rect, b: Rect, eps = 0): boolean {
  return a.x < b.x + b.w - eps && b.x < a.x + a.w - eps && a.y < b.y + b.h - eps && b.y < a.y + a.h - eps
}

function inside(a: Rect, b: Rect, eps = 0.01): boolean {
  return a.x >= b.x - eps && a.y >= b.y - eps && a.x + a.w <= b.x + b.w + eps && a.y + a.h <= b.y + b.h + eps
}

/**
 * The body of a glyph: across its width, from just below the baseline to six tenths of the font size above it,
 * where every letter has ink (and where pdf.js places a glyph: on its baseline). A glyph goes when a mark covers any
 * of its body. Its full box (descent to ascent) would also catch the next line under tight leading, because a mark
 * reaches into the space between lines; only an ascender tip or a descender of a kept letter can end up under the
 * edge of a box.
 */
export function glyphBody(g: Glyph): Rect {
  const w = g.font.width(g.code) / 1000
  const pts = [apply(g.trm, 0, -0.02), apply(g.trm, w, -0.02), apply(g.trm, 0, 0.6), apply(g.trm, w, 0.6)]
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }
}

/** True when a mark covers some of the glyph's body. */
export function underMark(g: Glyph, marks: Rect[]): boolean {
  const body = glyphBody(g)
  return marks.some((m) => overlaps(body, m, 0.01))
}

/** F1's sentences as the reason after "made a picture: ". */
function phrase(why: string): string {
  const s = why.replace(/\.$/, '')
  return s.startsWith('LeafWorks') ? s : s.charAt(0).toLowerCase() + s.slice(1)
}

const PATTERN = 'a pattern or soft mask paints under a mark, which LeafWorks can’t check'

/**
 * The operands each operator that places text or names a resource must have: n a number, N a name, s a string, a
 * an array, p a dictionary or a name. Readers differ on extra or wrong operands (one takes the first, another the
 * last), so a page that has them can't be rewritten to look the same in all of them.
 */
const OPERANDS: Record<string, string> = {
  q: '', Q: '', cm: 'nnnnnn', BT: '', ET: '', Tc: 'n', Tw: 'n', Tz: 'n', TL: 'n', Ts: 'n', Tr: 'n', Tf: 'Nn', Td: 'nn',
  TD: 'nn', Tm: 'nnnnnn', 'T*': '', Tj: 's', "'": 's', '"': 'nns', TJ: 'a', Do: 'N', gs: 'N', sh: 'N', BMC: 'N', BDC: 'Np', EMC: ''
}

export function operandsFit(op: Op): boolean {
  const want = OPERANDS[op.op]
  if (want === undefined) return true
  if (op.args.length !== want.length) return false
  return op.args.every((a, i) => {
    const t = want[i]
    if (t === 'n') return typeof a === 'number'
    if (t === 'N') return isName(a)
    if (t === 's') return isStr(a)
    if (t === 'a') return Array.isArray(a) && a.every((x) => typeof x === 'number' || isStr(x))
    return isName(a) || isDict(a)
  })
}

/** True when a simple font gives no /Widths and isn't one of the 14 standard fonts, whose widths every reader knows. */
export function guessedWidths(font: PDFDict): boolean {
  const sub = font.lookup(N('Subtype'))
  if (!(sub instanceof PDFName) || !['Type1', 'MMType1', 'TrueType'].includes(sub.decodeText())) return false
  if (font.lookup(N('Widths')) instanceof PDFArray) return false
  const base = font.lookup(N('BaseFont'))
  const name = base instanceof PDFName ? base.decodeText() : ''
  const embedded = (() => {
    const fd = font.lookup(N('FontDescriptor'))
    return fd instanceof PDFDict && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => fd.has(N(k)))
  })()
  return embedded || standardFont(name) !== name
}

export function dictIn(res: PDFDict | undefined, kind: string, name: string): PDFDict | undefined {
  const cat = res?.lookup(N(kind))
  const v = cat instanceof PDFDict ? cat.lookup(N(name)) : undefined
  return v instanceof PDFDict ? v : v instanceof PDFStream ? v.dict : undefined
}

/** What under the marks keeps the page from being cleaned as text, or undefined when nothing does. */
function blocker(model: PageModel, marks: Rect[], content: PageContent, ctx: PDFContext): string | undefined {
  if (model.problems.length > 0) return `its drawing has something LeafWorks can’t follow (${phrase(model.problems[0])})`
  for (const op of model.ops) {
    if (!KNOWN_OPS.has(op.op)) return `its drawing has something LeafWorks can’t follow (an operator PDF doesn’t define, ${op.op})`
    if (!operandsFit(op)) return `its drawing has an operator with the wrong values (${op.op})`
    if (op.op === 'Tf' && isName(op.args[0])) {
      const f = dictIn(content.resources, 'Font', op.args[0].name)
      if (f && guessedWidths(f)) return 'text on this page uses a font whose letter widths aren’t in the file'
    }
  }
  for (const name of model.used.ExtGState) {
    if (dictIn(content.resources, 'ExtGState', name)?.has(N('Font'))) return 'text on this page chooses its font in a graphics state, which LeafWorks can’t rewrite'
  }
  const touching = (box: Rect): boolean => marks.some((m) => overlaps(box, m))
  for (const p of model.painted) {
    if (!touching(p.box)) continue
    if (p.kind === 'image' || p.kind === 'inline-image') return 'a picture lies under a mark'
    if (p.kind === 'form') return 'a grouped drawing (form) lies under a mark'
    if (p.kind === 'shading') return 'a colour blend (shading) lies under a mark'
    if (p.pattern || p.smask) return PATTERN
    if (p.kind === 'fill' && marks.some((m) => inside(p.box, m))) return 'shapes that may be outlined text lie under a mark'
  }
  for (const g of model.glyphs) {
    if (!touching(g.box)) continue
    if (g.render >= 4) return 'text used as a clipping path lies under a mark'
    if (g.pattern || g.smask) return PATTERN
  }
  // What forms draw, wherever their own box is: text a form places under a mark is in the file even when it's clipped.
  if (model.painted.some((p) => p.kind === 'form')) {
    const inner = interpret(content, ctx, { forms: 'enter' })
    if (isUnsupported(inner)) return phrase(inner.why)
    if ([...inner.glyphs, ...inner.painted].some((x) => x.form !== undefined && touching(x.box))) return 'a grouped drawing (form) draws under a mark'
  }
  return undefined
}

/**
 * True when a form shows text before choosing a font of its own, so it draws in the font the page had chosen when it
 * drew the form. Forms it draws are followed too.
 */
function inheritsFont(form: PDFStream, outer: PDFDict | undefined, depth = 0): boolean {
  const c = formContent(form, outer)
  if (isUnsupported(c) || depth > 12) return true
  const chosen: boolean[] = [false]
  for (const op of parseOps(c.bytes)) {
    if (op.op === 'q') chosen.push(chosen[chosen.length - 1])
    else if (op.op === 'Q' && chosen.length > 1) chosen.pop()
    else if (op.op === 'Tf') chosen[chosen.length - 1] = true
    else if (['Tj', 'TJ', "'", '"'].includes(op.op) && !chosen[chosen.length - 1]) return true
    else if (op.op === 'Do' && isName(op.args[0]) && !chosen[chosen.length - 1]) {
      const cat = c.resources?.lookup(N('XObject'))
      const x = cat instanceof PDFDict ? cat.lookup(N(op.args[0].name)) : undefined
      if (x instanceof PDFStream && x.dict.lookup(N('Subtype'))?.toString() === '/Form' && inheritsFont(x, c.resources, depth + 1)) return true
    }
  }
  return false
}

/** Edits that strip ActualText, Alt and E from the marked-content sections around what was removed. */
function standIns(model: PageModel, drop: Set<Glyph>, marks: Rect[]): Edit[] | Unsupported {
  const ops = [...[...drop].map((g) => g.op), ...model.painted.filter((p) => marks.some((m) => overlaps(p.box, m))).map((p) => p.op)]
  const edits: Edit[] = []
  for (const m of model.marked) {
    if (!(m.actualText || m.alt || m.expansion)) continue
    if (!ops.some((o) => m.begin < o && o < m.end)) continue
    if (m.named || !m.props) return no('replacement text for what lies under a mark is stored where LeafWorks can’t remove it')
    const props: Record<string, Operand> = {}
    for (const [k, v] of Object.entries(m.props)) if (!STAND_INS.includes(k)) props[k] = v
    const op = model.ops[m.begin]
    edits.push({ s: op.s, e: op.e, bytes: opBytes('BDC', [{ name: m.tag }, { dict: props }]) })
  }
  return edits
}

/**
 * Edits that stop the page selecting fonts that no longer show anything, so trimming the resources drops them (a
 * subset font made only for the removed words would list exactly their characters). Each such Tf becomes a Tf of a
 * font still in use, at the same size, because the size still scales the pen moves after it; with no text left at
 * all it is removed. A font in force where the page draws a form that shows text in the font it inherits counts as
 * used.
 */
function unusedFonts(model: PageModel, res: PDFDict | undefined): Edit[] {
  const kept = new Set<Glyph['font']>(model.glyphs.map((g) => g.font))
  model.ops.forEach((op, i) => {
    if (op.op !== 'Do' || !isName(op.args[0])) return
    const cat = res?.lookup(N('XObject'))
    const x = cat instanceof PDFDict ? cat.lookup(N(op.args[0].name)) : undefined
    if (!(x instanceof PDFStream) || x.dict.lookup(N('Subtype'))?.toString() !== '/Form' || !inheritsFont(x, res)) return
    const f = model.stateBefore(i).text.font
    if (f) kept.add(f)
  })
  const after = (i: number): Glyph['font'] | undefined => model.stateBefore(i + 1).text.font
  const tfs = model.ops.map((op, i) => ({ op, i })).filter((x) => x.op.op === 'Tf')
  const use = tfs.find((x) => {
    const f = after(x.i)
    return f !== undefined && kept.has(f)
  })
  // Text shown in a font chosen another way (an ExtGState /Font): leave every Tf as it is.
  if (kept.size > 0 && !use) return []
  const edits: Edit[] = []
  for (const { op, i } of tfs) {
    const f = after(i)
    if (f !== undefined && kept.has(f)) continue
    const name = use?.op.args[0]
    edits.push({ s: op.s, e: op.e, bytes: name ? opBytes('Tf', [name, op.args[1] ?? 0]) : new Uint8Array(0) })
  }
  return edits
}

/** What has to be closed after the page's own drawing, or Unsupported when it closes more than it opens. */
function closing(model: PageModel): string | Unsupported {
  let depth = 0
  let inText = false
  for (const { op } of model.ops) {
    if (op === 'q') depth++
    else if (op === 'Q' && --depth < 0) return no('its drawing restores the graphics state more often than it saves it')
    else if (op === 'BT') inText = true
    else if (op === 'ET') inText = false
  }
  return (inText ? 'ET\n' : '') + 'Q\n'.repeat(depth)
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

const ascii = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0))

/** The page's drawing with nothing changed, read and followed, or why it can't be. */
function modelOf(content: PageContent, page: PDFPage): PageModel | Unsupported {
  const m = interpret(content, page.node.context)
  return isUnsupported(m) ? no(phrase(m.why)) : m
}

/**
 * Removes what lies under `marks` (user space, like RedactionMark.rect) from the page and draws them black. On
 * success the page has one new content stream, its own trimmed /Resources, and only the keys a page needs; its
 * annotations are gone. Unsupported (with the reason) when the page can't be cleaned this way: the page is then
 * left in a state only fit for throwing away, and should be made a picture.
 *
 * The page's other streams and resources are never changed in place, since other pages may share them; run
 * pruneUnreachable on the document that is saved.
 */
export function redactPageText(page: PDFPage, marks: Rect[]): { ok: true } | Unsupported {
  const content = readPageContent(page)
  if (isUnsupported(content)) return no(phrase(content.why))
  const model = modelOf(content, page)
  if (isUnsupported(model)) return model
  const blocked = blocker(model, marks, content, page.node.context)
  if (blocked) return no(blocked)
  const end = closing(model)
  if (typeof end !== 'string') return end

  const drop = new Set(model.glyphs.filter((g) => underMark(g, marks)))
  const removed = drop.size > 0 ? dropGlyphs(model, drop) : []
  if (isUnsupported(removed)) return no(phrase(removed.why))
  const stripped = standIns(model, drop, marks)
  if (isUnsupported(stripped)) return stripped
  let bytes = splice(content.bytes, [...removed, ...stripped])

  const after = modelOf({ ...content, bytes }, page)
  if (isUnsupported(after)) return after
  bytes = splice(bytes, unusedFonts(after, content.resources))

  const drawing = concat([ascii('q\n'), bytes, ascii('\n' + end + 'Q\n'), blackBoxes(marks)])
  const final = modelOf({ ...content, bytes: drawing }, page)
  if (isUnsupported(final)) return final
  // The first check: following the new drawing again, no glyph is left under a mark.
  if (final.glyphs.some((g) => underMark(g, marks))) return no('the check after removing the text still found text under a mark')

  const leaf = page.node
  for (const key of INHERITED) {
    const v = leaf.getInheritableAttribute(N(key))
    if (v !== undefined && !leaf.has(N(key))) leaf.set(N(key), v)
  }
  setPageContent(page, drawing)
  trimResources(page, final.used)
  for (const key of leaf.keys()) if (!PAGE_KEYS.has(key.decodeText())) leaf.delete(key)
  // The transparency group keeps only what a group means; anything else in it could be private data.
  const group = leaf.lookup(N('Group'))
  if (group instanceof PDFDict) {
    const clean = leaf.context.obj({}) as unknown as PDFDict
    for (const key of GROUP_KEYS) {
      const v = group.get(N(key))
      if (v !== undefined) clean.set(N(key), v)
    }
    leaf.set(N('Group'), clean)
  } else leaf.delete(N('Group'))
  return { ok: true }
}

/**
 * Gives an unmarked page its own /Resources holding only the names its drawing uses (forms without resources of
 * their own and Type3 glyph procedures included), so that a picture, form or font listed in resources it shares or
 * inherits but never draws doesn't come along: it may be what was under a mark on another page. A page whose
 * drawing can't be read keeps its resources.
 */
export function keepDrawnResources(page: PDFPage): void {
  const content = readPageContent(page)
  if (isUnsupported(content)) return
  const ctx = page.node.context
  const used: Record<ResourceKind, Set<string>> = { Font: new Set(), XObject: new Set(), ExtGState: new Set(), Properties: new Set(), Shading: new Set(), Pattern: new Set(), ColorSpace: new Set() }
  const seen = new Set<PDFObject>()
  const follow = (s: PDFObject | undefined, res: PDFDict | undefined, depth: number): void => {
    if (!(s instanceof PDFStream) || seen.has(s) || depth > 12) return
    seen.add(s)
    const c = formContent(s, res)
    if (!isUnsupported(c) && c.resources === res) scan(c.bytes, depth + 1) // only drawings that use the page's resources
  }
  const scan = (bytes: Uint8Array, depth: number): void => {
    for (const op of parseOps(bytes)) {
      const a = op.args
      const name = (o: Operand | undefined): string | undefined => (isName(o) ? o.name : undefined)
      const add = (kind: ResourceKind, n: string | undefined): void => {
        if (n !== undefined) used[kind].add(n)
      }
      switch (op.op) {
        case 'Tf': {
          add('Font', name(a[0]))
          const f = name(a[0]) === undefined ? undefined : dictIn(content.resources, 'Font', name(a[0]) as string)
          const procs = f?.lookup(N('CharProcs'))
          if (procs instanceof PDFDict && !(f?.lookup(N('Resources')) instanceof PDFDict)) for (const [, p] of procs.entries()) follow(ctx.lookup(p), content.resources, depth)
          break
        }
        case 'Do': {
          add('XObject', name(a[0]))
          const cat = content.resources?.lookup(N('XObject'))
          const x = cat instanceof PDFDict && name(a[0]) !== undefined ? cat.lookup(N(name(a[0]) as string)) : undefined
          if (x instanceof PDFStream && x.dict.lookup(N('Subtype'))?.toString() === '/Form') follow(x, content.resources, depth)
          break
        }
        case 'gs':
          add('ExtGState', name(a[0]))
          break
        case 'sh':
          add('Shading', name(a[0]))
          break
        case 'cs':
        case 'CS':
          add('ColorSpace', name(a[0]))
          break
        case 'scn':
        case 'SCN':
          add('Pattern', name(a[a.length - 1]))
          break
        case 'BDC':
        case 'DP':
          add('Properties', name(a[1]))
          break
        case 'BI':
          add('ColorSpace', name(inlineEntry((op as InlineImage).dict, 'ColorSpace') ?? inlineEntry((op as InlineImage).dict, 'CS')))
          break
      }
    }
  }
  scan(content.bytes, 0)
  trimResources(page, used)
}
