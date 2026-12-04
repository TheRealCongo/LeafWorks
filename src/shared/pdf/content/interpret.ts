// Following a page's drawing operators through the graphics and text state: where every glyph sits (its box in user
// space, the same space as pdf.js text and RedactionMark.rect), how far it moves the pen, and where pictures,
// forms, shadings and painted paths land. Nothing is changed; the result says exactly which bytes drew what.

import { PDFArray, PDFDict, PDFName, PDFNumber, PDFStream } from 'pdf-lib'
import type { PDFContext, PDFObject } from 'pdf-lib'
import type { Rect } from '../types'
import { fontInfo, type FontInfo } from './fontInfo'
import { formContent, isUnsupported, no, type PageContent, type Unsupported } from './stream'
import { inlineEntry, isDict, isName, isStr, parseOps, type InlineImage, type Op, type Operand, type PdfStr } from './syntax'

export type Matrix = [number, number, number, number, number, number]

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

/** First `m`, then `c`: the matrix that does both to a point. */
export const compose = (m: Matrix, c: Matrix): Matrix => [
  m[0] * c[0] + m[1] * c[2],
  m[0] * c[1] + m[1] * c[3],
  m[2] * c[0] + m[3] * c[2],
  m[2] * c[1] + m[3] * c[3],
  m[4] * c[0] + m[5] * c[2] + c[4],
  m[4] * c[1] + m[5] * c[3] + c[5]
]

export const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]

/** The text state: Tc, Tw, Th (Tz / 100), TL, Ts, Tr, the font and its size, and the text and line matrices. */
export interface TextState {
  Tc: number
  Tw: number
  Th: number
  TL: number
  Ts: number
  Tr: number
  font?: FontInfo
  size: number
  tm: Matrix
  tlm: Matrix
}

export interface Glyph {
  /** The index in `ops` of the operator that drew it (for a glyph inside a form, the form's Do). */
  op: number
  /** For TJ, the index of its string in the array; for Tj, ' and ", 0 (the op's one string). */
  item: number
  /** Where the glyph's code starts in that string's bytes, and how many bytes it has. */
  at: number
  len: number
  code: number
  /** The text the code stands for ('' when the font doesn't say). */
  text: string
  /** The glyph's box in user space, from descent to ascent and across its width. */
  box: Rect
  /** How far the glyph moves the pen, in text space, with Tc, Tw (on single-byte code 32) and Th. */
  advance: number
  font: FontInfo
  size: number
  render: number
  /** Painted in a Pattern colour space. */
  pattern: boolean
  /** Painted under an ExtGState soft mask. */
  smask: boolean
  /** The text rendering matrix at the glyph: its origin is trm[4], trm[5]. */
  trm: Matrix
  /** The marked-content id it sits in, when there is one. */
  mcid?: number
  /** The XObject names leading to it, when it was drawn inside a form ("Fm1/Fm2"). */
  form?: string
}

export interface Painted {
  kind: 'image' | 'inline-image' | 'form' | 'shading' | 'fill' | 'stroke'
  op: number
  box: Rect
  /** The XObject or shading name, when it has one. */
  name?: string
  pattern: boolean
  smask: boolean
  form?: string
}

/** A marked-content span: BMC or BDC at `begin`, its EMC at `end` (op indexes). */
export interface Marked {
  begin: number
  end: number
  tag: string
  props?: Record<string, Operand>
  /** The /Properties resource name, when the properties are named rather than written inline. */
  named?: string
  actualText: boolean
  alt: boolean
  expansion: boolean
}

export type ResourceKind = 'Font' | 'XObject' | 'ExtGState' | 'Properties' | 'Shading' | 'Pattern' | 'ColorSpace'

export interface PageModel {
  ops: Op[]
  glyphs: Glyph[]
  painted: Painted[]
  marked: Marked[]
  /** The resource names the drawing uses, per category. */
  used: Record<ResourceKind, Set<string>>
  /** The transform and text state in force just before an op runs. */
  stateBefore(op: number): { ctm: Matrix; text: TextState }
  /** Things that are odd but not fatal, in plain words. */
  problems: string[]
}

export interface InterpretOptions {
  /** 'box' (the default) records a form XObject as one box; 'enter' also follows the drawing inside it. */
  forms?: 'box' | 'enter'
}

interface GState {
  ctm: Matrix
  Tc: number
  Tw: number
  Th: number
  TL: number
  Ts: number
  Tr: number
  font?: FontInfo | Unsupported
  size: number
  fillPattern: boolean
  strokePattern: boolean
  smask: boolean
  lineWidth: number
  clip: Rect | null
}

/** Every operator PDF defines for content streams. */
export const KNOWN_OPS = new Set(
  (
    'b B b* B* BDC BI BMC BT BX c cm CS cs d d0 d1 Do DP EI EMC ET EX f F f* G g gs h i ID j J K k l m M MP n q Q re RG rg ri ' +
    's S SC sc SCN scn sh T* Tc Td TD Tf Tj TJ TL Tm Tr Ts Tw Tz v w W W* y \' "'
  ).split(' ')
)

const N = (n: string): PDFName => PDFName.of(n)

const EVERYWHERE: Rect = { x: -1e7, y: -1e7, w: 2e7, h: 2e7 }

function boxOf(points: [number, number][]): Rect {
  const xs = points.map((p) => p[0])
  const ys = points.map((p) => p[1])
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }
}

function intersect(a: Rect | null, b: Rect): Rect {
  if (!a) return b
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  return { x, y, w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x), h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y) }
}

const unitSquare = (m: Matrix): Rect => boxOf([apply(m, 0, 0), apply(m, 1, 0), apply(m, 0, 1), apply(m, 1, 1)])

const num = (o: Operand | undefined): number => (typeof o === 'number' ? o : 0)

const numbers = (o: PDFObject | undefined, ctx: PDFContext): number[] | undefined => {
  const v = o === undefined ? undefined : ctx.lookup(o)
  if (!(v instanceof PDFArray)) return undefined
  return v.asArray().map((x) => {
    const n = ctx.lookup(x)
    return n instanceof PDFNumber ? n.asNumber() : 0
  })
}

class Run {
  readonly glyphs: Glyph[] = []
  readonly painted: Painted[] = []
  readonly marked: Marked[] = []
  readonly problems: string[] = []
  private readonly fonts = new Map<PDFObject, FontInfo | Unsupported>()

  constructor(
    readonly ctx: PDFContext,
    readonly opts: InterpretOptions,
    readonly used: Record<ResourceKind, Set<string>> = {
      Font: new Set(),
      XObject: new Set(),
      ExtGState: new Set(),
      Properties: new Set(),
      Shading: new Set(),
      Pattern: new Set(),
      ColorSpace: new Set()
    }
  ) {}

  resource(res: PDFDict | undefined, kind: ResourceKind, name: string): PDFObject | undefined {
    const cat = res?.lookup(N(kind))
    if (!(cat instanceof PDFDict)) return undefined
    const raw = cat.get(N(name))
    return raw === undefined ? undefined : this.ctx.lookup(raw)
  }

  font(dict: PDFDict, name: string): FontInfo | Unsupported {
    let f = this.fonts.get(dict)
    if (!f) {
      f = fontInfo(name, dict, this.ctx)
      this.fonts.set(dict, f)
    }
    return f
  }

  problem(why: string): void {
    if (!this.problems.includes(why)) this.problems.push(why)
  }
}

/** Is a colour space (by its cs/CS operand) a Pattern space? */
function isPatternSpace(run: Run, res: PDFDict | undefined, o: Operand | undefined): boolean {
  if (!isName(o)) return false
  if (o.name === 'Pattern') return true
  if (/^Device(Gray|RGB|CMYK)$/.test(o.name)) return false
  run.used.ColorSpace.add(o.name)
  const cs = run.resource(res, 'ColorSpace', o.name)
  if (cs instanceof PDFName) return cs.decodeText() === 'Pattern'
  if (cs instanceof PDFArray) {
    const head = run.ctx.lookup(cs.get(0))
    return head instanceof PDFName && head.decodeText() === 'Pattern'
  }
  return false
}

interface Frame {
  ops: Op[]
  /** Op index to report for everything drawn here (the page's own index, or the Do that entered a form). */
  at: (i: number) => number
  form?: string
  states?: { ctm: Matrix; text: TextState }[]
}

/** Follows one content stream (the page, or a form when entering forms). Returns Unsupported for a font it can't read. */
function walk(run: Run, content: PageContent, gs0: GState, frame: Frame, depth: number): Unsupported | undefined {
  const res = content.resources
  const { ops } = frame
  const stack: GState[] = []
  let g: GState = { ...gs0 }
  let tm: Matrix = IDENTITY
  let tlm: Matrix = IDENTITY
  let inText = false
  let compat = 0
  let path: [number, number][] = []
  let pendingClip = false
  const open: Marked[] = []
  const mcids: (number | undefined)[] = []
  let snapshot: { ctm: Matrix; text: TextState } | null = null

  const textState = (): TextState => {
    const f = g.font && !isUnsupported(g.font) ? g.font : undefined
    return { Tc: g.Tc, Tw: g.Tw, Th: g.Th, TL: g.TL, Ts: g.Ts, Tr: g.Tr, ...(f ? { font: f } : {}), size: g.size, tm: inText ? tm : IDENTITY, tlm: inText ? tlm : IDENTITY }
  }

  const textPattern = (): boolean => {
    const fills = g.Tr === 0 || g.Tr === 2 || g.Tr === 4 || g.Tr === 6
    const strokes = g.Tr === 1 || g.Tr === 2 || g.Tr === 5 || g.Tr === 6
    return (fills && g.fillPattern) || (strokes && g.strokePattern)
  }

  const show = (s: PdfStr, i: number, item: number): Unsupported | undefined => {
    const font = g.font
    if (!font) return no('Text on this page is drawn without choosing a font first.')
    if (isUnsupported(font)) return font
    if (g.size === 0 || g.Th === 0) return no('Text on this page is drawn at size zero, which LeafWorks can’t place.')
    const mcid = mcids.length > 0 ? mcids[mcids.length - 1] : undefined
    for (const c of font.split(s)) {
      const w0 = font.width(c.code)
      const trm = compose(compose([g.size * g.Th, 0, 0, g.size, 0, g.Ts], tm), g.ctm)
      const k = 1 / 1000
      const corners: [number, number][] = [
        apply(trm, 0, font.descent * k),
        apply(trm, w0 * k, font.descent * k),
        apply(trm, 0, font.ascent * k),
        apply(trm, w0 * k, font.ascent * k)
      ]
      const space = c.len === 1 && c.code === 32 ? g.Tw : 0
      const advance = ((w0 / 1000) * g.size + g.Tc + space) * g.Th
      const glyph: Glyph = {
        op: frame.at(i),
        item,
        at: c.at,
        len: c.len,
        code: c.code,
        text: font.unicode(c.code) ?? '',
        box: boxOf(corners),
        advance,
        font,
        size: g.size,
        render: g.Tr,
        pattern: textPattern(),
        smask: g.smask,
        trm
      }
      if (mcid !== undefined) glyph.mcid = mcid
      if (frame.form) glyph.form = frame.form
      run.glyphs.push(glyph)
      tm = compose([1, 0, 0, 1, advance, 0], tm)
    }
    return undefined
  }

  const paint = (kind: Painted['kind'], i: number, box: Rect, extra: Partial<Painted> = {}): void => {
    const p: Painted = { kind, op: frame.at(i), box, pattern: false, smask: g.smask, ...extra }
    if (frame.form) p.form = frame.form
    run.painted.push(p)
  }

  const nextLine = (tx: number, ty: number): void => {
    tlm = compose([1, 0, 0, 1, tx, ty], tlm)
    tm = tlm
  }

  for (let i = 0; i < ops.length; i++) {
    if (frame.states) {
      if (!snapshot) snapshot = { ctm: g.ctm, text: textState() }
      frame.states.push(snapshot)
    }
    const { op, args } = ops[i]
    let changed = true
    switch (op) {
      case 'q':
        stack.push({ ...g })
        break
      case 'Q':
        if (stack.length === 0) run.problem('The page restores the graphics state more often than it saves it.')
        else g = stack.pop() as GState
        break
      case 'cm':
        g.ctm = compose(args.map(num) as Matrix, g.ctm)
        break
      case 'w':
        g.lineWidth = num(args[0])
        break
      case 'gs': {
        const name = isName(args[0]) ? args[0].name : ''
        run.used.ExtGState.add(name)
        const d = run.resource(res, 'ExtGState', name)
        if (d instanceof PDFDict) {
          const sm = d.get(N('SMask'))
          if (sm !== undefined) {
            const v = run.ctx.lookup(sm)
            g.smask = !(v instanceof PDFName && v.decodeText() === 'None')
          }
          const lw = d.lookup(N('LW'))
          if (lw instanceof PDFNumber) g.lineWidth = lw.asNumber()
          const f = d.lookup(N('Font'))
          if (f instanceof PDFArray) {
            const fd = run.ctx.lookup(f.get(0))
            const size = run.ctx.lookup(f.get(1))
            if (fd instanceof PDFDict) g.font = run.font(fd, name)
            if (size instanceof PDFNumber) g.size = size.asNumber()
          }
        }
        break
      }
      case 'cs':
        g.fillPattern = isPatternSpace(run, res, args[0])
        break
      case 'CS':
        g.strokePattern = isPatternSpace(run, res, args[0])
        break
      case 'scn':
      case 'SCN': {
        const last = args[args.length - 1]
        if (isName(last)) {
          run.used.Pattern.add(last.name)
          if (op === 'scn') g.fillPattern = true
          else g.strokePattern = true
        }
        break
      }
      case 'g':
      case 'rg':
      case 'k':
        g.fillPattern = false
        break
      case 'G':
      case 'RG':
      case 'K':
        g.strokePattern = false
        break
      case 'BT':
        inText = true
        tm = IDENTITY
        tlm = IDENTITY
        break
      case 'ET':
        inText = false
        break
      case 'Tf': {
        const name = isName(args[0]) ? args[0].name : ''
        run.used.Font.add(name)
        const d = run.resource(res, 'Font', name)
        g.font = d instanceof PDFDict ? run.font(d, name) : no(`Text on this page uses a font (${name}) that is missing from the file.`)
        g.size = num(args[1])
        break
      }
      case 'Tc':
        g.Tc = num(args[0])
        break
      case 'Tw':
        g.Tw = num(args[0])
        break
      case 'Tz':
        g.Th = num(args[0]) / 100
        break
      case 'TL':
        g.TL = num(args[0])
        break
      case 'Ts':
        g.Ts = num(args[0])
        break
      case 'Tr':
        g.Tr = num(args[0])
        break
      case 'Td':
        nextLine(num(args[0]), num(args[1]))
        break
      case 'TD':
        g.TL = -num(args[1])
        nextLine(num(args[0]), num(args[1]))
        break
      case 'Tm':
        tlm = args.map(num) as Matrix
        tm = tlm
        break
      case 'T*':
        nextLine(0, -g.TL)
        break
      case 'Tj':
      case "'":
      case '"': {
        if (op === '"') {
          g.Tw = num(args[0])
          g.Tc = num(args[1])
        }
        if (op !== 'Tj') nextLine(0, -g.TL)
        const s = args[args.length - 1]
        if (isStr(s)) {
          const bad = show(s, i, 0)
          if (bad) return bad
        }
        break
      }
      case 'TJ': {
        const arr = Array.isArray(args[0]) ? args[0] : []
        for (let k = 0; k < arr.length; k++) {
          const el = arr[k]
          if (isStr(el)) {
            const bad = show(el, i, k)
            if (bad) return bad
          } else if (typeof el === 'number') tm = compose([1, 0, 0, 1, (-el / 1000) * g.size * g.Th, 0], tm)
        }
        break
      }
      case 'Do': {
        const name = isName(args[0]) ? args[0].name : ''
        run.used.XObject.add(name)
        const x = run.resource(res, 'XObject', name)
        if (!(x instanceof PDFStream)) {
          run.problem(`The page draws a picture or form (${name}) that is missing from the file.`)
          break
        }
        const sub = x.dict.lookup(N('Subtype'))
        const kind = sub instanceof PDFName ? sub.decodeText() : ''
        if (kind === 'Image') {
          const mask = x.dict.lookup(N('ImageMask'))
          paint('image', i, unitSquare(g.ctm), { name, pattern: mask !== undefined && mask.toString() === 'true' && g.fillPattern })
        } else if (kind === 'Form') {
          const matrix = (numbers(x.dict.get(N('Matrix')), run.ctx) ?? IDENTITY) as Matrix
          const bbox = numbers(x.dict.get(N('BBox')), run.ctx) ?? [0, 0, 0, 0]
          const m = compose(matrix.length === 6 ? matrix : IDENTITY, g.ctm)
          const box = boxOf([apply(m, bbox[0], bbox[1]), apply(m, bbox[2], bbox[1]), apply(m, bbox[0], bbox[3]), apply(m, bbox[2], bbox[3])])
          paint('form', i, box, { name })
          if (run.opts.forms !== 'enter' && !(x.dict.lookup(N('Resources')) instanceof PDFDict) && depth <= 12) {
            // A form without resources of its own draws with these: note the names it uses (for trimResources).
            const inner = formContent(x, res)
            if (!isUnsupported(inner)) {
              const names = new Run(run.ctx, run.opts, run.used)
              walk(names, inner, { ...g, ctm: m }, { ops: parseOps(inner.bytes), at: () => frame.at(i) }, depth + 1)
            }
          }
          if (run.opts.forms === 'enter') {
            if (depth > 12) {
              run.problem('Forms on this page are nested too deeply to follow.')
              break
            }
            const inner = formContent(x, res)
            if (isUnsupported(inner)) {
              run.problem(inner.why)
              break
            }
            const at = frame.at(i)
            const path = frame.form ? `${frame.form}/${name}` : name
            const failed = walk(run, inner, { ...g, ctm: m, clip: intersect(g.clip, box) }, { ops: parseOps(inner.bytes), at: () => at, form: path }, depth + 1)
            if (failed) return failed
          }
        } else if (kind === 'PS') run.problem('The page holds PostScript code, which LeafWorks can’t follow.')
        break
      }
      case 'BI': {
        const img = ops[i] as InlineImage
        const mask = inlineEntry(img.dict, 'ImageMask')
        const cs = inlineEntry(img.dict, 'ColorSpace')
        if (isName(cs) && !/^(G|RGB|CMYK|I|Device(Gray|RGB|CMYK)|Indexed)$/.test(cs.name)) run.used.ColorSpace.add(cs.name)
        paint('inline-image', i, unitSquare(g.ctm), { pattern: mask === true && g.fillPattern })
        break
      }
      case 'sh': {
        const name = isName(args[0]) ? args[0].name : ''
        run.used.Shading.add(name)
        paint('shading', i, g.clip ?? EVERYWHERE, { name })
        break
      }
      case 'm':
      case 'l':
        path.push(apply(g.ctm, num(args[0]), num(args[1])))
        changed = false
        break
      case 'c':
      case 'v':
      case 'y':
        for (let k = 0; k + 1 < args.length; k += 2) path.push(apply(g.ctm, num(args[k]), num(args[k + 1])))
        changed = false
        break
      case 're': {
        const [x, y, w, h] = args.map(num)
        path.push(apply(g.ctm, x, y), apply(g.ctm, x + w, y), apply(g.ctm, x, y + h), apply(g.ctm, x + w, y + h))
        changed = false
        break
      }
      case 'h':
        changed = false
        break
      case 'W':
      case 'W*':
        pendingClip = true
        changed = false
        break
      case 'f':
      case 'F':
      case 'f*':
      case 'B':
      case 'B*':
      case 'b':
      case 'b*':
      case 'S':
      case 's':
      case 'n': {
        if (path.length > 0) {
          const box = boxOf(path)
          if (op !== 'S' && op !== 's' && op !== 'n') paint('fill', i, box, { pattern: g.fillPattern })
          if (op === 'S' || op === 's' || op === 'B' || op === 'B*' || op === 'b' || op === 'b*') {
            const half = (Math.max(g.lineWidth, 0) / 2) * Math.sqrt(Math.abs(g.ctm[0] * g.ctm[3] - g.ctm[1] * g.ctm[2]))
            paint('stroke', i, { x: box.x - half, y: box.y - half, w: box.w + 2 * half, h: box.h + 2 * half }, { pattern: g.strokePattern })
          }
          if (pendingClip) g.clip = intersect(g.clip, box)
        }
        path = []
        pendingClip = false
        break
      }
      case 'BMC':
      case 'BDC': {
        const tag = isName(args[0]) ? args[0].name : ''
        const m: Marked = { begin: frame.at(i), end: -1, tag, actualText: false, alt: false, expansion: false }
        let keys: string[] = []
        let mcid: number | undefined
        if (op === 'BDC') {
          const p = args[1]
          if (isDict(p)) {
            m.props = p.dict
            keys = Object.keys(p.dict)
            if (typeof p.dict.MCID === 'number') mcid = p.dict.MCID
          } else if (isName(p)) {
            m.named = p.name
            run.used.Properties.add(p.name)
            const d = run.resource(res, 'Properties', p.name)
            if (d instanceof PDFDict) {
              keys = d.keys().map((k) => k.decodeText())
              const v = d.lookup(N('MCID'))
              if (v instanceof PDFNumber) mcid = v.asNumber()
            }
          }
        }
        m.actualText = keys.includes('ActualText')
        m.alt = keys.includes('Alt')
        m.expansion = keys.includes('E')
        open.push(m)
        mcids.push(mcid ?? (mcids.length > 0 ? mcids[mcids.length - 1] : undefined))
        run.marked.push(m)
        break
      }
      case 'EMC': {
        const m = open.pop()
        mcids.pop()
        if (m) m.end = frame.at(i)
        else run.problem('The page ends more marked-content sections than it starts.')
        break
      }
      case 'BX':
        compat++
        break
      case 'EX':
        compat = Math.max(0, compat - 1)
        break
      case 'PS':
        run.problem('The page holds PostScript code, which LeafWorks can’t follow.')
        break
      default:
        if (!KNOWN_OPS.has(op) && compat === 0) run.problem(`The page uses an operator PDF doesn’t define (${op}).`)
        changed = false
    }
    if (changed) snapshot = null
  }
  for (const m of open) m.end = ops.length > 0 ? frame.at(ops.length - 1) : 0
  if (open.length > 0) run.problem('A marked-content section on this page is never closed.')
  return undefined
}

/**
 * What a page's drawing does, op by op: glyph boxes and advances, painted boxes, marked content, the resource
 * names it uses and the state before every op. Unsupported when text is drawn in a font that can't be read.
 */
export function interpret(content: PageContent, ctx: PDFContext, opts: InterpretOptions = {}): PageModel | Unsupported {
  const run = new Run(ctx, opts)
  const ops = parseOps(content.bytes)
  const states: { ctm: Matrix; text: TextState }[] = []
  const start: GState = {
    ctm: IDENTITY,
    Tc: 0,
    Tw: 0,
    Th: 1,
    TL: 0,
    Ts: 0,
    Tr: 0,
    size: 0,
    fillPattern: false,
    strokePattern: false,
    smask: false,
    lineWidth: 1,
    clip: null
  }
  const bad = walk(run, content, start, { ops, at: (i) => i, states }, 0)
  if (bad) return bad
  return {
    ops,
    glyphs: run.glyphs,
    painted: run.painted,
    marked: run.marked,
    used: run.used,
    stateBefore: (op) => states[op] ?? { ctm: IDENTITY, text: { Tc: 0, Tw: 0, Th: 1, TL: 0, Ts: 0, Tr: 0, size: 0, tm: IDENTITY, tlm: IDENTITY } },
    problems: run.problems
  }
}
