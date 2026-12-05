// PDF/A-2 for PDFs from elsewhere: checkPdfA says what a file needs and what stops it, convertToPdfA writes a
// PDF/A-2b copy (2u when every font maps to Unicode), and keepPdfA saves an edited PDF/A file as PDF/A again when it
// can, or takes its claim out when it can't. Each fix and each blocker is one plain sentence. LeafWorks' own exports
// use toPdfA (pdfa.ts), which needs none of this.
//
// A conversion, in order: draws missing appearances; keeps /N appearances only and makes every annotation print;
// removes scripts, forbidden actions, XFA, attachments and links to outside content; fixes picture, form and
// graphics-state keys and recodes LZW to Flate; embeds missing fonts whole (the font itself, or its metric-compatible
// substitute, under the font licence rules), keeping their encoding and widths; gives device colours the output intent
// doesn't cover a default colour space; then replaces the XMP and lets pdf-lib's convertToPDFA write the claim, the
// output intent and the ID. Converting last matters: pdf-lib keeps the XMP in sync only in the session that converted.

import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, StandardFontEmbedder, StandardFonts, decodePDFRawStream, getDefaultSRGBProfile } from 'pdf-lib'
import type { PDFContext, PDFObject } from 'pdf-lib'
import type { Font } from '@cantoo/fontkit'
import { cmykProfile } from './cmykProfile'
import { contentUse, parseOps, readStream, type FontInfo, type UsedFont } from './content'
import { encodingTable, glyphUnicode, type EncodingTable } from './content/encodings'
import { KNOWN_OPS } from './content/interpret'
import { isUnsupported } from './content/stream'
import { inlineEntry, isInline, isName, num } from './content/syntax'
import { PdfError } from './errors'
import { claimsPdfA, extractFace, openEmbeddedProgram, unicodeOf, widthsAgree } from './fontEmbed'
import { loadFontkit, parseFontName, resolveFont } from './fonts'
import { loadPdf, subtypeOf } from './load'
import { pruneUnreachable } from './prune'
import { actionName, countNames } from './sanitize'
import { pdfSafe } from './winAnsi'

export type PdfALevel = '2b' | '2u'

/** One fix or blocker in plain words ("Embedded Helvetica as Liberation Sans"), and where in the file ("pages 1-3"). */
export interface PdfAItem {
  what: string
  where?: string
}

export interface PdfAReport {
  /** What a conversion changes. */
  fixes: PdfAItem[]
  /** What stops the file from becoming PDF/A; any one means no conversion. */
  blockers: PdfAItem[]
  /** Every font used maps its characters to Unicode, so PDF/A-2u can be offered. */
  unicodeOk: boolean
  /** The PDF/A claim the file makes now ("PDF/A-1b"), or null. */
  claimed: string | null
}

const N = (k: string): PDFName => PDFName.of(k)
const nameOf = (o: PDFObject | undefined): string | undefined => (o instanceof PDFName ? o.decodeText() : undefined)
const numOf = (o: PDFObject | undefined): number | undefined => (o instanceof PDFNumber ? o.asNumber() : undefined)
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** "page 2", "pages 1-3", "pages 1, 4 and 6-7". */
export function pagesText(pages: Iterable<number>): string | undefined {
  const s = [...new Set(pages)].sort((a, b) => a - b)
  if (!s.length) return undefined
  const runs: string[] = []
  for (let i = 0; i < s.length; ) {
    let j = i
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++
    runs.push(j > i ? `${s[i]}-${s[j]}` : `${s[i]}`)
    i = j + 1
  }
  const list = runs.length > 1 ? `${runs.slice(0, -1).join(', ')} and ${runs[runs.length - 1]}` : runs[0]
  return `${s.length === 1 ? 'page' : 'pages'} ${list}`
}

// ---------------------------------------------------------------- the run

interface Intent {
  profile: Uint8Array
  components: 1 | 3 | 4
  id: string
}

interface Run {
  doc: PDFDocument
  ctx: PDFContext
  /** Checking only: work out every fix but write no font programs. */
  dry: boolean
  fixes: PdfAItem[]
  blockers: PdfAItem[]
  unicodeOk: boolean
  /** The file's own output intent, kept when it has a usable profile (a PDF/X file's CMYK one). */
  intent: Intent | null
  /** Fonts that need a ToUnicode map written for PDF/A-2u, with the map. */
  toUnicode: { dict: PDFDict; map: Map<number, string> }[]
}

function add(list: PdfAItem[], what: string, where?: string): void {
  if (!list.some((i) => i.what === what && i.where === where)) list.push(where ? { what, where } : { what })
}

/** Every dictionary in the file: indirect ones, stream dictionaries, and direct ones inside them. */
function allDicts(doc: PDFDocument): PDFDict[] {
  const out: PDFDict[] = []
  const seen = new Set<PDFDict>()
  const visit = (o: PDFObject | undefined, depth: number): void => {
    if (o === undefined || o instanceof PDFRef || depth > 40) return
    if (o instanceof PDFArray) {
      for (const v of o.asArray()) visit(v, depth + 1)
      return
    }
    const d = o instanceof PDFStream ? o.dict : o instanceof PDFDict ? o : undefined
    if (!d || seen.has(d)) return
    seen.add(d)
    out.push(d)
    for (const [, v] of d.entries()) visit(v, depth + 1)
  }
  for (const [, obj] of doc.context.enumerateIndirectObjects()) visit(obj, 0)
  return out
}

function streamsOf(doc: PDFDocument): [PDFRef, PDFStream][] {
  return doc.context.enumerateIndirectObjects().filter((e): e is [PDFRef, PDFStream] => e[1] instanceof PDFStream)
}

// ---------------------------------------------------------------- opening, claims

const LOCKED = "This PDF's owner protected it with a password and limits what may be done with it, so LeafWorks can't make it PDF/A."

/** The file opened for PDF/A work: an encrypted file (one whose owner limited it stays encrypted) is refused. */
async function open(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    return await loadPdf(bytes)
  } catch (e) {
    if (e instanceof PdfError && e.code === 'encrypted') throw new PdfError('pdfa', LOCKED)
    throw e
  }
}

function claimText(doc: PDFDocument): string | null {
  const c = claimsPdfA(doc)
  return c ? `PDF/A-${c.part}${c.level.toLowerCase()}` : null
}

/**
 * Takes the PDF/A claim (pdfaid part, conformance, amendment, revision) out of the file's XMP, keeping the rest.
 * Returns whether there was one. A file must never claim a standard it fails, and PDF/A files can't be encrypted.
 */
export function dropPdfAClaim(doc: PDFDocument): boolean {
  const ref = doc.catalog.get(N('Metadata'))
  const meta = doc.catalog.lookup(N('Metadata'))
  if (!(meta instanceof PDFStream)) return false
  // XMP that can't be read makes no claim anyone can read (pdf-lib's own check can't either), so it stays as it is.
  const raw = readStream(meta)
  if (isUnsupported(raw)) return false
  let text = new TextDecoder('utf-8').decode(raw)
  const prefixes = new Set([...text.matchAll(/xmlns:([\w.-]+)\s*=\s*["']http:\/\/www\.aiim\.org\/pdfa\/ns\/id\/["']/g)].map((m) => m[1]))
  prefixes.add('pdfaid')
  const before = text
  for (const p of prefixes) {
    const key = `${p}:(?:part|conformance|amd|rev|corr)`
    text = text
      .replace(new RegExp(`\\s${key}\\s*=\\s*("[^"]*"|'[^']*')`, 'g'), '')
      .replace(new RegExp(`<(${key})\\b[^>]*/>`, 'g'), '')
      .replace(new RegExp(`<(${key})\\b[^>]*>[\\s\\S]*?</\\1>`, 'g'), '')
  }
  if (text === before) return false
  const stream = doc.context.stream(new TextEncoder().encode(text), { Type: 'Metadata', Subtype: 'XML' })
  if (ref instanceof PDFRef) doc.context.assign(ref, stream)
  else doc.catalog.set(N('Metadata'), doc.context.register(stream))
  return true
}

/** The file's own output intent when its profile can be reused (one, three or four colour components). */
function intentOf(doc: PDFDocument): Intent | null {
  const list = doc.catalog.lookup(N('OutputIntents'))
  if (!(list instanceof PDFArray)) return null
  const found: (Intent & { pdfa: boolean })[] = []
  for (const item of list.asArray()) {
    const d = doc.context.lookup(item)
    if (!(d instanceof PDFDict)) continue
    const prof = d.lookup(N('DestOutputProfile'))
    if (!(prof instanceof PDFStream)) continue
    const n = numOf(prof.dict.lookup(N('N')))
    if (n !== 1 && n !== 3 && n !== 4) continue
    const bytes = readStream(prof)
    if (isUnsupported(bytes) || bytes.length < 128) continue
    const idObj = d.lookup(N('OutputConditionIdentifier'))
    const id = idObj instanceof PDFString || idObj instanceof PDFHexString ? idObj.decodeText() : 'Custom'
    found.push({ profile: bytes, components: n, id: id || 'Custom', pdfa: nameOf(d.lookup(N('S'))) === 'GTS_PDFA1' })
  }
  const pick = found.find((f) => f.pdfa) ?? found[0]
  return pick ? { profile: pick.profile, components: pick.components, id: pick.id } : null
}

// ---------------------------------------------------------------- annotations

/** The annotation types ISO 32000-1 defines that PDF/A-2 allows (not 3D, Sound, Screen, Movie; FileAttachment goes with the attachments). */
const ALLOWED_ANNOTS = new Set(['Text', 'Link', 'FreeText', 'Line', 'Square', 'Circle', 'Polygon', 'PolyLine', 'Highlight', 'Underline', 'Squiggly', 'StrikeOut', 'Stamp', 'Caret', 'Ink', 'Popup', 'Widget', 'PrinterMark', 'TrapNet', 'Watermark', 'Redact'])
/** Invisible, Hidden, NoView, ToggleNoView. */
const HIDING_FLAGS = 1 | 2 | 32 | 256
const PRINT_FLAG = 4

function rectOf(a: PDFDict): [number, number, number, number] | null {
  const r = a.lookup(N('Rect'))
  if (!(r instanceof PDFArray) || r.size() < 4) return null
  const v = r.asArray().map((x) => (x instanceof PDFNumber ? x.asNumber() : 0))
  return [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.max(v[0], v[2]), Math.max(v[1], v[3])]
}

function hasLook(ctx: PDFContext, a: PDFDict): boolean {
  const ap = a.lookup(N('AP'))
  if (!(ap instanceof PDFDict)) return false
  const n = ap.lookup(N('N'))
  if (n instanceof PDFStream) return true
  return n instanceof PDFDict && n.entries().some(([, v]) => ctx.lookup(v) instanceof PDFStream)
}

function numbers(ctx: PDFContext, o: PDFObject | undefined): number[] {
  const v = o === undefined ? undefined : ctx.lookup(o)
  return v instanceof PDFArray ? v.asArray().map((x) => numOf(ctx.lookup(x)) ?? 0) : []
}

/** Fill and stroke operators for an annotation's /C or /IC colour; null for none (an empty array is transparent). */
function colourOps(ctx: PDFContext, o: PDFObject | undefined): { fill: string; stroke: string } | null {
  const c = numbers(ctx, o).map(num).join(' ')
  const n = numbers(ctx, o).length
  if (n === 1) return { fill: `${c} g`, stroke: `${c} G` }
  if (n === 3) return { fill: `${c} rg`, stroke: `${c} RG` }
  if (n === 4) return { fill: `${c} k`, stroke: `${c} K` }
  return null
}

const ellipse = (x0: number, y0: number, x1: number, y1: number): string => {
  const [cx, cy, rx, ry] = [(x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2]
  const k = 0.5523
  const p = (...v: number[]): string => v.map(num).join(' ')
  return (
    `${p(cx + rx, cy)} m ${p(cx + rx, cy + k * ry, cx + k * rx, cy + ry, cx, cy + ry)} c ` +
    `${p(cx - k * rx, cy + ry, cx - rx, cy + k * ry, cx - rx, cy)} c ${p(cx - rx, cy - k * ry, cx - k * rx, cy - ry, cx, cy - ry)} c ` +
    `${p(cx + k * rx, cy - ry, cx + rx, cy - k * ry, cx + rx, cy)} c`
  )
}

let helvetica: StandardFontEmbedder | null = null

type LiteralObject = NonNullable<Parameters<PDFContext['stream']>[1]>

/**
 * An appearance for an annotation that has none, drawn from its own entries: markup from its QuadPoints, shapes from
 * its Rect, lines and ink from their points, a note icon, a free text's words. Other types get an empty appearance.
 */
function drawLook(ctx: PDFContext, a: PDFDict, type: string, rect: [number, number, number, number]): PDFRef {
  const [x0, y0, x1, y1] = rect
  const colour = colourOps(ctx, a.lookup(N('C')))
  const inside = colourOps(ctx, a.lookup(N('IC')))
  const bs = a.lookup(N('BS'))
  const w = (bs instanceof PDFDict ? numOf(bs.lookup(N('W'))) : undefined) ?? 1
  const quads = numbers(ctx, a.lookup(N('QuadPoints')))
  const boxes: [number, number, number, number][] = []
  for (let i = 0; i + 7 < quads.length; i += 8) {
    const xs = [quads[i], quads[i + 2], quads[i + 4], quads[i + 6]]
    const ys = [quads[i + 1], quads[i + 3], quads[i + 5], quads[i + 7]]
    boxes.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)])
  }
  const p = (...v: number[]): string => v.map(num).join(' ')
  const resources: LiteralObject = {}
  let body = ''
  if (type === 'Highlight' && boxes.length) {
    resources['ExtGState'] = { GS0: { Type: 'ExtGState', BM: 'Multiply' } }
    body = `/GS0 gs ${colour?.fill ?? '1 1 0 rg'} ${boxes.map((b) => `${p(b[0], b[1], b[2] - b[0], b[3] - b[1])} re`).join(' ')} f`
  } else if ((type === 'Underline' || type === 'StrikeOut' || type === 'Squiggly') && boxes.length) {
    const at = (b: number[]): number => (type === 'StrikeOut' ? (b[1] + b[3]) / 2 : b[1] + 1)
    body = `${colour?.stroke ?? '0 0 0 RG'} 1 w ${boxes.map((b) => `${p(b[0], at(b))} m ${p(b[2], at(b))} l`).join(' ')} S`
  } else if (type === 'Square' || type === 'Circle') {
    const h = w / 2
    const path = type === 'Square' ? `${p(x0 + h, y0 + h, x1 - x0 - w, y1 - y0 - w)} re` : ellipse(x0 + h, y0 + h, x1 - h, y1 - h)
    const paint = inside && colour ? 'B' : inside ? 'f' : 'S'
    if (colour || inside) body = `${colour?.stroke ?? ''} ${inside?.fill ?? ''} ${num(w)} w ${path} ${paint}`.trim()
  } else if (type === 'Line') {
    const l = numbers(ctx, a.lookup(N('L')))
    if (l.length >= 4) body = `${colour?.stroke ?? '0 0 0 RG'} ${num(w)} w ${p(l[0], l[1])} m ${p(l[2], l[3])} l S`
  } else if (type === 'Ink') {
    const list = a.lookup(N('InkList'))
    const strokes = list instanceof PDFArray ? list.asArray().map((s) => numbers(ctx, s)) : []
    const paths = strokes
      .filter((s) => s.length >= 2)
      .map((s) => `${p(s[0], s[1])} m ${Array.from({ length: Math.floor(s.length / 2) - 1 }, (_, i) => `${p(s[2 * i + 2], s[2 * i + 3])} l`).join(' ')}`)
    if (paths.length) body = `${colour?.stroke ?? '0 0 0 RG'} ${num(w)} w 1 J 1 j ${paths.join(' ')} S`
  } else if (type === 'Text') {
    const size = Math.min(x1 - x0, y1 - y0)
    const lines = [0.7, 0.5, 0.3].map((f) => `${p(x0 + size * 0.2, y0 + size * f)} m ${p(x0 + size * 0.8, y0 + size * f)} l`).join(' ')
    body = `${colour?.fill ?? '1 0.9 0.3 rg'} 0 0 0 RG 0.5 w ${p(x0 + 0.25, y0 + 0.25, size - 0.5, size - 0.5)} re B ${lines} S`
  } else if (type === 'FreeText') {
    const contents = a.lookup(N('Contents'))
    const text = contents instanceof PDFString || contents instanceof PDFHexString ? contents.decodeText() : ''
    const da = a.lookup(N('DA'))
    const size = Number(/([\d.]+)\s+Tf/.exec(da instanceof PDFString ? da.decodeText() : '')?.[1]) || 12
    helvetica ??= StandardFontEmbedder.for(StandardFonts.Helvetica as unknown as Parameters<typeof StandardFontEmbedder.for>[0])
    const shown = text
      .split(/\r\n|\r|\n/)
      .map((line, i) => `${i ? `0 ${num(-size * 1.15)} Td ` : ''}${helvetica!.encodeText(pdfSafe(line)).toString()} Tj`)
      .join(' ')
    resources['Font'] = { Helv: { Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' } }
    if (text) body = `BT /Helv ${num(size)} Tf 0 g ${p(x0 + 2, y1 - size)} Td ${shown} ET`
  }
  return ctx.register(ctx.stream(body, { Type: 'XObject', Subtype: 'Form', BBox: [x0, y0, x1, y1], Resources: resources }))
}

/** Gives every annotation that must have an appearance and has none one: pdf-lib draws form fields, the rest are drawn here. */
function drawMissingLooks(r: Run): void {
  const { doc, ctx } = r
  const lacking: { annot: PDFDict; type: string; rect: [number, number, number, number]; page: number }[] = []
  doc.getPages().forEach((page, i) => {
    const annots = page.node.lookup(N('Annots'))
    if (!(annots instanceof PDFArray)) return
    for (const o of annots.asArray()) {
      const annot = ctx.lookup(o)
      if (!(annot instanceof PDFDict)) continue
      const type = subtypeOf(annot)
      const rect = rectOf(annot)
      // Only a rectangle with no width and no height needs no look.
      if (type === 'Popup' || type === 'Link' || !ALLOWED_ANNOTS.has(type) || !rect || (rect[2] - rect[0] <= 0 && rect[3] - rect[1] <= 0)) continue
      if (!hasLook(ctx, annot)) lacking.push({ annot, type, rect, page: i + 1 })
    }
  })
  if (!lacking.length) return
  if (lacking.some((l) => l.type === 'Widget')) {
    try {
      doc.getForm().updateFieldAppearances()
    } catch {
      // Fields pdf-lib can't draw get an empty appearance below.
    }
  }
  for (const l of lacking) {
    if (hasLook(ctx, l.annot)) continue
    const look = drawLook(ctx, l.annot, l.type, l.rect)
    const isButton = l.type === 'Widget' && fieldType(l.annot) === 'Btn'
    const state = nameOf(l.annot.lookup(N('AS')))
    l.annot.set(N('AP'), ctx.obj({ N: isButton ? { [state ?? 'Off']: look, Off: look } : look }))
  }
  add(r.fixes, `Drew the look of ${plural(lacking.length, 'comment or form field that had none', 'comments and form fields that had none')}.`, pagesText(lacking.map((l) => l.page)))
}

/** A widget's field type, inherited from its parents. */
function fieldType(widget: PDFDict): string | undefined {
  let d: PDFDict | undefined = widget
  for (let i = 0; d && i < 20; i++) {
    const ft = nameOf(d.lookup(N('FT')))
    if (ft) return ft
    const parent: PDFObject | undefined = d.lookup(N('Parent'))
    d = parent instanceof PDFDict ? parent : undefined
  }
  return undefined
}

/**
 * PDF/A wants a button's normal look as a dictionary of states (a push button's single drawing too), and any other
 * annotation's as one drawing: a button's drawing becomes its only state, and anything else keeps the state it shows.
 */
function stateLooks(ctx: PDFContext, annot: PDFDict, ap: PDFDict, button: boolean): void {
  const n = ap.lookup(N('N'))
  const state = nameOf(annot.lookup(N('AS')))
  if (button) {
    if (!(n instanceof PDFStream)) return
    const key = state ?? 'Off'
    ap.set(N('N'), ctx.obj({ [key]: ap.get(N('N'))! }))
    annot.set(N('AS'), N(key))
  } else if (n instanceof PDFDict) {
    const pick = (state ? n.get(N(state)) : undefined) ?? n.entries().find(([, v]) => ctx.lookup(v) instanceof PDFStream)?.[1]
    if (pick) ap.set(N('N'), pick)
    else ap.delete(N('N'))
  }
}

/** Drops annotation types PDF/A forbids, makes the rest print and show, and keeps only their normal appearance. */
function cleanAnnotations(r: Run): void {
  const { doc, ctx } = r
  const dropped: number[] = []
  const attachments: number[] = []
  const shown: number[] = []
  const looks: number[] = []
  doc.getPages().forEach((page, i) => {
    const n = i + 1
    const annots = page.node.lookup(N('Annots'))
    if (!(annots instanceof PDFArray)) return
    const gone = new Set<PDFDict>()
    for (const o of annots.asArray()) {
      const a = ctx.lookup(o)
      if (!(a instanceof PDFDict)) continue
      const type = subtypeOf(a)
      if (type === 'FileAttachment') {
        gone.add(a)
        attachments.push(n)
      } else if (!ALLOWED_ANNOTS.has(type)) {
        gone.add(a)
        dropped.push(n)
      }
    }
    const keep: PDFObject[] = []
    for (const o of annots.asArray()) {
      const a = ctx.lookup(o)
      if (!(a instanceof PDFDict)) continue
      if (gone.has(a)) continue
      const type = subtypeOf(a)
      const parent = a.lookup(N('Parent'))
      if (type === 'Popup' && parent instanceof PDFDict && gone.has(parent)) continue
      keep.push(o)
      if (type !== 'Popup' || a.has(N('F'))) {
        const f = numOf(a.lookup(N('F'))) ?? 0
        const want = (f | PRINT_FLAG) & ~HIDING_FLAGS
        if (want !== f) {
          a.set(N('F'), PDFNumber.of(want))
          if (f & HIDING_FLAGS) shown.push(n)
        }
      }
      const ap = a.lookup(N('AP'))
      if (ap instanceof PDFDict) {
        if (ap.has(N('R')) || ap.has(N('D'))) looks.push(n)
        ap.delete(N('R'))
        ap.delete(N('D'))
        if (!ap.has(N('N'))) a.delete(N('AP'))
        else stateLooks(ctx, a, ap, type === 'Widget' && fieldType(a) === 'Btn')
      }
    }
    if (keep.length !== annots.size()) page.node.set(N('Annots'), ctx.obj(keep))
  })
  if (attachments.length) add(r.fixes, `Removed ${plural(attachments.length, 'file attachment comment', 'file attachment comments')}.`, pagesText(attachments))
  if (dropped.length) add(r.fixes, `Removed ${plural(dropped.length, 'sound, movie, 3D or other media item', 'sound, movie, 3D and other media items')} PDF/A doesn't allow.`, pagesText(dropped))
  if (shown.length) add(r.fixes, `Made ${plural(shown.length, 'hidden comment or field', 'hidden comments and fields')} show on screen and in print.`, pagesText(shown))
  if (looks.length) add(r.fixes, `Kept only the normal look of ${plural(looks.length, 'comment or field', 'comments and fields')} (no rollover or pressed looks).`, pagesText(looks))
}

// ---------------------------------------------------------------- actions, scripts, attachments

/** The actions PDF/A-2 allows; anything else (JavaScript, Launch, Sound, Movie, ResetForm, ImportData, Hide, SetOCGState, Rendition, Trans, GoTo3DView, unknown types) is forbidden. */
const ALLOWED_ACTIONS = new Set(['GoTo', 'GoToR', 'GoToE', 'Thread', 'URI', 'SubmitForm', 'Named'])
const ALLOWED_NAMED = new Set(['NextPage', 'PrevPage', 'FirstPage', 'LastPage'])

/** Whether an action, or any action chained after it, is one PDF/A forbids. */
export function forbiddenAction(action: PDFDict | undefined, depth = 0): boolean {
  if (!action || depth > 10) return false
  const s = actionName(action)
  if (!ALLOWED_ACTIONS.has(s)) return true
  if (s === 'Named' && !ALLOWED_NAMED.has(nameOf(action.lookup(N('N'))) ?? '')) return true
  const next = action.lookup(N('Next'))
  if (next instanceof PDFArray) return next.asArray().some((x) => {
    const d = action.context.lookup(x)
    return d instanceof PDFDict && forbiddenAction(d, depth + 1)
  })
  return next instanceof PDFDict && forbiddenAction(next, depth + 1)
}

function removeScripts(r: Run, dicts: PDFDict[]): void {
  const { doc } = r
  const catalog = doc.catalog
  let scripts = 0
  const names = catalog.lookup(N('Names'))
  const js = names instanceof PDFDict ? names.lookup(N('JavaScript')) : undefined
  if (names instanceof PDFDict && js instanceof PDFDict) {
    scripts += Math.max(1, countNames(js))
    names.delete(N('JavaScript'))
  }
  const open = catalog.lookup(N('OpenAction'))
  if (open instanceof PDFDict && forbiddenAction(open)) {
    catalog.delete(N('OpenAction'))
    scripts++
  }
  let fieldActions = 0
  for (const d of dicts) {
    if (d.has(N('AA'))) {
      d.delete(N('AA'))
      scripts++
    }
    const a = d.lookup(N('A'))
    // An action has a type (/S); one without is invalid, and may still chain to JavaScript through /Next.
    const action = a instanceof PDFDict && (a.has(N('S')) || a.has(N('Next')) || a.has(N('JS')))
    if (action && forbiddenAction(a)) {
      d.delete(N('A'))
      scripts++
    } else if (action && (nameOf(d.lookup(N('Subtype'))) === 'Widget' || d.has(N('FT')))) {
      // PDF/A-2 lets no form field or widget run an action, not even SubmitForm.
      d.delete(N('A'))
      fieldActions++
    }
  }
  if (scripts) add(r.fixes, `Removed ${plural(scripts, 'script or action', 'scripts and actions')} PDF/A doesn't allow (JavaScript, starting programs, playing media and the like).`)
  if (fieldActions) add(r.fixes, `Removed ${plural(fieldActions, 'action', 'actions')} from form fields (PDF/A doesn't allow form fields to run actions).`)
  const alternates = names instanceof PDFDict && names.has(N('AlternatePresentations'))
  if (alternates) (names as PDFDict).delete(N('AlternatePresentations'))
  let steps = false
  for (const page of r.doc.getPages()) {
    if (page.node.has(N('PresSteps'))) {
      page.node.delete(N('PresSteps'))
      steps = true
    }
  }
  if (alternates || steps) add(r.fixes, 'Removed the slide-show settings (alternate presentations and page steps).')
  const acro = catalog.lookup(N('AcroForm'))
  if (acro instanceof PDFDict) {
    if (acro.has(N('XFA'))) {
      acro.delete(N('XFA'))
      add(r.fixes, 'Removed the dynamic (XFA) form; the ordinary form fields stay.')
    }
    acro.delete(N('NeedAppearances'))
  }
  catalog.delete(N('NeedsRendering'))
  catalog.delete(N('Requirements'))
}

function removeAttachments(r: Run, dicts: PDFDict[]): void {
  const catalog = r.doc.catalog
  let files = 0
  const names = catalog.lookup(N('Names'))
  const ef = names instanceof PDFDict ? names.lookup(N('EmbeddedFiles')) : undefined
  if (names instanceof PDFDict && ef instanceof PDFDict) {
    files += Math.max(1, countNames(ef))
    names.delete(N('EmbeddedFiles'))
  }
  catalog.delete(N('Collection'))
  for (const d of dicts) {
    if (d.has(N('AF'))) {
      d.delete(N('AF'))
      if (d === catalog && !files) files++
    }
    if (d.has(N('EF'))) d.delete(N('EF'))
  }
  if (files) add(r.fixes, `Removed ${plural(files, 'attached file', 'attached files')}.`)
}

// ---------------------------------------------------------------- streams, pictures, graphics states

const LZW = new Set(['LZWDecode', 'LZW'])

/** Re-encodes a stream compressed with LZW (forbidden) with Flate; its predictor settings carry over, since pdf-lib's decoder leaves them unapplied. */
function recodeLzw(ctx: PDFContext, ref: PDFRef, s: PDFRawStream): boolean {
  const f = s.dict.lookup(N('Filter'))
  const p = s.dict.lookup(N('DecodeParms'))
  const filters = f instanceof PDFName ? [f.decodeText()] : f instanceof PDFArray ? f.asArray().map((x) => nameOf(ctx.lookup(x)) ?? '') : []
  const parms: (PDFObject | undefined)[] = p instanceof PDFArray ? p.asArray().map((x) => ctx.lookup(x)) : filters.map((_, i) => (i === 0 ? p : undefined))
  const last = filters.reduce((at, name, i) => (LZW.has(name) ? i : at), -1)
  if (last < 0) return false
  const head = ctx.obj({})
  head.set(N('Filter'), ctx.obj(filters.slice(0, last + 1).map((x) => N(LZW.has(x) ? 'LZWDecode' : x))))
  head.set(N('DecodeParms'), ctx.obj(parms.slice(0, last + 1).map((x) => x ?? null)))
  const decoded = decodePDFRawStream(PDFRawStream.of(head, s.contents)).decode()
  const lzwParms = parms[last] instanceof PDFDict ? (parms[last] as PDFDict).clone(ctx) : undefined
  lzwParms?.delete(N('EarlyChange'))
  const restNames = filters.slice(last + 1).map((x) => N(x))
  const restParms = parms.slice(last + 1).map((x) => x ?? null)
  const dict = s.dict.clone(ctx)
  for (const k of ['Filter', 'DecodeParms', 'Length', 'DL']) dict.delete(N(k))
  const flateParms = lzwParms && lzwParms.entries().length ? lzwParms : null
  if (restNames.length) {
    dict.set(N('Filter'), ctx.obj([N('FlateDecode'), ...restNames]))
    if (flateParms || restParms.some((x) => x !== null)) dict.set(N('DecodeParms'), ctx.obj([flateParms, ...restParms]))
  } else {
    dict.set(N('Filter'), N('FlateDecode'))
    if (flateParms) dict.set(N('DecodeParms'), flateParms)
  }
  ctx.assign(ref, PDFRawStream.of(dict, ctx.flateStream(decoded).contents))
  return true
}

function fixStreams(r: Run, dicts: PDFDict[]): void {
  const { doc, ctx } = r
  let smooth = 0
  let alternates = 0
  let outside = 0
  let lzw = 0
  for (const [ref, s] of streamsOf(doc)) {
    const d = s.dict
    for (const k of ['F', 'FFilter', 'FDecodeParms']) {
      if (d.has(N(k))) {
        d.delete(N(k))
        outside++
      }
    }
    const sub = nameOf(d.lookup(N('Subtype')))
    if (sub === 'Image') {
      if (d.has(N('Interpolate'))) {
        if (String(d.lookup(N('Interpolate'))) === 'true') smooth++
        d.delete(N('Interpolate'))
      }
      if (d.has(N('Alternates')) || d.has(N('OPI'))) alternates++
      d.delete(N('Alternates'))
      d.delete(N('OPI'))
    } else if (sub === 'Form') {
      if (d.has(N('OPI')) || d.has(N('PS')) || d.has(N('Ref'))) outside++
      for (const k of ['OPI', 'PS', 'Ref']) d.delete(N(k))
      if (nameOf(d.lookup(N('Subtype2'))) === 'PS') d.delete(N('Subtype2'))
    }
    if (s instanceof PDFRawStream) {
      try {
        if (recodeLzw(ctx, ref, s)) lzw++
      } catch {
        add(r.blockers, "Part of the file is compressed with LZW, which PDF/A forbids, and LeafWorks can't read it to recompress it.")
      }
    }
  }
  let transfer = 0
  for (const d of dicts) {
    if (d.has(N('TR')) || d.has(N('HTP')) || (d.has(N('TR2')) && nameOf(d.lookup(N('TR2'))) !== 'Default')) {
      transfer++
      d.delete(N('TR'))
      d.delete(N('HTP'))
      if (nameOf(d.lookup(N('TR2'))) !== 'Default') d.delete(N('TR2'))
    }
  }
  if (smooth) add(r.fixes, `Turned off smoothing on ${plural(smooth, 'picture', 'pictures')} (PDF/A shows pictures exactly as stored).`)
  if (alternates) add(r.fixes, `Removed alternate versions and print-shop links from ${plural(alternates, 'picture', 'pictures')}.`)
  if (outside) add(r.fixes, `Removed ${plural(outside, 'link', 'links')} to content kept outside the file.`)
  if (lzw) add(r.fixes, `Recompressed ${plural(lzw, 'part', 'parts')} of the file from LZW to Flate.`)
  if (transfer) add(r.fixes, `Removed ${plural(transfer, 'colour transfer setting', 'colour transfer settings')} PDF/A doesn't allow.`)
}

/** Optional content (layers): each configuration needs a name and no automatic state changes (AS). */
function fixLayers(r: Run): void {
  const props = r.doc.catalog.lookup(N('OCProperties'))
  if (!(props instanceof PDFDict)) return
  const configs: PDFDict[] = []
  const d = props.lookup(N('D'))
  if (d instanceof PDFDict) configs.push(d)
  const more = props.lookup(N('Configs'))
  if (more instanceof PDFArray) for (const c of more.asArray()) {
    const v = r.ctx.lookup(c)
    if (v instanceof PDFDict) configs.push(v)
  }
  const used = new Set<string>()
  const groups = props.lookup(N('OCGs'))
  const all = groups instanceof PDFArray ? groups.asArray().filter((g): g is PDFRef => g instanceof PDFRef) : []
  configs.forEach((c, i) => {
    c.delete(N('AS'))
    // An Order array must name every layer: the ones it leaves out go at its end.
    const order = c.lookup(N('Order'))
    if (order instanceof PDFArray) {
      const listed = new Set<string>()
      const walk = (a: PDFArray, depth: number): void => {
        for (const x of a.asArray()) {
          if (x instanceof PDFRef) listed.add(x.tag)
          const v = r.ctx.lookup(x)
          if (v instanceof PDFArray && depth < 20) walk(v, depth + 1)
        }
      }
      walk(order, 0)
      for (const g of all) if (!listed.has(g.tag)) order.push(g)
    }
    const name = c.lookup(N('Name'))
    let text = name instanceof PDFString || name instanceof PDFHexString ? name.decodeText() : ''
    if (!text || used.has(text)) {
      text = i === 0 ? 'Default' : `Layer set ${i + 1}`
      c.set(N('Name'), PDFHexString.fromText(text))
    }
    used.add(text)
  })
}

// ---------------------------------------------------------------- fonts

/** The glyph names a simple font's codes stand for: its /Encoding (by name, or a base and /Differences), else StandardEncoding. Null for an embedded character map. */
function codeNames(ctx: PDFContext, d: PDFDict): EncodingTable | null {
  const enc = d.lookup(N('Encoding'))
  let base: string | undefined
  let diffs: PDFArray | undefined
  if (enc instanceof PDFName) base = enc.decodeText()
  else if (enc instanceof PDFDict) {
    base = nameOf(enc.lookup(N('BaseEncoding')))
    const df = enc.lookup(N('Differences'))
    diffs = df instanceof PDFArray ? df : undefined
  } else if (enc instanceof PDFStream) return null
  const table = [...((base && encodingTable(base)) || encodingTable('StandardEncoding')!)]
  let code = 0
  for (const o of diffs?.asArray() ?? []) {
    const v = ctx.lookup(o)
    if (v instanceof PDFNumber) code = v.asNumber()
    else if (v instanceof PDFName) {
      if (code >= 0 && code < 256) table[code] = v.decodeText()
      code++
    }
  }
  return table
}

/** The pages each font is drawn on, through the pages' resources, their forms and patterns, and annotation appearances. */
function fontPages(r: Run): Map<PDFDict, number[]> {
  const { doc, ctx } = r
  const out = new Map<PDFDict, number[]>()
  doc.getPages().forEach((page, i) => {
    const seen = new Set<PDFDict>()
    const walk = (res: PDFObject | undefined, depth: number): void => {
      const d = res === undefined ? undefined : ctx.lookup(res)
      if (!(d instanceof PDFDict) || seen.has(d) || depth > 8) return
      seen.add(d)
      const fonts = d.lookup(N('Font'))
      if (fonts instanceof PDFDict) for (const [, f] of fonts.entries()) {
        const fd = ctx.lookup(f)
        if (fd instanceof PDFDict) out.set(fd, [...(out.get(fd) ?? []), i + 1])
      }
      for (const kind of ['XObject', 'Pattern']) {
        const group = d.lookup(N(kind))
        if (group instanceof PDFDict) for (const [, x] of group.entries()) {
          const s = ctx.lookup(x)
          if (s instanceof PDFStream) walk(s.dict.get(N('Resources')), depth + 1)
        }
      }
    }
    walk(page.node.Resources(), 0)
    const annots = page.node.lookup(N('Annots'))
    if (annots instanceof PDFArray) for (const o of annots.asArray()) {
      const a = ctx.lookup(o)
      const ap = a instanceof PDFDict ? a.lookup(N('AP')) : undefined
      const n = ap instanceof PDFDict ? ap.lookup(N('N')) : undefined
      const streams = n instanceof PDFStream ? [n] : n instanceof PDFDict ? n.entries().map(([, v]) => ctx.lookup(v)) : []
      for (const s of streams) if (s instanceof PDFStream) walk(s.dict.get(N('Resources')), 1)
    }
  })
  return out
}

/** Removes CIDSet and CharSet (optional, and wrong after any subsetting) and states the CID-to-glyph map PDF/A requires. */
function fixFontDescriptors(r: Run, dicts: PDFDict[]): void {
  let lists = 0
  for (const d of dicts) {
    if (d.has(N('CIDSet')) || d.has(N('CharSet'))) {
      lists++
      d.delete(N('CIDSet'))
      d.delete(N('CharSet'))
    }
    if (nameOf(d.lookup(N('Subtype'))) === 'CIDFontType2' && !d.has(N('CIDToGIDMap'))) d.set(N('CIDToGIDMap'), N('Identity'))
  }
  if (lists) add(r.fixes, `Removed the glyph lists (CIDSet, CharSet) from ${plural(lists, 'font', 'fonts')}; readers don't need them.`)
}

/** The glyph a code of a Type0 (Identity-H) font draws, through its CIDToGIDMap. */
function cidToGid(ctx: PDFContext, dict: PDFDict): (code: number) => number {
  const kids = dict.lookup(N('DescendantFonts'))
  const cid = kids instanceof PDFArray ? ctx.lookup(kids.get(0)) : undefined
  const map = cid instanceof PDFDict ? cid.lookup(N('CIDToGIDMap')) : undefined
  if (map instanceof PDFStream) {
    const bytes = readStream(map)
    if (!isUnsupported(bytes)) return (code) => (2 * code + 1 < bytes.length ? (bytes[2 * code] << 8) | bytes[2 * code + 1] : 0)
  }
  return (code) => code
}

const SYMBOLIC_STANDARD = /^(Symbol|ZapfDingbats|Dingbats)\b/

interface FontCheck {
  label: string
  where?: string
}

/**
 * Embeds a simple font the file doesn't carry: the font itself when installed and its maker allows output use,
 * else its metric-compatible Liberation substitute, whole, as a TrueType program. The old encoding is kept (as
 * WinAnsi with /Differences), and so are the old widths, which must agree with the program's.
 */
async function embedSimple(r: Run, u: UsedFont, info: FontInfo, at: FontCheck): Promise<void> {
  const { ctx } = r
  const family = parseFontName(info.baseFont).family || info.baseFont
  const resolved = await resolveFont({ baseFont: info.baseFont, use: 'output', metricOnly: true })
  if ('missing' in resolved) {
    add(r.blockers, `The font ${at.label} isn't in the file, and no font with the same letter widths is on this PC or shipped with LeafWorks.`, at.where)
    return
  }
  const bytes = resolved.face.collection ? extractFace(resolved.bytes, resolved.face.index) : resolved.bytes
  const fk = await loadFontkit()
  const font = fk.create(bytes) as Font
  const names = codeNames(ctx, u.dict) ?? []
  const glyphs: { gid: number; width: number }[] = []
  const lacking: number[] = []
  for (const code of u.codes) {
    const text = names[code] !== undefined ? glyphUnicode(names[code]!) : undefined
    const glyph = text ? font.glyphForCodePoint(text.codePointAt(0)!) : null
    if (!glyph || glyph.id === 0) lacking.push(code)
    else glyphs.push({ gid: glyph.id, width: info.width(code) })
  }
  const stand = resolved.how === 'exact' ? resolved.face.family : `${resolved.face.family} (standing in for ${family})`
  if (lacking.length) {
    add(r.blockers, `${stand} has no letter for ${plural(lacking.length, 'character', 'characters')} the font ${at.label} draws.`, at.where)
    return
  }
  if (!widthsAgree(font, glyphs)) {
    add(r.blockers, `The font ${at.label} isn't in the file, and ${stand} has different letter widths, so the text would move.`, at.where)
    return
  }
  add(r.fixes, resolved.how === 'exact' ? `Embedded the font ${family}.` : `Embedded ${family} as ${resolved.face.family}.`, at.where)
  if (r.dry) return

  const scale = 1000 / font.unitsPerEm
  const cff = resolved.face.outlines === 'cff'
  const file = cff ? ctx.flateStream(bytes, { Subtype: 'OpenType' }) : ctx.flateStream(bytes, { Length1: bytes.length })
  const oldDesc = u.dict.lookup(N('FontDescriptor'))
  const oldFlags = (oldDesc instanceof PDFDict ? numOf(oldDesc.lookup(N('Flags'))) : undefined) ?? 0
  const serif = /times|serif|georgia|garamond|cambria/i.test(family) ? 2 : 0
  const fixed = /courier|mono|consolas/i.test(family) ? 1 : 0
  const italic = resolved.face.italic ? 64 : 0
  const flags = ((oldFlags & ~4) | 32 | serif | fixed | italic) >>> 0
  const psName = (font.postscriptName || resolved.face.postscriptName).replace(/[^\x21-\x7e]|[()<>[\]{}/%#]/g, '')
  const bb = font.bbox
  const desc = ctx.obj({
    Type: 'FontDescriptor',
    FontName: N(psName),
    Flags: flags,
    FontBBox: [bb.minX, bb.minY, bb.maxX, bb.maxY].map((v) => Math.round(v * scale)),
    ItalicAngle: font.italicAngle || 0,
    Ascent: Math.round(font.ascent * scale),
    Descent: Math.round(font.descent * scale),
    CapHeight: Math.round((font.capHeight || font.ascent) * scale),
    StemV: 80
  })
  desc.set(N(cff ? 'FontFile3' : 'FontFile2'), ctx.register(file))
  const dict = u.dict
  dict.set(N('Subtype'), N(cff ? 'Type1' : 'TrueType'))
  dict.set(N('BaseFont'), N(psName))
  dict.set(N('FontDescriptor'), ctx.register(desc))
  dict.set(N('Encoding'), winAnsiEncoding(ctx, names))
  if (!dict.has(N('Widths'))) {
    dict.set(N('FirstChar'), PDFNumber.of(0))
    dict.set(N('LastChar'), PDFNumber.of(255))
    dict.set(N('Widths'), ctx.obj(Array.from({ length: 256 }, (_, c) => (names[c] !== undefined ? info.width(c) : 0))))
  }
}

/** Text PDF/A-2u accepts for a code: not empty, and no U+0000, U+FEFF, U+FFFE or the replacement character. */
function validText(t: string | undefined): t is string {
  return !!t && [...t].every((ch) => ![0, 0xfeff, 0xfffe, 0xfffd].includes(ch.codePointAt(0)!))
}

function descendantOf(ctx: PDFContext, dict: PDFDict): PDFDict | undefined {
  const kids = dict.lookup(N('DescendantFonts'))
  const kid = kids instanceof PDFArray ? ctx.lookup(kids.get(0)) : undefined
  return kid instanceof PDFDict ? kid : undefined
}

/** An /Encoding of WinAnsi plus /Differences that gives each code the glyph name `names` gives it (names outside the Adobe Glyph List left out). */
function winAnsiEncoding(ctx: PDFContext, names: EncodingTable): PDFObject {
  const win = encodingTable('WinAnsiEncoding')!
  const diffs: PDFObject[] = []
  let next = -1
  for (let code = 0; code < 256; code++) {
    const name = names[code]
    if (name === undefined || name === win[code] || glyphUnicode(name) === undefined) continue
    if (code !== next) diffs.push(PDFNumber.of(code))
    diffs.push(N(name))
    next = code + 1
  }
  return diffs.length ? ctx.obj({ Type: 'Encoding', BaseEncoding: 'WinAnsiEncoding', Differences: diffs }) : N('WinAnsiEncoding')
}

/** The cmap subtables a TrueType program has, as platform and encoding ids. */
function cmapTables(font: Font): { platformID: number; encodingID: number }[] {
  try {
    return (font as unknown as { cmap?: { tables?: { platformID: number; encodingID: number }[] } }).cmap?.tables ?? []
  } catch {
    return []
  }
}

/**
 * A font the file already embeds, made to follow PDF/A's font rules where that keeps the same glyphs:
 *  - a simple TrueType font marked symbolic with an /Encoding becomes non-symbolic when it has a Unicode cmap;
 *  - a non-symbolic one gets a WinAnsi-based /Encoding (with /Differences) when it has another or none;
 *  - stated widths that differ from the program's by more than one unit are corrected to the program's.
 * What can't be made to follow them is a blocker.
 */
async function fixEmbedded(r: Run, u: UsedFont, info: FontInfo, at: FontCheck): Promise<void> {
  const { ctx } = r
  const prog = await openEmbeddedProgram(u.dict)
  const font = prog?.font
  if (!prog || !font) return
  let gidOf: (code: number) => number
  if (info.kind === 'type0') gidOf = cidToGid(ctx, u.dict)
  else {
    if (prog.kind !== 'TrueType' || nameOf(u.dict.lookup(N('Subtype'))) !== 'TrueType') return
    const desc = u.dict.lookup(N('FontDescriptor'))
    if (!(desc instanceof PDFDict)) return
    const tables = cmapTables(font)
    const unicodeCmap = tables.some((t) => t.platformID === 3 && t.encodingID === 1)
    const romanCmap = tables.some((t) => t.platformID === 1 && t.encodingID === 0)
    let flags = numOf(desc.lookup(N('Flags'))) ?? 0
    const enc = u.dict.lookup(N('Encoding'))
    const names = codeNames(ctx, u.dict)
    if (flags & 4) {
      if (enc === undefined) {
        // A symbolic font draws codes through its cmap: PDF/A wants one subtable, or a (3,0) one.
        if (tables.length !== 1 && !tables.some((t) => t.platformID === 3 && t.encodingID === 0)) add(r.blockers, `The font ${at.label} is a symbol font whose character map PDF/A doesn't accept.`, at.where)
        return
      }
      const nameable = names && [...u.codes].every((c) => names[c] !== undefined && glyphUnicode(names[c]!) !== undefined)
      if (!unicodeCmap || !nameable) {
        add(r.blockers, `The font ${at.label} is marked as a symbol font but has an encoding, which PDF/A forbids.`, at.where)
        return
      }
      flags = ((flags & ~4) | 32) >>> 0
      if (!r.dry) desc.set(N('Flags'), PDFNumber.of(flags))
      add(r.fixes, `Marked the font ${at.label} as a text font, so its encoding is allowed.`, at.where)
    }
    if (!unicodeCmap && !romanCmap) {
      add(r.blockers, `The font ${at.label} has no character map PDF/A accepts.`, at.where)
      return
    }
    const base = enc instanceof PDFName ? enc.decodeText() : enc instanceof PDFDict ? nameOf(enc.lookup(N('BaseEncoding'))) : undefined
    const diffs = enc instanceof PDFDict ? enc.lookup(N('Differences')) : undefined
    const aglOnly = !(diffs instanceof PDFArray) || diffs.asArray().every((x) => !(ctx.lookup(x) instanceof PDFName) || glyphUnicode((ctx.lookup(x) as PDFName).decodeText()) !== undefined)
    if (!(base === 'WinAnsiEncoding' || base === 'MacRomanEncoding') || !aglOnly) {
      if (!names) {
        add(r.blockers, `The font ${at.label} uses an encoding PDF/A doesn't accept.`, at.where)
        return
      }
      if (!r.dry) u.dict.set(N('Encoding'), winAnsiEncoding(ctx, names))
      add(r.fixes, `Gave the font ${at.label} an encoding PDF/A accepts (the same letters).`, at.where)
    }
    gidOf = (code) => {
      const name = names?.[code]
      const text = name !== undefined ? glyphUnicode(name) : undefined
      return (text && font.glyphForCodePoint(text.codePointAt(0)!)?.id) || 0
    }
  }

  // Widths: the stated ones must agree with the program's within one unit.
  const scale = 1000 / font.unitsPerEm
  const right = new Map<number, number>()
  for (const code of u.codes) {
    const gid = gidOf(code)
    if (gid <= 0 || gid >= font.numGlyphs) continue
    const own = Math.round((font.getGlyph(gid)?.advanceWidth ?? 0) * scale)
    if (Math.abs(own - info.width(code)) > 1) right.set(code, own)
  }
  if (!right.size) return
  add(r.fixes, `Corrected the letter widths the file states for the font ${at.label} to the font's own (text may shift slightly).`, at.where)
  if (r.dry) return
  if (info.kind === 'type0') {
    const cid = descendantOf(ctx, u.dict)
    if (!cid) return
    const widths = new Map<number, number>()
    const list = cid.lookup(N('W'))
    const items = list instanceof PDFArray ? list.asArray().map((x) => ctx.lookup(x)) : []
    for (let i = 0; i < items.length; ) {
      const a = numOf(items[i])
      const b = items[i + 1]
      if (a === undefined) break
      if (b instanceof PDFArray) {
        b.asArray().forEach((x, k) => widths.set(a + k, numOf(ctx.lookup(x)) ?? 0))
        i += 2
      } else {
        const last = numOf(b)
        const w = numOf(items[i + 2])
        if (last === undefined || w === undefined) break
        for (let c = a; c <= last && c - a <= 0xffff; c++) widths.set(c, w)
        i += 3
      }
    }
    for (const [c, w] of right) widths.set(c, w)
    const sorted = [...widths].sort((x, y) => x[0] - y[0])
    const out: PDFObject[] = []
    for (let i = 0; i < sorted.length; ) {
      let j = i
      while (j + 1 < sorted.length && sorted[j + 1][0] === sorted[j][0] + 1) j++
      out.push(PDFNumber.of(sorted[i][0]), ctx.obj(sorted.slice(i, j + 1).map((e) => e[1])))
      i = j + 1
    }
    cid.set(N('W'), ctx.obj(out))
  } else {
    const first = numOf(u.dict.lookup(N('FirstChar'))) ?? 0
    const old = u.dict.lookup(N('Widths'))
    const values = old instanceof PDFArray ? old.asArray().map((x) => numOf(ctx.lookup(x)) ?? 0) : []
    const lo = Math.min(first, ...right.keys())
    const hi = Math.max(first + values.length - 1, ...right.keys())
    const desc = u.dict.lookup(N('FontDescriptor'))
    const missing = (desc instanceof PDFDict ? numOf(desc.lookup(N('MissingWidth'))) : undefined) ?? 0
    const next = Array.from({ length: hi - lo + 1 }, (_, i) => right.get(lo + i) ?? values[lo + i - first] ?? missing)
    u.dict.set(N('FirstChar'), PDFNumber.of(lo))
    u.dict.set(N('LastChar'), PDFNumber.of(hi))
    u.dict.set(N('Widths'), ctx.obj(next))
  }
}

/** The text each used code of an embedded Type0 font stands for, from its ToUnicode map and then its program; null when one has none. */
async function completeUnicode(r: Run, u: UsedFont, info: FontInfo): Promise<Map<number, string> | null> {
  if (info.kind !== 'type0' || !u.embedded) return null
  const prog = await openEmbeddedProgram(u.dict)
  if (!prog?.font) return null
  const gid = cidToGid(r.ctx, u.dict)
  const map = new Map<number, string>()
  for (const code of u.codes) {
    const own = info.unicode(code)
    const text = validText(own) ? own : unicodeOf(prog.font, gid(code))
    if (!text) return null
    map.set(code, text)
  }
  return map
}

/** The used codes of an embedded font that draw no glyph (.notdef): Type0 fonts through CIDToGIDMap, non-symbolic TrueType fonts through their names and character map. */
async function notdefCodes(r: Run, u: UsedFont, info: FontInfo): Promise<number> {
  if (!u.embedded) return 0
  const prog = await openEmbeddedProgram(u.dict)
  const font = prog?.font
  if (!font) return 0
  let bad = 0
  if (info.kind === 'type0') {
    const gid = cidToGid(r.ctx, u.dict)
    for (const code of u.codes) {
      const g = gid(code)
      if (g === 0 || g >= font.numGlyphs) bad++
    }
    return bad
  }
  const nonSymbolic = (info.flags & 32) !== 0 && (info.flags & 4) === 0
  if (!nonSymbolic || prog.kind !== 'TrueType' || font.characterSet.length === 0) return 0
  const names = codeNames(r.ctx, u.dict)
  if (!names) return 0
  for (const code of u.codes) {
    const text = names[code] !== undefined ? glyphUnicode(names[code]!) : undefined
    const glyph = text ? font.glyphForCodePoint(text.codePointAt(0)!) : null
    if (!glyph || glyph.id === 0) bad++
  }
  return bad
}

/**
 * Font work driven by what the pages draw: fonts drawn visibly and not embedded are embedded (or block), fonts used
 * only for invisible text (an OCR layer, Tr 3) are left as they are, .notdef codes block, and Unicode coverage decides
 * whether 2u can be offered. Content PDF/A forbids (PostScript, undefined operators, LZW inline pictures) blocks too.
 */
async function fixFonts(r: Run): Promise<void> {
  const { doc } = r
  const use = contentUse(doc)
  const pages = fontPages(r)
  let invisible = 0
  for (const u of use.fonts) {
    if (!u.codes.size) continue
    const info = u.info
    const base = isUnsupported(info) ? nameOf(u.dict.lookup(N('BaseFont'))) ?? '' : info.baseFont
    const at: FontCheck = { label: (parseFontName(base).family || base || 'with no name').trim(), where: pagesText(pages.get(u.dict) ?? []) }
    const rendered = [...u.renderModes].some((m) => m !== 3)
    for (const d of [u.dict, descendantOf(r.ctx, u.dict)]) if (d && !d.has(N('Type'))) d.set(N('Type'), N('Font'))

    // contentUse counts U+0000, U+FEFF and U+FFFE as text; PDF/A-2u doesn't.
    if (!isUnsupported(info) && [...u.codes].every((c) => validText(info.unicode(c)))) {
      // Nothing more needed for 2u.
    } else if (!isUnsupported(info) && u.embedded) {
      const map = await completeUnicode(r, u, info)
      if (map) r.toUnicode.push({ dict: u.dict, map })
      else r.unicodeOk = false
    } else r.unicodeOk = false

    if (u.embedded) {
      if (!isUnsupported(info)) {
        await fixEmbedded(r, u, info, at)
        const bad = await notdefCodes(r, u, info)
        if (bad) add(r.blockers, `The font ${at.label} draws ${plural(bad, 'character', 'characters')} it has no glyph for (.notdef).`, at.where)
      }
      continue
    }
    if (!rendered) {
      invisible++
      continue
    }
    const sub = nameOf(u.dict.lookup(N('Subtype')))
    if (isUnsupported(info) || info.kind === 'type0' || sub === 'Type0') {
      add(r.blockers, `The font ${at.label} isn't in the file, and LeafWorks can't add a font of its kind (a CID font) yet.`, at.where)
    } else if (SYMBOLIC_STANDARD.test(base.replace(/^[A-Z]{6}\+/, ''))) {
      add(r.blockers, `The symbol font ${at.label} isn't in the file, and LeafWorks can't add it yet.`, at.where)
    } else {
      await embedSimple(r, u, info, at)
    }
  }
  if (invisible) add(r.fixes, `Left ${plural(invisible, 'font', 'fonts')} used only for invisible text (recognized text over a scan) as they are; PDF/A doesn't require them.`)
  for (const p of use.problems) {
    const where = p.page ? pagesText([p.page]) : undefined
    if (p.kind === 'ps-operator') add(r.blockers, 'The file holds PostScript code, which PDF/A forbids.', where)
    else if (p.kind === 'undefined-operator') add(r.blockers, `The drawing uses an instruction PDF doesn't define, which PDF/A forbids.`, where)
    else if (p.kind === 'lzw-inline-image') add(r.blockers, 'A picture inside the page drawing is compressed with LZW, which PDF/A forbids.', where)
    else if (p.kind === 'undecodable') add(r.blockers, "LeafWorks can't read part of the drawing, so it can't check it.", where)
  }
}

/** A ToUnicode CMap for two-byte codes. */
function toUnicodeCMap(map: Map<number, string>): Uint8Array {
  const hex = (n: number, len: number): string => n.toString(16).toUpperCase().padStart(len, '0')
  const utf16 = (s: string): string => {
    let out = ''
    for (let i = 0; i < s.length; i++) out += hex(s.charCodeAt(i), 4)
    return out
  }
  const entries = [...map].sort((a, b) => a[0] - b[0])
  const blocks: string[] = []
  for (let i = 0; i < entries.length; i += 100) {
    const part = entries.slice(i, i + 100)
    blocks.push(`${part.length} beginbfchar\n${part.map(([c, t]) => `<${hex(c, 4)}> <${utf16(t)}>`).join('\n')}\nendbfchar`)
  }
  const text = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
    ...blocks,
    'endcmap',
    'CMapName currentdict /CMap defineresource pop',
    'end',
    'end'
  ].join('\n')
  return new TextEncoder().encode(text)
}

// ---------------------------------------------------------------- colour

/**
 * One pass over every content stream (pages, forms, patterns, Type3 glyphs): whether anything draws in DeviceCMYK or
 * DeviceRGB (colour space names anywhere too), and whether an undefined operator hides between BX and EX.
 */
function scanContent(r: Run, dicts: PDFDict[]): { cmyk: boolean; rgb: boolean; bracketed: boolean } {
  const { doc, ctx } = r
  const out = { cmyk: false, rgb: false, bracketed: false }
  const name = (o: PDFObject | undefined): void => {
    const n = nameOf(o)
    if (n === 'DeviceCMYK') out.cmyk = true
    else if (n === 'DeviceRGB') out.rgb = true
    else if (o instanceof PDFArray) o.asArray().forEach(name)
  }
  for (const d of dicts) for (const [, v] of d.entries()) name(v)
  const contents: PDFStream[] = []
  for (const page of doc.getPages()) {
    const c = page.node.lookup(N('Contents'))
    if (c instanceof PDFStream) contents.push(c)
    else if (c instanceof PDFArray) for (const x of c.asArray()) {
      const s = ctx.lookup(x)
      if (s instanceof PDFStream) contents.push(s)
    }
  }
  for (const [, s] of streamsOf(doc)) {
    if (nameOf(s.dict.lookup(N('Subtype'))) === 'Form' || numOf(s.dict.lookup(N('PatternType'))) === 1) contents.push(s)
  }
  for (const d of dicts) {
    const procs = nameOf(d.lookup(N('Subtype'))) === 'Type3' ? d.lookup(N('CharProcs')) : undefined
    if (procs instanceof PDFDict) for (const [, x] of procs.entries()) {
      const s = ctx.lookup(x)
      if (s instanceof PDFStream) contents.push(s)
    }
  }
  for (const s of contents) {
    const bytes = readStream(s)
    if (isUnsupported(bytes)) continue
    let compat = 0
    for (const op of parseOps(bytes)) {
      // contentUse skips operators bracketed by BX/EX, as PDF allows; PDF/A forbids them even there.
      if (op.op === 'BX') compat++
      else if (op.op === 'EX') compat = Math.max(0, compat - 1)
      else if (compat > 0 && !KNOWN_OPS.has(op.op)) out.bracketed = true
      if (op.op === 'k' || op.op === 'K') out.cmyk = true
      else if (op.op === 'rg' || op.op === 'RG') out.rgb = true
      else if ((op.op === 'cs' || op.op === 'CS') && isName(op.args[0])) {
        if (op.args[0].name === 'DeviceCMYK') out.cmyk = true
        if (op.args[0].name === 'DeviceRGB') out.rgb = true
      } else if (isInline(op)) {
        const cs = inlineEntry(op.dict, 'ColorSpace') ?? inlineEntry(op.dict, 'CS')
        if (isName(cs) && (cs.name === 'CMYK' || cs.name === 'DeviceCMYK')) out.cmyk = true
        if (isName(cs) && (cs.name === 'RGB' || cs.name === 'DeviceRGB')) out.rgb = true
      }
    }
  }
  return out
}

/**
 * Device colours the output intent doesn't describe (CMYK under the sRGB intent, RGB under a PDF/X CMYK one) get a
 * default colour space with an ICC profile in every resource dictionary, which PDF/A accepts in their place.
 */
function addDefaultSpaces(r: Run, dicts: PDFDict[]): void {
  const { doc, ctx } = r
  const comps = r.intent?.components ?? 3
  const used = scanContent(r, dicts)
  if (used.bracketed) add(r.blockers, "The drawing uses an instruction PDF doesn't define, which PDF/A forbids.")
  const wanted: [string, () => PDFObject, string][] = []
  if (used.cmyk && comps !== 4) wanted.push(['DefaultCMYK', () => ctx.obj([N('ICCBased'), ctx.register(ctx.flateStream(cmykProfile(), { N: 4 }))]), 'CMYK'])
  if (used.rgb && comps !== 3) wanted.push(['DefaultRGB', () => ctx.obj([N('ICCBased'), ctx.register(ctx.flateStream(getDefaultSRGBProfile(), { N: 3 }))]), 'RGB'])
  if (!wanted.length) return
  for (const page of doc.getPages()) if (!page.node.Resources()) page.node.set(N('Resources'), ctx.obj({}))
  for (const [, s] of streamsOf(doc)) {
    const d = s.dict
    const content = nameOf(d.lookup(N('Subtype'))) === 'Form' || numOf(d.lookup(N('PatternType'))) === 1
    if (content && !(d.lookup(N('Resources')) instanceof PDFDict)) d.set(N('Resources'), ctx.obj({}))
  }
  const resources = new Set<PDFDict>()
  for (const d of [...dicts, ...allDicts(doc)]) {
    const res = d.lookup(N('Resources'))
    if (res instanceof PDFDict) resources.add(res)
  }
  for (const [key, make, label] of wanted) {
    const space = make()
    for (const res of resources) {
      let cs = res.lookup(N('ColorSpace'))
      if (!(cs instanceof PDFDict)) res.set(N('ColorSpace'), (cs = ctx.obj({})))
      if (!(cs as PDFDict).has(N(key))) (cs as PDFDict).set(N(key), space)
    }
    add(r.fixes, `Gave the file's ${label} colours a colour profile, so they print the same everywhere.`)
  }
}

// ---------------------------------------------------------------- putting it together

async function prepare(doc: PDFDocument, dry: boolean): Promise<Run> {
  const r: Run = { doc, ctx: doc.context, dry, fixes: [], blockers: [], unicodeOk: true, intent: intentOf(doc), toUnicode: [] }
  // Scripts and XFA go first: pdf-lib's getForm (used to draw missing field looks) drops XFA by itself.
  let dicts = allDicts(doc)
  removeScripts(r, dicts)
  removeAttachments(r, dicts)
  drawMissingLooks(r)
  cleanAnnotations(r)
  dicts = allDicts(doc)
  fixStreams(r, dicts)
  fixLayers(r)
  dicts = allDicts(doc)
  fixFontDescriptors(r, dicts)
  await fixFonts(r)
  addDefaultSpaces(r, allDicts(doc))
  return r
}

function reportOf(r: Run, claimed: string | null): PdfAReport {
  return { fixes: r.fixes, blockers: r.blockers, unicodeOk: r.unicodeOk, claimed }
}

/** The last step: the old XMP goes (its schemas may not be declared as PDF/A needs), then pdf-lib writes the claim, the output intent and the ID. */
function finish(r: Run, level: PdfALevel): void {
  const { doc, ctx } = r
  if (level === '2u') {
    for (const t of r.toUnicode) t.dict.set(N('ToUnicode'), ctx.register(ctx.flateStream(toUnicodeCMap(t.map))))
  }
  for (const d of allDicts(doc)) d.delete(N('Metadata'))
  doc.catalog.delete(N('Version'))
  const i = r.intent
  doc.convertToPDFA({ conformance: level === '2u' ? '2U' : '2B', ...(i ? { iccProfile: i.profile, colorComponents: i.components, outputConditionIdentifier: i.id } : {}) })
  pruneUnreachable(doc)
}

const whyOf = (item: PdfAItem): string => (item.where ? `${item.what.replace(/\.$/, '')} (${item.where}).` : item.what)

/**
 * What converting the file to PDF/A-2 would fix, what stops it, and whether 2u can be offered. Changes nothing. An
 * encrypted file (its owner limited it) is reported as a blocker.
 */
export async function checkPdfA(bytes: Uint8Array): Promise<PdfAReport> {
  let doc: PDFDocument
  try {
    doc = await open(bytes)
  } catch (e) {
    if (e instanceof PdfError && e.code === 'pdfa') return { fixes: [], blockers: [{ what: e.message }], unicodeOk: false, claimed: null }
    throw e
  }
  const claimed = claimText(doc)
  return reportOf(await prepare(doc, true), claimed)
}

/**
 * A PDF/A-2b copy of the file (2u when asked and every font maps to Unicode), with the report of what was fixed. A
 * file with a blocker, or 2u asked for when a font doesn't map to Unicode, throws a PdfError ('pdfa') that says why;
 * so does an encrypted file.
 */
export async function convertToPdfA(bytes: Uint8Array, o: { level?: PdfALevel } = {}): Promise<{ bytes: Uint8Array; level: PdfALevel; report: PdfAReport }> {
  const doc = await open(bytes)
  const claimed = claimText(doc)
  const r = await prepare(doc, false)
  const report = reportOf(r, claimed)
  if (r.blockers.length) throw new PdfError('pdfa', `This PDF can't be made PDF/A: ${whyOf(r.blockers[0]).replace(/^./, (c) => c.toLowerCase())}`)
  const level = o.level ?? '2b'
  if (level === '2u' && !r.unicodeOk) throw new PdfError('pdfa', "This PDF can't be made PDF/A-2u: not every font says which characters it draws. Save it as PDF/A-2b instead.")
  finish(r, level)
  return { bytes: await doc.save({ updateFieldAppearances: false }), level, report }
}

/**
 * Saves an edited file that claimed PDF/A (`claimed` as read when it was opened, "PDF/A-1b") as PDF/A again: a
 * claimed u or a level gives 2u when every font maps to Unicode, anything else 2b. When something stops it, the file
 * is saved with its claim taken out, and `why` says what stopped it. Throws a PdfError ('pdfa') only for encrypted
 * input.
 */
export async function keepPdfA(
  bytes: Uint8Array,
  claimed: string
): Promise<{ kept: true; bytes: Uint8Array; level: PdfALevel } | { kept: false; bytes: Uint8Array; why: string }> {
  const doc = await open(bytes)
  const r = await prepare(doc, false)
  if (r.blockers.length) {
    const plain = await loadPdf(bytes)
    dropPdfAClaim(plain)
    return { kept: false, bytes: await plain.save({ updateFieldAppearances: false }), why: whyOf(r.blockers[0]) }
  }
  const level: PdfALevel = /PDF\/A-\d\s*[ua]\s*$/i.test(claimed) && r.unicodeOk ? '2u' : '2b'
  finish(r, level)
  return { kept: true, bytes: await doc.save({ updateFieldAppearances: false }), level }
}

/** What saving an edited PDF/A file did with its claim: kept at `level`, or taken out for the reason in `why` (one sentence). */
export type ClaimOutcome = { kept: true; level: PdfALevel } | { kept: false; why: string }

const PASSWORD_WHY = "A file with a password can't be PDF/A."
const REMOVED_WHY = 'Its document information was removed.'

/** The claim as keepPdfA takes it ("PDF/A-1b"), or the part alone ("PDF/A-2") when the XMP gives no level. */
function claimOf(doc: PDFDocument): string | null {
  const exact = claimText(doc)
  if (exact) return exact
  const meta = doc.catalog.lookup(N('Metadata'))
  if (!(meta instanceof PDFStream)) return null
  const raw = readStream(meta)
  if (isUnsupported(raw)) return null
  const part = /pdfaid:part(?:>\s*|\s*=\s*["'])([1-4])/.exec(new TextDecoder('utf-8').decode(raw))?.[1]
  return part ? `PDF/A-${part}` : null
}

/**
 * Saves an edited copy of a file that claimed PDF/A (`claimed`, or null when it made no claim) as PDF/A again with
 * keepPdfA, or without its claim when something stops that. A claim already gone from `output` was taken out on purpose
 * (Remove hidden information, a redaction that removed the document information, a password) and is never written back.
 */
export async function keepClaim(output: Uint8Array, claimed: string | null): Promise<{ bytes: Uint8Array; outcome: ClaimOutcome | null }> {
  if (!claimed) return { bytes: output, outcome: null }
  let now: string | null
  try {
    now = claimOf(await loadPdf(output))
  } catch (e) {
    if (e instanceof PdfError && e.code === 'encrypted') return { bytes: output, outcome: { kept: false, why: PASSWORD_WHY } }
    throw e
  }
  if (!now) return { bytes: output, outcome: { kept: false, why: REMOVED_WHY } }
  const r = await keepPdfA(output, claimed)
  return { bytes: r.bytes, outcome: r.kept ? { kept: true, level: r.level } : { kept: false, why: r.why } }
}

/** keepClaim with the claim read from the input file, for writers that have only the bytes (batch steps, the agent tools, the command line). */
export async function keepInputClaim(input: Uint8Array, output: Uint8Array): Promise<{ bytes: Uint8Array; outcome: ClaimOutcome | null }> {
  return keepClaim(output, await inputClaim(input))
}

/** The PDF/A claim of a writer's input file, or null. */
async function inputClaim(input: Uint8Array): Promise<string | null> {
  try {
    return claimOf(await loadPdf(input))
  } catch {
    // An input that can't be read without its password makes no claim anyone could keep.
    return null
  }
}

/**
 * A redacted copy comes without a PDF/A claim (redact.ts). It is made PDF/A again when the input still claimed PDF/A
 * and the document information was kept (`infoKept`); with it removed on purpose, the outcome says so. An input whose
 * claim was already taken out (Remove hidden information) gives no outcome and no claim.
 */
export async function keepRedactedClaim(input: Uint8Array, output: Uint8Array, infoKept: boolean): Promise<{ bytes: Uint8Array; outcome: ClaimOutcome | null }> {
  const claimed = await inputClaim(input)
  if (!claimed) return { bytes: output, outcome: null }
  if (!infoKept) return { bytes: output, outcome: REMOVED_OUTCOME }
  const r = await keepPdfA(output, claimed)
  return { bytes: r.bytes, outcome: r.kept ? { kept: true, level: r.level } : { kept: false, why: r.why } }
}

/** The outcome as one sentence about `subject` ("Report.pdf is PDF/A-2b.", "It is no longer PDF/A: ..."). */
export function claimNote(o: ClaimOutcome, subject = 'It'): string {
  return o.kept ? `${subject} is PDF/A-${o.level}.` : `${subject} is no longer PDF/A: ${o.why.replace(/^./, (c) => c.toLowerCase())}`
}

/** The outcome when the claim was taken out because the file gets a password. */
export const PASSWORD_OUTCOME: ClaimOutcome = { kept: false, why: PASSWORD_WHY }
/** The outcome when the claim went with the document information, taken out on purpose. */
export const REMOVED_OUTCOME: ClaimOutcome = { kept: false, why: REMOVED_WHY }
