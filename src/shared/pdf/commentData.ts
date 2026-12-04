// Comments as data, as Acrobat's Comments tool does it:
//   - a summary: a new PDF that lists every comment by page, with its replies under it;
//   - export to XFDF (XML) or FDF (PDF syntax), the two files Acrobat and other readers exchange comments in;
//   - import from either, so a reviewer's comments land in this copy (ones already here, by their name, are skipped).
// Appearance streams are not carried (readers draw the common kinds themselves), nor are attached files.
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFParser, PDFRef, PDFStream, PDFString, rgb, StandardFonts, type PDFContext, type PDFObject, type PDFPage } from 'pdf-lib'
import { PdfError } from './errors'
import { loadPdf } from './load'
import { pdfSafe } from './winAnsi'

/** The kinds of annotation that count as comments (Acrobat's list, less attached files and sounds). */
const MARKUP = ['Text', 'FreeText', 'Line', 'Square', 'Circle', 'Polygon', 'PolyLine', 'Highlight', 'Underline', 'Squiggly', 'StrikeOut', 'Stamp', 'Caret', 'Ink', 'Redact']
const XFDF_NAME: Record<string, string> = Object.fromEntries(MARKUP.map((s) => [s, s.toLowerCase()]))
const SUBTYPE: Record<string, string> = Object.fromEntries(MARKUP.map((s) => [s.toLowerCase(), s]))
const LABEL: Record<string, string> = { Text: 'Note', FreeText: 'Free text', Line: 'Line', Square: 'Rectangle', Circle: 'Oval', Polygon: 'Polygon', PolyLine: 'Polyline', Highlight: 'Highlight', Underline: 'Underline', Squiggly: 'Squiggly underline', StrikeOut: 'Strike-through', Stamp: 'Stamp', Caret: 'Insert text', Ink: 'Ink', Redact: 'Redaction mark' }

const text = (o: PDFObject | undefined): string | null => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : null)
const nums = (o: PDFObject | undefined): number[] => (o instanceof PDFArray ? o.asArray().map((x) => (x instanceof PDFNumber ? x.asNumber() : 0)) : [])

/** A PDF date ("D:20261204143000-05'00'") as a Date, or null. */
export function fromPdfDate(s: string | null): Date | null {
  const m = s ? /D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+-])?(\d{2})?'?(\d{2})?/.exec(s) : null
  if (!m) return null
  const utc = Date.UTC(Number(m[1]), Number(m[2] ?? 1) - 1, Number(m[3] ?? 1), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0))
  const sign = m[7] === '-' ? -1 : m[7] === '+' ? 1 : 0
  return new Date(utc - sign * (Number(m[8] ?? 0) * 60 + Number(m[9] ?? 0)) * 60_000)
}

interface Found {
  page: number
  dict: PDFDict
  ref: PDFRef | null
  subtype: string
  /** Its /NM, or one made up for export ("lw-<page>-<n>"). */
  name: string
}

function found(doc: PDFDocument): Found[] {
  const out: Found[] = []
  doc.getPages().forEach((p, pi) => {
    const annots = p.node.Annots()
    for (let i = 0; annots && i < annots.size(); i++) {
      const d = annots.lookupMaybe(i, PDFDict)
      const sub = d?.get(PDFName.of('Subtype'))
      const subtype = sub instanceof PDFName ? sub.decodeText() : ''
      if (!d || !MARKUP.includes(subtype)) continue
      const r = annots.get(i)
      out.push({ page: pi + 1, dict: d, ref: r instanceof PDFRef ? r : null, subtype, name: text(d.lookup(PDFName.of('NM'))) ?? `lw-${pi + 1}-${i}` })
    }
  })
  return out
}

export interface PdfComment {
  page: number
  name: string
  kind: string
  author: string
  text: string
  date: Date | null
  /** The name of the comment this one answers, or null. */
  replyTo: string | null
  /** A review state ("Accepted", "Completed") when this is a state record rather than a reply with words. */
  state: string | null
}

export async function readComments(bytes: Uint8Array): Promise<PdfComment[]> {
  const all = found(await loadPdf(bytes))
  const byRef = new Map(all.filter((f) => f.ref).map((f) => [f.ref!, f.name]))
  return all.map((f) => {
    const irt = f.dict.get(PDFName.of('IRT'))
    return {
      page: f.page,
      name: f.name,
      kind: LABEL[f.subtype] ?? f.subtype,
      author: text(f.dict.lookup(PDFName.of('T'))) ?? '',
      text: text(f.dict.lookup(PDFName.of('Contents'))) ?? '',
      date: fromPdfDate(text(f.dict.lookup(PDFName.of('M'))) ?? text(f.dict.lookup(PDFName.of('CreationDate')))),
      replyTo: irt instanceof PDFRef ? (byRef.get(irt) ?? null) : null,
      state: text(f.dict.lookup(PDFName.of('State')))
    }
  })
}

// ---------------------------------------------------------------- summary

/** A new PDF listing the comments page by page, each with its replies (and review states) under it. */
export async function summarizeComments(bytes: Uint8Array, title: string): Promise<Uint8Array> {
  const list = await readComments(bytes)
  if (!list.length) throw new PdfError('input', 'This PDF has no comments to summarize.')
  const out = await PDFDocument.create()
  const font = await out.embedFont(StandardFonts.Helvetica)
  const bold = await out.embedFont(StandardFonts.HelveticaBold)
  const [W, H, M] = [612, 792, 54]
  let page: PDFPage = out.addPage([W, H])
  let y = H - M
  const need = (h: number): void => {
    if (y - h < M) {
      page = out.addPage([W, H])
      y = H - M
    }
  }
  const line = (s: string, opts: { size?: number; f?: typeof font; indent?: number; gray?: boolean } = {}): void => {
    const size = opts.size ?? 10
    const f = opts.f ?? font
    const x = M + (opts.indent ?? 0)
    const max = W - M - x
    // Wrap at word breaks to the width left.
    const words = pdfSafe(s).split(/\s+/).filter(Boolean)
    let cur = ''
    const flush = (): void => {
      need(size * 1.35)
      page.drawText(cur, { x, y: y - size, size, font: f, color: opts.gray ? rgb(0.4, 0.4, 0.4) : undefined })
      y -= size * 1.35
      cur = ''
    }
    for (const w of words.length ? words : ['']) {
      const next = cur ? `${cur} ${w}` : w
      if (cur && f.widthOfTextAtSize(next, size) > max) flush()
      cur = cur ? `${cur} ${w}` : w
    }
    flush()
  }
  const when = (d: Date | null): string => (d ? d.toISOString().slice(0, 16).replace('T', ' ') : 'no date')
  line(`Comments on ${title}`, { size: 16, f: bold })
  line(`${list.length} comment${list.length === 1 ? '' : 's'}, summarized ${when(new Date())} (UTC times)`, { gray: true })
  y -= 8
  const names = new Set(list.map((c) => c.name))
  const tops = list.filter((c) => !c.replyTo || !names.has(c.replyTo))
  const repliesOf = (n: string): PdfComment[] => list.filter((c) => c.replyTo === n)
  let lastPage = 0
  const entry = (c: PdfComment, depth: number): void => {
    const indent = depth * 18
    if (c.state && !c.text) line(`${c.author || 'Someone'} set the state to ${c.state}, ${when(c.date)}`, { indent, gray: true })
    else {
      need(30)
      line(`${depth ? 'Reply' : c.kind}  -  ${c.author || 'no author'}  -  ${when(c.date)}`, { size: 9, f: bold, indent })
      if (c.text) for (const para of c.text.split(/\r\n|\r|\n/)) line(para, { indent: indent + 8 })
    }
    for (const r of repliesOf(c.name)) entry(r, depth + 1)
    if (!depth) y -= 5
  }
  for (const c of tops) {
    if (c.page !== lastPage) {
      y -= 6
      need(40)
      line(`Page ${c.page}`, { size: 12, f: bold })
      lastPage = c.page
    }
    entry(c, 0)
  }
  out.setTitle(`Comments on ${title}`)
  return out.save()
}

// ---------------------------------------------------------------- XFDF

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
const hex = (c: number[]): string | null => {
  const rgb = c.length === 3 ? c : c.length === 1 ? [c[0], c[0], c[0]] : c.length === 4 ? [(1 - c[0]) * (1 - c[3]), (1 - c[1]) * (1 - c[3]), (1 - c[2]) * (1 - c[3])] : null
  return rgb ? `#${rgb.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}` : null
}
const FLAGS: [number, string][] = [[1, 'invisible'], [2, 'hidden'], [4, 'print'], [8, 'nozoom'], [16, 'norotate'], [32, 'noview'], [64, 'readonly'], [128, 'locked'], [256, 'togglenoview']]
const pairs = (n: number[]): string => n.map((v, i) => `${v}${i % 2 ? ';' : ','}`).join('').replace(/;$/, '')

function toXfdf(doc: PDFDocument, fileName: string): string {
  const all = found(doc)
  const byRef = new Map(all.filter((f) => f.ref).map((f) => [f.ref!, f.name]))
  const parts = all.map((f) => {
    const d = f.dict
    const a: Record<string, string> = { page: String(f.page - 1), name: f.name }
    const r = nums(d.lookup(PDFName.of('Rect')))
    if (r.length === 4) a.rect = r.join(',')
    const color = hex(nums(d.lookup(PDFName.of('C'))))
    if (color) a.color = color
    const str = (k: string, attr: string): void => {
      const v = text(d.lookup(PDFName.of(k)))
      if (v) a[attr] = v
    }
    str('T', 'title')
    str('M', 'date')
    str('CreationDate', 'creationdate')
    str('Subj', 'subject')
    str('State', 'state')
    str('StateModel', 'statemodel')
    const ca = d.lookup(PDFName.of('CA'))
    if (ca instanceof PDFNumber) a.opacity = String(ca.asNumber())
    const fl = d.lookup(PDFName.of('F'))
    if (fl instanceof PDFNumber) a.flags = FLAGS.filter(([b]) => fl.asNumber() & b).map(([, n]) => n).join(',')
    const irt = d.get(PDFName.of('IRT'))
    if (irt instanceof PDFRef && byRef.has(irt)) a.inreplyto = byRef.get(irt)!
    const rt = d.lookup(PDFName.of('RT'))
    if (rt instanceof PDFName && rt.decodeText() === 'Group') a.replyType = 'group'
    const name = d.lookup(PDFName.of('Name'))
    if (name instanceof PDFName) a.icon = name.decodeText()
    const bs = d.lookup(PDFName.of('BS'))
    const w = bs instanceof PDFDict ? bs.lookup(PDFName.of('W')) : undefined
    if (w instanceof PDFNumber) a.width = String(w.asNumber())
    const ic = hex(nums(d.lookup(PDFName.of('IC'))))
    if (ic) a['interior-color'] = ic
    const be = d.lookup(PDFName.of('BE'))
    if (be instanceof PDFDict && String(be.get(PDFName.of('S'))) === '/C') {
      a.style = 'cloudy'
      const i = be.lookup(PDFName.of('I'))
      a.intensity = i instanceof PDFNumber ? String(i.asNumber()) : '1'
    }
    const qp = nums(d.lookup(PDFName.of('QuadPoints')))
    if (qp.length) a.coords = qp.join(',')
    const l = nums(d.lookup(PDFName.of('L')))
    if (l.length === 4) {
      a.start = `${l[0]},${l[1]}`
      a.end = `${l[2]},${l[3]}`
      const le = d.lookup(PDFName.of('LE'))
      if (le instanceof PDFArray) [a.head, a.tail] = le.asArray().map((x) => (x instanceof PDFName ? x.decodeText() : 'None'))
    }
    const q = d.lookup(PDFName.of('Q'))
    if (q instanceof PDFNumber) a.justification = ['left', 'centered', 'right'][q.asNumber()] ?? 'left'
    let inner = ''
    const contents = text(d.lookup(PDFName.of('Contents')))
    if (contents) inner += `<contents>${esc(contents)}</contents>`
    const da = text(d.lookup(PDFName.of('DA')))
    if (da) inner += `<defaultappearance>${esc(da)}</defaultappearance>`
    const ink = d.lookup(PDFName.of('InkList'))
    if (ink instanceof PDFArray) inner += `<inklist>${ink.asArray().map((g) => `<gesture>${pairs(nums(g instanceof PDFRef ? d.context.lookup(g) : g))}</gesture>`).join('')}</inklist>`
    const vs = nums(d.lookup(PDFName.of('Vertices')))
    if (vs.length) inner += `<vertices>${pairs(vs)}</vertices>`
    const attrs = Object.entries(a).map(([k, v]) => ` ${k}="${esc(v)}"`).join('')
    const tag = XFDF_NAME[f.subtype]
    return inner ? `<${tag}${attrs}>${inner}</${tag}>` : `<${tag}${attrs}/>`
  })
  return `<?xml version="1.0" encoding="UTF-8"?>\n<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">\n<annots>\n${parts.join('\n')}\n</annots>\n<f href="${esc(fileName)}"/>\n</xfdf>\n`
}

interface XNode {
  name: string
  attrs: Record<string, string>
  kids: XNode[]
  text: string
}

const unent = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" } as Record<string, string>)[e.toLowerCase()]
  )

/** Enough XML for XFDF: elements, attributes, text, CDATA; comments and declarations skipped. */
function parseXml(s: string): XNode {
  const root: XNode = { name: '#root', attrs: {}, kids: [], text: '' }
  const stack = [root]
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<![^>]*>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g
  for (const m of s.matchAll(re)) {
    const top = stack[stack.length - 1]
    if (m[1] !== undefined) top.text += m[1]
    else if (m[2]) {
      const name = m[2].replace(/^.*:/, '')
      const at = stack.map((n) => n.name).lastIndexOf(name)
      if (at > 0) stack.length = at
    } else if (m[3]) {
      const attrs: Record<string, string> = {}
      for (const a of (m[4] ?? '').matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1].replace(/^.*:/, '')] = unent(a[2] ?? a[3] ?? '')
      const node: XNode = { name: m[3].replace(/^.*:/, ''), attrs, kids: [], text: '' }
      top.kids.push(node)
      if (!m[5]) stack.push(node)
    } else if (m[6] !== undefined) top.text += unent(m[6])
  }
  return root
}

const allText = (n: XNode): string => n.text + n.kids.map((k) => (k.name === 'p' || k.name === 'br' ? '\n' : '') + allText(k)).join('')
const numList = (s: string | undefined): number[] => (s ? s.split(/[,;\s]+/).filter(Boolean).map(Number).filter((n) => Number.isFinite(n)) : [])
const rgbOf = (s: string | undefined): number[] | null => {
  const m = s ? /^#?([0-9a-f]{6})$/i.exec(s.trim()) : null
  return m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255) : null
}

interface Incoming {
  page: number
  name: string | null
  replyTo: string | null
  /** For FDF: the reply's target as an object number in the FDF file. */
  replyRef?: PDFRef
  ref?: PDFRef
  entries: (ctx: PDFContext) => PDFDict
}

function fromXfdf(xml: string): Incoming[] {
  const root = parseXml(xml)
  const xfdf = root.kids.find((k) => k.name === 'xfdf')
  const annots = xfdf?.kids.find((k) => k.name === 'annots')
  if (!xfdf) throw new PdfError('input', "That file isn't XFDF: it has no <xfdf> element.")
  return (annots?.kids ?? []).flatMap((n): Incoming[] => {
    const subtype = SUBTYPE[n.name]
    const page = Number(n.attrs.page)
    if (!subtype || !Number.isInteger(page)) return []
    const a = n.attrs
    return [
      {
        page: page + 1,
        name: a.name ?? null,
        replyTo: a.inreplyto ?? null,
        entries: (ctx) => {
          const d = ctx.obj({ Type: 'Annot', Subtype: subtype }) as PDFDict
          const set = (k: string, v: PDFObject | undefined | null): void => void (v && d.set(PDFName.of(k), v))
          const rect = numList(a.rect)
          set('Rect', ctx.obj(rect.length === 4 ? rect : [0, 0, 0, 0]))
          for (const [attr, key] of [['title', 'T'], ['subject', 'Subj']] as const) if (a[attr]) set(key, PDFHexString.fromText(a[attr]))
          for (const [attr, key] of [['name', 'NM'], ['date', 'M'], ['creationdate', 'CreationDate'], ['state', 'State'], ['statemodel', 'StateModel']] as const) if (a[attr]) set(key, PDFString.of(a[attr]))
          const c = rgbOf(a.color)
          if (c) set('C', ctx.obj(c))
          const ic = rgbOf(a['interior-color'])
          if (ic) set('IC', ctx.obj(ic))
          if (a.opacity && Number.isFinite(Number(a.opacity))) set('CA', PDFNumber.of(Number(a.opacity)))
          const flags = (a.flags ?? 'print').split(',').reduce((n, f) => n | (FLAGS.find(([, name]) => name === f.trim())?.[0] ?? 0), 0)
          set('F', PDFNumber.of(flags))
          if (a.icon) set('Name', PDFName.of(a.icon))
          if (a.width && Number.isFinite(Number(a.width))) set('BS', ctx.obj({ W: Number(a.width) }))
          if (a.style === 'cloudy') set('BE', ctx.obj({ S: 'C', I: Number(a.intensity) || 1 }))
          const coords = numList(a.coords)
          if (coords.length) set('QuadPoints', ctx.obj(coords))
          const s = numList(a.start)
          const e = numList(a.end)
          if (s.length === 2 && e.length === 2) set('L', ctx.obj([...s, ...e]))
          if (a.head || a.tail) set('LE', ctx.obj([PDFName.of(a.head || 'None'), PDFName.of(a.tail || 'None')]))
          if (a.replyType === 'group') set('RT', PDFName.of('Group'))
          if (a.justification) set('Q', PDFNumber.of(Math.max(0, ['left', 'centered', 'right'].indexOf(a.justification))))
          const kid = (k: string): XNode | undefined => n.kids.find((x) => x.name === k)
          const contents = kid('contents') ?? kid('contents-richtext')
          if (contents) set('Contents', PDFHexString.fromText(allText(contents).trim()))
          const da = kid('defaultappearance')
          if (da) set('DA', PDFString.of(allText(da).trim()))
          const ink = kid('inklist')
          if (ink) set('InkList', ctx.obj(ink.kids.filter((g) => g.name === 'gesture').map((g) => numList(allText(g)))))
          const vs = kid('vertices')
          if (vs) set('Vertices', ctx.obj(numList(allText(vs))))
          return d
        }
      }
    ]
  })
}

// ---------------------------------------------------------------- FDF

const latin1 = (b: Uint8Array): string => new TextDecoder('latin1').decode(b)

const SKIP = new Set(['P', 'Popup', 'AP', 'AS', 'Parent', 'IRT', 'Page', 'StructParent', 'OC'])

/** A PDF object written out in full: references followed (except into streams, which are left out). */
function inline(o: PDFObject, ctx: PDFContext, depth = 0): string | null {
  if (depth > 12) return null
  if (o instanceof PDFRef) {
    const t = ctx.lookup(o)
    return t ? inline(t, ctx, depth + 1) : null
  }
  if (o instanceof PDFStream) return null
  if (o instanceof PDFDict) {
    const body = o
      .entries()
      .map(([k, v]) => {
        const s = inline(v, ctx, depth + 1)
        return s === null ? '' : `${k.toString()} ${s}`
      })
      .filter(Boolean)
    return `<< ${body.join(' ')} >>`
  }
  if (o instanceof PDFArray) return `[${o.asArray().map((v) => inline(v, ctx, depth + 1) ?? 'null').join(' ')}]`
  return o.toString()
}

function toFdf(doc: PDFDocument, fileName: string): Uint8Array {
  const all = found(doc)
  const num = new Map(all.filter((f) => f.ref).map((f, i) => [f.ref!, i + 2]))
  const objs = all.map((f, i) => {
    const body = f.dict
      .entries()
      .filter(([k]) => !SKIP.has(k.decodeText()))
      .map(([k, v]) => {
        const s = inline(v, doc.context)
        return s === null ? '' : `${k.toString()} ${s}`
      })
      .filter(Boolean)
    if (!f.dict.has(PDFName.of('NM'))) body.push(`/NM ${PDFString.of(f.name).toString()}`)
    body.push(`/Page ${f.page - 1}`)
    const irt = f.dict.get(PDFName.of('IRT'))
    if (irt instanceof PDFRef && num.has(irt)) body.push(`/IRT ${num.get(irt)} 0 R`)
    return `${i + 2} 0 obj\n<< ${body.join(' ')} >>\nendobj\n`
  })
  const refs = all.map((_, i) => `${i + 2} 0 R`).join(' ')
  const src = `%FDF-1.2\n%âãÏÓ\n1 0 obj\n<< /FDF << /Annots [${refs}] /F ${PDFHexString.fromText(fileName).toString()} >> >>\nendobj\n${objs.join('')}trailer\n<< /Root 1 0 R >>\n%%EOF\n`
  return Uint8Array.from(src, (ch) => ch.charCodeAt(0) & 0xff)
}

/** Copies an object from the FDF into the PDF; streams are left out. */
function copyIn(o: PDFObject, from: PDFContext, to: PDFContext, depth = 0): PDFObject | null {
  if (depth > 12) return null
  if (o instanceof PDFRef) {
    const t = from.lookup(o)
    return t ? copyIn(t, from, to, depth + 1) : null
  }
  if (o instanceof PDFStream) return null
  if (o instanceof PDFDict) {
    const d = to.obj({}) as PDFDict
    for (const [k, v] of o.entries()) {
      const c = copyIn(v, from, to, depth + 1)
      if (c) d.set(k, c)
    }
    return d
  }
  if (o instanceof PDFArray) return to.obj(o.asArray().map((v) => copyIn(v, from, to, depth + 1) ?? to.obj(0)))
  return o
}

async function fromFdf(bytes: Uint8Array): Promise<Incoming[]> {
  const patched = bytes.slice()
  patched.set([0x25, 0x50, 0x44, 0x46], latin1(patched.subarray(0, 1024)).indexOf('%FDF'))
  let ctx: PDFContext
  try {
    ctx = await PDFParser.forBytesWithOptions(patched).parseDocument()
  } catch {
    throw new PdfError('input', "That FDF file can't be read; it may be damaged.")
  }
  const root = ctx.lookup(ctx.trailerInfo.Root)
  const fdf = root instanceof PDFDict ? root.lookupMaybe(PDFName.of('FDF'), PDFDict) : undefined
  const annots = fdf?.lookupMaybe(PDFName.of('Annots'), PDFArray)
  if (!fdf) throw new PdfError('input', "That file isn't FDF: it has no /FDF dictionary.")
  return (annots?.asArray() ?? []).flatMap((r): Incoming[] => {
    const d = r instanceof PDFRef ? ctx.lookup(r) : r
    if (!(d instanceof PDFDict)) return []
    const sub = d.get(PDFName.of('Subtype'))
    const page = d.lookup(PDFName.of('Page'))
    if (!(sub instanceof PDFName) || !MARKUP.includes(sub.decodeText()) || !(page instanceof PDFNumber)) return []
    const irt = d.get(PDFName.of('IRT'))
    return [
      {
        page: page.asNumber() + 1,
        name: text(d.lookup(PDFName.of('NM'))),
        replyTo: null,
        replyRef: irt instanceof PDFRef ? irt : undefined,
        ref: r instanceof PDFRef ? r : undefined,
        entries: (to) => {
          const out = to.obj({}) as PDFDict
          for (const [k, v] of d.entries()) {
            if (SKIP.has(k.decodeText())) continue
            const c = copyIn(v, ctx, to)
            if (c) out.set(k, c)
          }
          return out
        }
      }
    ]
  })
}

// ---------------------------------------------------------------- export and import

export async function exportComments(bytes: Uint8Array, format: 'xfdf' | 'fdf', fileName: string): Promise<{ data: Uint8Array; count: number }> {
  const doc = await loadPdf(bytes)
  const count = found(doc).length
  if (!count) throw new PdfError('input', 'This PDF has no comments to export.')
  return { data: format === 'xfdf' ? new TextEncoder().encode(toXfdf(doc, fileName)) : toFdf(doc, fileName), count }
}

/**
 * Adds the comments in an XFDF or FDF file to the PDF. Comments whose name is already in the PDF are skipped, so
 * importing the same file twice adds nothing. Replies are linked to what they answer.
 */
export async function importComments(bytes: Uint8Array, data: Uint8Array): Promise<{ bytes: Uint8Array; added: number; skipped: number }> {
  const head = latin1(data.subarray(0, 1024))
  const incoming = head.includes('%FDF') ? await fromFdf(data) : /<xfdf|<\?xml/.test(head) ? fromXfdf(new TextDecoder().decode(data)) : null
  if (!incoming) throw new PdfError('input', "That file isn't FDF or XFDF comments.")
  const doc = await loadPdf(bytes)
  const pages = doc.getPages()
  const have = new Map(found(doc).filter((f) => f.ref && text(f.dict.lookup(PDFName.of('NM')))).map((f) => [f.name, f.ref!]))
  const added = new Map<string, PDFRef>()
  const byFdfRef = new Map<PDFRef, PDFRef>()
  const replies: { dict: PDFDict; to: string | null; fdf?: PDFRef }[] = []
  let skipped = 0
  let count = 0
  for (const c of incoming) {
    const page = pages[c.page - 1]
    if (!page || (c.name && have.has(c.name))) {
      skipped++
      continue
    }
    const dict = c.entries(doc.context)
    dict.set(PDFName.of('P'), page.ref)
    const ref = doc.context.register(dict)
    page.node.addAnnot(ref)
    count++
    if (c.name) added.set(c.name, ref)
    if (c.ref) byFdfRef.set(c.ref, ref)
    if (c.replyTo || c.replyRef) replies.push({ dict, to: c.replyTo, fdf: c.replyRef })
  }
  for (const r of replies) {
    const target = (r.to && (added.get(r.to) ?? have.get(r.to))) || (r.fdf && byFdfRef.get(r.fdf))
    if (target) r.dict.set(PDFName.of('IRT'), target)
  }
  return { bytes: await doc.save(), added: count, skipped }
}
