// Edit text in place: the lines of text on a PDF page, built from the glyphs F1 finds, and the rewrite that puts new
// words where a line was. The old glyphs leave the page's drawing (everything else stays exactly where it was), the
// new text is drawn from the line's first letter in the line's own font, replacement text over the line goes, and
// objects nothing points to any more are dropped, so the old words are not left in the file.

import { PDFDict } from 'pdf-lib'
import type { PDFDocument, PDFPage } from 'pdf-lib'
import type { Rect } from './types'
import { PdfError } from './errors'
import { loadPdf } from './load'
import { pruneUnreachable } from './prune'
import { dictIn, guessedWidths, operandsFit } from './contentRedact'
import { allows, nameCharacter, resolveFont } from './fonts'
import { embedResolved, openEmbeddedProgram } from './fontEmbed'
import { dropGlyphs, interpret, opBytes, readPageContent, setPageContent, showText, splice, type Edit, type Glyph, type Operand, type PageContent, type PageModel } from './content'
import { compose, KNOWN_OPS, type Matrix } from './content/interpret'
import { isUnsupported } from './content/stream'

/** One line of text on a page, as the editor shows it. Pages count from 1; `id` is the line's place on its page. */
export interface TextLine {
  id: number
  page: number
  text: string
  /** The line's box in user space (the space of pdf.js and the marks), from descent to ascent. */
  box: Rect
  /** The font size in user-space points. */
  size: number
  /** The line's font as the file names it, without a subset tag ("Helvetica-Bold"). */
  font: string
}

interface Built {
  line: TextLine
  glyphs: Glyph[]
}

const ws = (s: string): boolean => s.trim() === ''

/** Text drawn straight across, left to right, not turned or mirrored. */
const upright = (m: Matrix): boolean => Math.abs(m[1]) < 1e-6 && Math.abs(m[2]) < 1e-6 && m[0] > 0 && m[3] > 0

function union(boxes: Rect[]): Rect {
  const x = Math.min(...boxes.map((b) => b.x))
  const y = Math.min(...boxes.map((b) => b.y))
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y }
}

/** Where a glyph's pen starts and ends on its baseline, in user space. */
const startOf = (g: Glyph): number => g.trm[4]
const endOf = (g: Glyph): number => g.trm[4] + (g.font.width(g.code) / 1000) * g.trm[0]

/**
 * The page's visible upright text, grouped into lines in drawing order: a glyph joins the line before it when it sits
 * on the same baseline at about the same size and starts near where that line ends. A gap wider than one and a half
 * times the size (a table's next column) starts a new line. Invisible text (Tr 3 and 7, as an OCR layer is) and
 * text inside forms are left out. Spaces at either end of a line aren't part of it.
 */
function buildLines(model: PageModel, page: number): Built[] {
  const groups: Glyph[][] = []
  for (const g of model.glyphs) {
    if (g.form || g.render === 3 || g.render === 7 || !upright(g.trm)) continue
    const cur = groups[groups.length - 1]
    const last = cur?.[cur.length - 1]
    const size = g.trm[3]
    const joins =
      last !== undefined &&
      Math.abs(last.trm[3] - size) < 0.25 * size &&
      Math.abs(last.trm[5] - g.trm[5]) < 0.3 * size &&
      startOf(g) > endOf(last) - 0.5 * size &&
      startOf(g) < endOf(last) + 1.5 * size
    if (joins) cur.push(g)
    else groups.push([g])
  }
  const out: Built[] = []
  for (const group of groups) {
    let a = 0
    let b = group.length
    while (a < b && ws(group[a].text)) a++
    while (b > a && ws(group[b - 1].text)) b--
    const glyphs = group.slice(a, b)
    if (glyphs.length === 0) continue
    let text = ''
    glyphs.forEach((g, i) => {
      const prev = glyphs[i - 1]
      // Words placed apart with a pen move, not a space character, still read as two words.
      if (prev && startOf(g) - endOf(prev) > 0.2 * g.trm[3] && !text.endsWith(' ') && !g.text.startsWith(' ')) text += ' '
      text += g.text
    })
    const first = glyphs[0]
    out.push({
      line: { id: out.length, page, text, box: union(glyphs.map((g) => g.box)), size: first.trm[3], font: first.font.baseFont.replace(/^[A-Z]{6}\+/, '') },
      glyphs
    })
  }
  return out
}

function modelOf(doc: PDFDocument, page: PDFPage): { content: PageContent; model: PageModel } {
  const content = readPageContent(page)
  if (isUnsupported(content)) throw new PdfError('input', `LeafWorks can't edit the text on this page: ${content.why}`)
  const model = interpret(content, doc.context)
  if (isUnsupported(model)) throw new PdfError('input', `LeafWorks can't edit the text on this page: ${model.why}`)
  return { content, model }
}

function pageOf(doc: PDFDocument, page: number): PDFPage {
  if (!Number.isInteger(page) || page < 1 || page > doc.getPageCount()) throw new PdfError('pages', `This PDF has no page ${page}.`)
  return doc.getPage(page - 1)
}

const cache = new WeakMap<Uint8Array, Map<number, Promise<TextLine[]>>>()

/**
 * The lines of text on a page (from 1). Kept per bytes and page: the bytes change with every edit, so a new version
 * of the file is read again. A page whose drawing can't be followed has no lines.
 */
export function textLines(bytes: Uint8Array, page: number): Promise<TextLine[]> {
  let pages = cache.get(bytes)
  if (!pages) cache.set(bytes, (pages = new Map()))
  let got = pages.get(page)
  if (!got) {
    got = (async () => {
      const doc = await loadPdf(bytes)
      try {
        return buildLines(modelOf(doc, pageOf(doc, page)).model, page).map((b) => b.line)
      } catch {
        return []
      }
    })()
    got.catch(() => pages?.delete(page))
    pages.set(page, got)
  }
  return got
}

/**
 * Whether an edited line now reaches past where the old line ended, so its new words may cover what follows (the rest
 * of the page doesn't move). `after` are the page's lines once the edit is made; the edited line starts where the old
 * one did. A line edited away reaches nowhere.
 */
export function runsPast(old: TextLine, after: TextLine[]): boolean {
  const slack = 0.05 * old.size
  const now = after.find((l) => Math.abs(l.box.x - old.box.x) < slack && Math.abs(l.box.y - old.box.y) < 0.3 * old.size)
  return now !== undefined && now.box.x + now.box.w > old.box.x + old.box.w + slack
}

function invert(m: Matrix): Matrix {
  const det = m[0] * m[3] - m[1] * m[2]
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det]
}

const tmBytes = (m: Matrix): Uint8Array => opBytes('Tm', [...m])

/**
 * The font to draw the new text in and its codes. The line's own font when it has a code for every character and
 * may be used for editing: not embedded, embedded without a licence LeafWorks can read (a bare Type1 or CFF program,
 * reused as Acrobat does), or embedded with one that allows editing. Otherwise the installed font of the same family
 * or its metric-compatible Liberation substitute (whichever the licence rules allow, F2), embedded as a subset and
 * added to the page's fonts. Throws when no font has a character, naming it.
 */
async function fontFor(doc: PDFDocument, page: PDFPage, line: Built, text: string, res: PDFDict | undefined): Promise<{ name: string; codes: Uint8Array }> {
  const font = line.glyphs[0].font
  const { bytes, missing } = font.encode(text)
  if (missing.length === 0) {
    if (!font.embedded) return { name: font.name, codes: bytes }
    const dict = dictIn(res, 'Font', font.name)
    const program = dict ? await openEmbeddedProgram(dict) : null
    if (!program || allows(program.rights, 'edit')) return { name: font.name, codes: bytes }
  }
  const found = await resolveFont({ baseFont: font.baseFont, text, use: 'edit' })
  if ('missing' in found) {
    const c = [...found.missing][0]?.codePointAt(0)
    throw new PdfError('font', `No font LeafWorks may use has ${c === undefined ? found.missing : nameCharacter(c)}, so it can't be typed on this line.`)
  }
  const added = await embedResolved(doc, found)
  const key = page.node.newFontDictionary(added.name, added.ref)
  const codes = added.encodeText(text).asBytes() // this also picks the glyphs the subset keeps
  await added.embed() // written now, so the check after the edit can read the font; save() leaves it as it is
  return { name: key.decodeText(), codes }
}

/** Edits that drop ActualText from the marked-content sections around the line, so it can't stand in for the old words. */
function actualTexts(model: PageModel, line: Built): Edit[] {
  const ops = line.glyphs.map((g) => g.op)
  const edits: Edit[] = []
  for (const m of model.marked) {
    if (!m.actualText || !ops.some((o) => m.begin < o && o < m.end)) continue
    if (m.named || !m.props) throw new PdfError('input', 'This line carries replacement text stored where LeafWorks can’t change it, so it can’t be edited.')
    const props: Record<string, Operand> = {}
    for (const [k, v] of Object.entries(m.props)) if (k !== 'ActualText') props[k] = v
    const op = model.ops[m.begin]
    edits.push({ s: op.s, e: op.e, bytes: opBytes('BDC', [{ name: m.tag }, { dict: props }]) })
  }
  return edits
}

/** Why a line can't be rewritten so every reader draws it where LeafWorks does, or undefined. */
function refusal(model: PageModel, line: Built, res: PDFDict | undefined): string | undefined {
  if (model.problems.length > 0) return `its drawing has something LeafWorks can’t follow (${model.problems[0].replace(/\.$/, '')})`
  for (const op of model.ops) {
    if (!KNOWN_OPS.has(op.op)) return `its drawing uses an operator PDF doesn’t define (${op.op})`
    if (!operandsFit(op)) return `its drawing has an operator with the wrong values (${op.op})`
  }
  const dict = dictIn(res, 'Font', line.glyphs[0].font.name)
  if (!dict) return 'its font is chosen in a way LeafWorks can’t rewrite'
  if (guessedWidths(dict)) return 'its font has no letter widths in the file'
  if (line.glyphs.some((g) => g.render >= 4)) return 'the line is used as a clipping path'
  return undefined
}

/**
 * Puts `text` in place of line `id` on a page (from 1) and returns the new bytes. The line's glyphs leave the drawing
 * (the text after them keeps its place), the new text starts where the line started, at its size, in its font, and
 * the old drawing is dropped from the file. Throws a PdfError that says why when the line can't be edited.
 */
export async function editTextLine(bytes: Uint8Array, page: number, id: number, text: string): Promise<Uint8Array> {
  const doc = await loadPdf(bytes)
  const pdfPage = pageOf(doc, page)
  const { content, model } = modelOf(doc, pdfPage)
  const line = buildLines(model, page)[id]
  if (!line) throw new PdfError('input', 'That line of text is no longer on the page. Click the line again.')
  const why = refusal(model, line, content.resources)
  if (why) throw new PdfError('input', `LeafWorks can't edit this line: ${why}.`)

  const removed = dropGlyphs(model, new Set(line.glyphs))
  if (isUnsupported(removed)) throw new PdfError('input', `LeafWorks can't edit this line: ${removed.why.replace(/\.$/, '')}.`)
  const edits = [...removed, ...actualTexts(model, line)]

  const typed = text.replace(/[\r\n\t]+/g, ' ')
  if (typed.trim() !== '') {
    // The new text goes just before the operator that drew the line's first letter: a text matrix that puts the pen
    // on that letter, the text, then the text matrix and pen the operator expected, so nothing after it moves.
    const first = line.glyphs[0]
    const before = model.stateBefore(first.op)
    const st = before.text
    if (!st.font) throw new PdfError('input', 'LeafWorks can\'t edit this line: its font is chosen in a way LeafWorks can’t rewrite.')
    const { name, codes } = await fontFor(doc, pdfPage, line, typed, content.resources)
    const at = compose(compose(invert([st.size * st.Th, 0, 0, st.size, 0, st.Ts]), first.trm), invert(before.ctm))
    const parts: Uint8Array[] = [tmBytes(at), showText(st, { name, size: st.size }, codes), tmBytes(st.tlm)]
    // The pen moved along the line since its start (tm = a step along tlm): one pen move puts it back.
    const step = Math.abs(st.tlm[0]) > 1e-9 ? (st.tm[4] - st.tlm[4]) / st.tlm[0] : Math.abs(st.tlm[1]) > 1e-9 ? (st.tm[5] - st.tlm[5]) / st.tlm[1] : 0
    if (Math.abs(step) > 1e-9) parts.push(opBytes('TJ', [[-(step * 1000) / (st.size * st.Th)]]))
    const insert = concat(parts)
    const op = model.ops[first.op]
    const own = edits.find((e) => e.s === op.s)
    if (own) own.bytes = concat([insert, own.bytes])
    else edits.push({ s: op.s, e: op.s, bytes: insert })
  }

  const drawing = splice(content.bytes, edits)
  // Read with the page's resources as they are now: a substitute font was added to them.
  const resources = pdfPage.node.Resources()
  const check = interpret(resources ? { bytes: drawing, resources } : { bytes: drawing }, doc.context)
  if (isUnsupported(check)) throw new PdfError('input', `LeafWorks can't edit this line: ${check.why.replace(/\.$/, '')}.`)
  setPageContent(pdfPage, drawing)
  pruneUnreachable(doc)
  return doc.save()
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
