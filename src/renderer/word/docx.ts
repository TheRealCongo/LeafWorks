/**
 * Word documents (.docx: Office Open XML, ISO/IEC 29500, transitional) for the Word editor. The package is read and
 * written with fflate; word/document.xml's body becomes the editor's document (TipTap JSON) and goes back.
 *
 * Only the body is rewritten. Every other part (styles, numbering, headers, footers, comments, settings, the theme,
 * media) is written back byte for byte, except for what an edit adds: a list definition, a picture, a link's
 * relationship. In the body, what the editor doesn't model is kept: the element is remembered (`KEPT`) and written back
 * as it was. What it does model (bold, a font, a paragraph's alignment...) is compared with what the file had, and the
 * XML is only touched where it differs, so a run or paragraph nobody edited is written exactly as it was read.
 *
 * Built from the published standard; nothing here comes from Word's own code.
 */
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import type { JSONContent } from '@tiptap/core'

export const NS = {
  w: 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  pic: 'http://schemas.openxmlformats.org/drawingml/2006/picture',
  rel: 'http://schemas.openxmlformats.org/package/2006/relationships',
  ct: 'http://schemas.openxmlformats.org/package/2006/content-types'
} as const
const STRICT_W = 'http://purl.oclc.org/ooxml/wordprocessingml/main'

const REL_TYPE = {
  officeDocument: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
  styles: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles',
  numbering: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering',
  theme: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme',
  hyperlink: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
  image: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
  fontTable: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable'
}
const NUMBERING_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml'
export const IMAGE_CT: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp' }

/** Why a file can't be opened as a Word document, in plain words. */
export class DocxError extends Error {}

// ---------------------------------------------------------------- XML helpers

const parser = (): DOMParser => new DOMParser()

export function parseXml(text: string, what: string): Document {
  const doc = parser().parseFromString(text, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length) throw new DocxError(`${what} is not well-formed XML, so the file is damaged.`)
  return doc
}

/**
 * Text without the characters XML 1.0 forbids: C0 controls other than tab, line feed and carriage return, U+FFFE,
 * U+FFFF and unpaired surrogates. Written into a part, even as a character reference, they leave it unreadable to Word
 * and to LeafWorks. Every piece of user text the writer puts into XML goes through this.
 */
export const xmlSafe = (s: string): string => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')

export function serializeXml(doc: Document): string {
  const text = new XMLSerializer().serializeToString(doc).replace(/^<\?xml[^>]*\?>\s*/, '')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n${text}`
}

/** Whether a node is a w: element (with this local name). A plain boolean, not a type guard: the callers have Elements. */
const isW = (n: Node | null, local?: string): boolean => !!n && n.nodeType === 1 && (n as Element).namespaceURI === NS.w && (!local || (n as Element).localName === local)
const elementsOf = (el: Element): Element[] => Array.from(el.childNodes).filter((n): n is Element => n.nodeType === 1)
/** The first `w:` child with this local name. */
export function wChild(el: Element | null | undefined, local: string): Element | null {
  if (!el) return null
  for (const c of elementsOf(el)) if (isW(c, local)) return c
  return null
}
export const wAttr = (el: Element | null | undefined, name: string): string | null => (el ? (el.getAttributeNS(NS.w, name) ?? (el.hasAttribute(`w:${name}`) ? el.getAttribute(`w:${name}`) : null)) : null)
const wVal = (el: Element | null | undefined): string | null => wAttr(el, 'val')
/** An on/off property: present with no val, or val 1/true/on. */
export const onOff = (el: Element | null): boolean => !!el && !['0', 'false', 'off', 'none'].includes((wVal(el) ?? '1').toLowerCase())
const num = (v: string | null): number | null => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null)

/** Elements kept as read, by id. Shared by every open Word document, so a copy and paste between two keeps them. */
const KEPT = new Map<string, Element>()
let keptCount = 0
/**
 * The package each element kept while reading a file came from. A paste checks it (store/words.ts): an element from
 * another document's package can point at parts, notes or comments this one lacks.
 */
const OWNER = new Map<string, WordPackage>()
let reading: WordPackage | null = null
function keep(el: Element): string {
  const id = `k${++keptCount}`
  KEPT.set(id, el)
  if (reading) OWNER.set(id, reading)
  return id
}
export const keptElement = (id: string | null | undefined): Element | null => (id ? (KEPT.get(id) ?? null) : null)
/** The package a kept element was read from; null for one LeafWorks made. */
export const keptOwner = (id: string | null | undefined): WordPackage | null => (id ? (OWNER.get(id) ?? null) : null)

/** Whether a kept element points into its own package: a relationship id, or a note or comment reference or range. */
export function pointsIntoPackage(id: string | null | undefined): boolean {
  const el = keptElement(id)
  if (!el) return false
  return [el, ...Array.from(el.getElementsByTagName('*'))].some(
    (e) => Array.from(e.attributes).some((a) => a.namespaceURI === NS.r) || (e.namespaceURI === NS.w && /^(footnoteReference|endnoteReference|commentReference|commentRangeStart|commentRangeEnd)$/.test(e.localName))
  )
}

// ---------------------------------------------------------------- the package

export interface Rel {
  id: string
  type: string
  target: string
  external: boolean
}

export interface WordPackage {
  /** Every part, by its path in the package. */
  files: Record<string, Uint8Array>
  /** The main document part, usually word/document.xml. */
  docPath: string
  /** Its folder ('word/'), for relationship targets. */
  docDir: string
  relsPath: string
}

const dirOf = (p: string): string => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '')
const relsPathOf = (part: string): string => `${dirOf(part)}_rels/${part.slice(dirOf(part).length)}.rels`

/** Resolves a relationship target against the part's folder (`..` and a leading `/` included). */
export function resolveTarget(dir: string, target: string): string {
  const parts = (target.startsWith('/') ? target.slice(1) : dir + target).split('/')
  const out: string[] = []
  for (const p of parts) {
    if (p === '..') out.pop()
    else if (p && p !== '.') out.push(p)
  }
  return out.join('/')
}

export function readRels(pkg: WordPackage, relsPath = pkg.relsPath): Rel[] {
  const bytes = pkg.files[relsPath]
  if (!bytes) return []
  const doc = parseXml(strFromU8(bytes), relsPath)
  return Array.from(doc.getElementsByTagNameNS(NS.rel, 'Relationship')).map((r) => ({
    id: r.getAttribute('Id') ?? '',
    type: r.getAttribute('Type') ?? '',
    target: r.getAttribute('Target') ?? '',
    external: r.getAttribute('TargetMode') === 'External'
  }))
}

/** Adds a relationship to the main document and returns its id. */
export function addRel(pkg: WordPackage, type: string, target: string, external = false): string {
  const bytes = pkg.files[pkg.relsPath]
  const doc = bytes
    ? parseXml(strFromU8(bytes), pkg.relsPath)
    : parseXml(`<Relationships xmlns="${NS.rel}"/>`, pkg.relsPath)
  const ids = new Set(Array.from(doc.getElementsByTagNameNS(NS.rel, 'Relationship')).map((r) => r.getAttribute('Id')))
  let n = ids.size + 1
  while (ids.has(`rId${n}`)) n++
  const rel = doc.createElementNS(NS.rel, 'Relationship')
  rel.setAttribute('Id', `rId${n}`)
  rel.setAttribute('Type', type)
  rel.setAttribute('Target', target)
  if (external) rel.setAttribute('TargetMode', 'External')
  doc.documentElement.appendChild(rel)
  pkg.files[pkg.relsPath] = strToU8(serializeXml(doc))
  return `rId${n}`
}

function addContentType(pkg: WordPackage, kind: 'Default' | 'Override', key: string, type: string): void {
  const path = '[Content_Types].xml'
  const doc = parseXml(strFromU8(pkg.files[path]), path)
  const attr = kind === 'Default' ? 'Extension' : 'PartName'
  for (const e of Array.from(doc.getElementsByTagNameNS(NS.ct, kind))) if ((e.getAttribute(attr) ?? '').toLowerCase() === key.toLowerCase()) return
  const e = doc.createElementNS(NS.ct, kind)
  e.setAttribute(attr, key)
  e.setAttribute('ContentType', type)
  doc.documentElement.appendChild(e)
  pkg.files[path] = strToU8(serializeXml(doc))
}

/** Opens a .docx's bytes. Says in plain words why when it isn't a Word document LeafWorks can edit. */
export function readPackage(bytes: Uint8Array): WordPackage {
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes)
  } catch {
    throw new DocxError("It isn't a Word document: a .docx is a zip package and this file isn't one. An old .doc file has to be saved as .docx in Word first.")
  }
  if (!files['[Content_Types].xml']) throw new DocxError("It isn't a Word document: the package has no list of its parts.")
  const pkg0 = { files, docPath: '', docDir: '', relsPath: '' }
  const root = readRels(pkg0, '_rels/.rels').find((r) => r.type === REL_TYPE.officeDocument || r.type.endsWith('/officeDocument'))
  const docPath = root ? resolveTarget('', root.target) : 'word/document.xml'
  if (!files[docPath]) throw new DocxError("It isn't a Word document: there is no main document part in it.")
  const text = strFromU8(files[docPath])
  if (text.includes(STRICT_W)) throw new DocxError('It is saved as Strict Open XML, which LeafWorks cannot edit yet. Save it in Word as a regular Word Document (.docx) first.')
  if (!text.includes(NS.w)) throw new DocxError("It isn't a Word document: the main part is not WordprocessingML (a spreadsheet or a slide deck, perhaps).")
  return { files, docPath, docDir: dirOf(docPath), relsPath: relsPathOf(docPath) }
}

/** The package as a .docx's bytes. [Content_Types].xml goes first; pictures are stored, not compressed again. */
export function writePackage(pkg: WordPackage): Uint8Array {
  const out: Zippable = {}
  out['[Content_Types].xml'] = pkg.files['[Content_Types].xml']
  for (const [name, bytes] of Object.entries(pkg.files)) {
    if (name === '[Content_Types].xml') continue
    out[name] = /\.(png|jpe?g|gif|bmp|webp)$/i.test(name) ? [bytes, { level: 0 }] : bytes
  }
  return zipSync(out, { level: 6 })
}

const partText = (pkg: WordPackage, path: string | null): string | null => (path && pkg.files[path] ? strFromU8(pkg.files[path]) : null)
/** The part a relationship of the main document points to, by type. */
export function relPart(pkg: WordPackage, type: string): string | null {
  const rel = readRels(pkg).find((r) => r.type === type && !r.external)
  return rel ? resolveTarget(pkg.docDir, rel.target) : null
}

// ---------------------------------------------------------------- styles, theme, fonts

export interface StyleDef {
  id: string
  name: string
  type: string
  basedOn: string | null
  next: string | null
  /** A Quick Style (w:qFormat): Word shows it in its Styles gallery. */
  quick: boolean
  /**
   * Word keeps it out of its style lists until it is used (w:semiHidden or w:hidden). Word writes its unused Heading 2-9
   * as hidden Quick Styles, and those stay listed (paragraphStyleChoices).
   */
  hidden: boolean
  priority: number
  isDefault: boolean
  rPr: Element | null
  pPr: Element | null
  tblPr: Element | null
}

export interface WordStyles {
  byId: Map<string, StyleDef>
  defaultPara: string | null
  docRPr: Element | null
  docPPr: Element | null
  minorFont: string | null
  majorFont: string | null
  /** Fonts the document names (its font table). */
  fonts: string[]
}

export function readStyles(pkg: WordPackage): WordStyles {
  const out: WordStyles = { byId: new Map(), defaultPara: null, docRPr: null, docPPr: null, minorFont: null, majorFont: null, fonts: [] }
  const text = partText(pkg, relPart(pkg, REL_TYPE.styles))
  if (text) {
    const doc = parseXml(text, 'The styles part')
    const defaults = doc.getElementsByTagNameNS(NS.w, 'docDefaults')[0]
    out.docRPr = wChild(wChild(defaults, 'rPrDefault'), 'rPr')
    out.docPPr = wChild(wChild(defaults, 'pPrDefault'), 'pPr')
    for (const s of Array.from(doc.getElementsByTagNameNS(NS.w, 'style'))) {
      const id = wAttr(s, 'styleId')
      if (!id) continue
      const def: StyleDef = {
        id,
        name: wVal(wChild(s, 'name')) ?? id,
        type: wAttr(s, 'type') ?? 'paragraph',
        basedOn: wVal(wChild(s, 'basedOn')),
        next: wVal(wChild(s, 'next')),
        quick: onOff(wChild(s, 'qFormat')),
        hidden: onOff(wChild(s, 'semiHidden')) || onOff(wChild(s, 'hidden')),
        priority: num(wVal(wChild(s, 'uiPriority'))) ?? 99,
        isDefault: ['1', 'true', 'on'].includes((wAttr(s, 'default') ?? '').toLowerCase()),
        rPr: wChild(s, 'rPr'),
        pPr: wChild(s, 'pPr'),
        tblPr: wChild(s, 'tblPr')
      }
      out.byId.set(id, def)
      if (def.type === 'paragraph' && def.isDefault) out.defaultPara = id
    }
  }
  const theme = partText(pkg, relPart(pkg, REL_TYPE.theme))
  if (theme) {
    const doc = parseXml(theme, 'The theme part')
    const latin = (which: string): string | null => {
      const f = doc.getElementsByTagNameNS(NS.a, which)[0]
      const l = f ? Array.from(f.getElementsByTagNameNS(NS.a, 'latin'))[0] : null
      return l?.getAttribute('typeface') || null
    }
    out.minorFont = latin('minorFont')
    out.majorFont = latin('majorFont')
  }
  const fontTable = partText(pkg, relPart(pkg, REL_TYPE.fontTable))
  if (fontTable) {
    const doc = parseXml(fontTable, 'The font table')
    out.fonts = Array.from(doc.getElementsByTagNameNS(NS.w, 'font')).map((f) => wAttr(f, 'name') ?? '').filter(Boolean)
  }
  return out
}

/** Built-in names Word shows differently from its lower-case style name (Word's UI names). */
const BUILT_IN_LABELS: Record<string, string> = {
  'annotation text': 'Comment Text',
  'annotation subject': 'Comment Subject',
  macro: 'Macro Text',
  'toa heading': 'TOA Heading',
  'table of figures': 'Table of Figures',
  'table of authorities': 'Table of Authorities',
  'footnote text': 'Footnote Text',
  'endnote text': 'Endnote Text',
  'index heading': 'Index Heading',
  'envelope address': 'Envelope Address',
  'envelope return': 'Envelope Return'
}

/**
 * A style's name as Word's lists show it: the built-in lower-case names ("heading 1") capitalized, "toc 1" as TOC 1,
 * and the few built-ins Word names differently (BUILT_IN_LABELS).
 */
export const styleLabel = (s: StyleDef): string => {
  const key = s.name.toLowerCase()
  const toc = /^toc (\d)$/.exec(key)
  if (toc) return `TOC ${toc[1]}`
  return BUILT_IN_LABELS[key] ?? s.name.replace(/^./, (c) => c.toUpperCase())
}

/**
 * The Word bar's Paragraph style list. First the document's Quick Styles (Word's Styles gallery) and its default
 * paragraph style, the default at the top; then every other paragraph style it defines, by name. A hidden style that
 * isn't a Quick Style is left out unless the paragraph at the cursor uses it (`current`); hidden Quick Styles stay,
 * because Word writes its unused Heading 2-9 that way. A file with no Quick Styles at all, as Google Docs writes them,
 * still offers its headings, Title and Subtitle this way.
 */
export function paragraphStyleChoices(styles: WordStyles, current: string | null): { quick: StyleDef[]; more: StyleDef[] } {
  const shown = (d: StyleDef): boolean => d.type === 'paragraph' && (!d.hidden || d.quick || d.isDefault || d.id === current)
  const byName = (a: StyleDef, b: StyleDef): number => styleLabel(a).localeCompare(styleLabel(b))
  const rank = (d: StyleDef): number => (d.isDefault ? -1 : d.priority)
  const all = [...styles.byId.values()].filter(shown)
  const quick = all.filter((d) => d.quick || d.isDefault).sort((a, b) => rank(a) - rank(b) || byName(a, b))
  const more = all.filter((d) => !d.quick && !d.isDefault).sort(byName)
  return { quick, more }
}

// ---------------------------------------------------------------- numbering

export interface ListLevel {
  fmt: string
  text: string
  start: number
  indLeft: number | null
  hanging: number | null
  font: string | null
}

export interface WordNumbering {
  /** By numId: its levels 0 to 8 (start overrides applied). */
  nums: Map<string, ListLevel[]>
}

export function readNumbering(pkg: WordPackage): WordNumbering {
  const out: WordNumbering = { nums: new Map() }
  const text = partText(pkg, relPart(pkg, REL_TYPE.numbering))
  if (!text) return out
  const doc = parseXml(text, 'The numbering part')
  const abstracts = new Map<string, ListLevel[]>()
  for (const a of Array.from(doc.getElementsByTagNameNS(NS.w, 'abstractNum'))) {
    const levels: ListLevel[] = Array.from({ length: 9 }, () => ({ fmt: 'decimal', text: '', start: 1, indLeft: null, hanging: null, font: null }))
    for (const lvl of elementsOf(a).filter((e) => isW(e, 'lvl'))) {
      const i = num(wAttr(lvl, 'ilvl')) ?? 0
      if (i < 0 || i > 8) continue
      const ind = wChild(wChild(lvl, 'pPr'), 'ind')
      levels[i] = {
        fmt: wVal(wChild(lvl, 'numFmt')) ?? 'decimal',
        text: wVal(wChild(lvl, 'lvlText')) ?? '',
        start: num(wVal(wChild(lvl, 'start'))) ?? 1,
        indLeft: num(wAttr(ind, 'left') ?? wAttr(ind, 'start')),
        hanging: num(wAttr(ind, 'hanging')),
        font: wAttr(wChild(wChild(lvl, 'rPr'), 'rFonts'), 'ascii')
      }
    }
    abstracts.set(wAttr(a, 'abstractNumId') ?? '', levels)
  }
  for (const n of Array.from(doc.getElementsByTagNameNS(NS.w, 'num'))) {
    const id = wAttr(n, 'numId')
    const base = abstracts.get(wVal(wChild(n, 'abstractNumId')) ?? '')
    if (!id || !base) continue
    const levels = base.map((l) => ({ ...l }))
    for (const o of elementsOf(n).filter((e) => isW(e, 'lvlOverride'))) {
      const i = num(wAttr(o, 'ilvl')) ?? -1
      const start = num(wVal(wChild(o, 'startOverride')))
      if (i >= 0 && i <= 8 && start !== null) levels[i].start = start
    }
    out.nums.set(id, levels)
  }
  return out
}

/** Whether a list is bulleted or numbered, by its first level. */
export const listKind = (levels: ListLevel[] | undefined): 'bullet' | 'number' | null => (!levels ? null : levels[0].fmt === 'bullet' ? 'bullet' : 'number')

const BULLETS = ['•', 'o', '▪']
const NUMBER_FMTS = ['decimal', 'lowerLetter', 'lowerRoman']

/**
 * A list definition of this kind (bulleted, or numbered 1. a. i.) for the bar's Bullets and Numbering: the first the
 * document has, or a new one added to its numbering part (made, with its relationship and content type, if the
 * document has none). Returns its numId.
 */
export function ensureList(pkg: WordPackage, kind: 'bullet' | 'number'): string {
  for (const [id, levels] of readNumbering(pkg).nums) if (listKind(levels) === kind) return id
  let path = relPart(pkg, REL_TYPE.numbering)
  if (!path) {
    path = `${pkg.docDir}numbering.xml`
    pkg.files[path] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<w:numbering xmlns:w="${NS.w}"/>`)
    addRel(pkg, REL_TYPE.numbering, 'numbering.xml')
    addContentType(pkg, 'Override', `/${path}`, NUMBERING_CT)
  }
  const doc = parseXml(strFromU8(pkg.files[path]), 'The numbering part')
  const root = doc.documentElement
  const w = (local: string, attrs: Record<string, string> = {}, kids: Element[] = []): Element => {
    const e = doc.createElementNS(NS.w, `w:${local}`)
    for (const [k, v] of Object.entries(attrs)) e.setAttributeNS(NS.w, `w:${k}`, v)
    for (const k of kids) e.appendChild(k)
    return e
  }
  const ids = (tag: string, attr: string): number[] => Array.from(doc.getElementsByTagNameNS(NS.w, tag)).map((e) => num(wAttr(e, attr)) ?? 0)
  const absId = String(Math.max(-1, ...ids('abstractNum', 'abstractNumId')) + 1)
  const numId = String(Math.max(0, ...ids('num', 'numId')) + 1)
  const levels: Element[] = []
  for (let i = 0; i < 9; i++) {
    const kids = [
      w('start', { val: '1' }),
      w('numFmt', { val: kind === 'bullet' ? 'bullet' : NUMBER_FMTS[i % 3] }),
      w('lvlText', { val: kind === 'bullet' ? BULLETS[i % 3] : `%${i + 1}.` }),
      w('lvlJc', { val: 'left' }),
      w('pPr', {}, [w('ind', { left: String(720 * (i + 1)), hanging: '360' })])
    ]
    if (kind === 'bullet') kids.push(w('rPr', {}, [w('rFonts', { ascii: i % 3 === 1 ? 'Courier New' : 'Arial', hAnsi: i % 3 === 1 ? 'Courier New' : 'Arial', hint: 'default' })]))
    levels.push(w('lvl', { ilvl: String(i) }, kids))
  }
  const abs = w('abstractNum', { abstractNumId: absId }, [w('multiLevelType', { val: 'hybridMultilevel' }), ...levels])
  // Every abstractNum comes before the first num.
  const firstNum = Array.from(root.childNodes).find((n) => isW(n, 'num'))
  root.insertBefore(abs, firstNum ?? null)
  root.appendChild(w('num', { numId }, [w('abstractNumId', { val: absId })]))
  pkg.files[path] = strToU8(serializeXml(doc))
  return numId
}

// ---------------------------------------------------------------- reading the body

/** Pictures in the document: their bytes and type by relationship id, for showing them. */
export interface Media {
  byRel: Map<string, { path: string; type: string }>
}

interface ReadCtx {
  pkg: WordPackage
  rels: Map<string, Rel>
  styles: WordStyles
  /** An object URL for a picture part, made once per part. */
  url: (path: string) => string
  /** The document's footnotes and endnotes, so a reference can show its note's text. */
  notes?: WordNotes
  /** The comments by id, so a comment's reference can show who wrote it and what. */
  comments?: Map<string, WordComment>
}

/** One footnote or endnote: its blocks (for the printed page) and its plain text (a reference's tooltip). */
export interface WordNote {
  json: JSONContent
  text: string
}

export interface WordNotes {
  footnote: Map<string, WordNote>
  endnote: Map<string, WordNote>
}

/** One comment from comments.xml, with its thread and Resolved state from commentsExtended.xml. */
export interface WordComment {
  id: string
  author: string
  initials: string
  /** As Word writes it: local wall-clock time with a "Z" on the end, so it is shown as written, not converted. */
  date: string
  text: string
  /** The comment this one replies to (its id), or null for a thread's first comment. */
  parent: string | null
  done: boolean
  /** The w14:paraId of its last paragraph, which threads key on (absent when the file has none). */
  paraId?: string
}

const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml'
const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml'

/**
 * The document's comments. A reply and the Resolved flag live in commentsExtended.xml, keyed by the w14:paraId of each
 * comment's last paragraph (MS-OI29500; Word writes commentsIds and commentsExtensible beside it). Damaged parts give
 * what could be read.
 */
export function readComments(pkg: WordPackage): WordComment[] {
  const text = partText(pkg, relPart(pkg, 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments'))
  if (!text) return []
  const out: WordComment[] = []
  const byPara = new Map<string, WordComment>()
  try {
    const root = parseXml(text, 'The comments').documentElement
    for (const c of elementsOf(root)) {
      if (!isW(c, 'comment')) continue
      const paras = Array.from(c.getElementsByTagNameNS(NS.w, 'p'))
      const item: WordComment = {
        id: wAttr(c, 'id') ?? '',
        author: wAttr(c, 'author') ?? '',
        initials: wAttr(c, 'initials') ?? '',
        date: wAttr(c, 'date') ?? '',
        text: paras.map((p) => Array.from(p.getElementsByTagNameNS(NS.w, 't'), (t) => t.textContent ?? '').join('')).join('\n').trim(),
        parent: null,
        done: false
      }
      out.push(item)
      const last = paras[paras.length - 1]?.getAttributeNS(W14, 'paraId')
      if (last) {
        item.paraId = last
        byPara.set(last, item)
      }
    }
  } catch {
    return out
  }
  const ext = partText(pkg, relPart(pkg, 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended'))
  if (ext) {
    try {
      for (const e of Array.from(parseXml(ext, 'The comment threads').getElementsByTagNameNS(W15, 'commentEx'))) {
        const item = byPara.get(e.getAttributeNS(W15, 'paraId') ?? '')
        if (!item) continue
        item.done = ['1', 'true', 'on'].includes((e.getAttributeNS(W15, 'done') ?? '').toLowerCase())
        item.parent = byPara.get(e.getAttributeNS(W15, 'paraIdParent') ?? '')?.id ?? null
      }
    } catch {
      // Threads unknown: every comment shows on its own.
    }
  }
  return out
}

/** Run properties the editor shows and edits. Anything else in a w:rPr rides along unchanged. */
export interface RunModel {
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  vert: 'superscript' | 'subscript' | null
  color: string | null
  highlight: string | null
  font: string | null
  size: number | null
}

export function readRunModel(rPr: Element | null): RunModel {
  const fonts = wChild(rPr, 'rFonts')
  const color = wVal(wChild(rPr, 'color'))
  const hl = wVal(wChild(rPr, 'highlight'))
  const u = wChild(rPr, 'u')
  const vert = wVal(wChild(rPr, 'vertAlign'))
  const sz = num(wVal(wChild(rPr, 'sz')))
  return {
    bold: onOff(wChild(rPr, 'b')),
    italic: onOff(wChild(rPr, 'i')),
    underline: !!u && (wVal(u) ?? 'single') !== 'none',
    strike: onOff(wChild(rPr, 'strike')),
    vert: vert === 'superscript' || vert === 'subscript' ? vert : null,
    color: color && /^[0-9a-f]{6}$/i.test(color) ? color.toUpperCase() : null,
    highlight: hl && hl !== 'none' ? hl : null,
    font: fonts && !wAttr(fonts, 'asciiTheme') ? wAttr(fonts, 'ascii') : null,
    size: sz !== null ? sz / 2 : null
  }
}

function marksOf(rPr: Element | null, href: string | null): JSONContent['marks'] {
  const m = readRunModel(rPr)
  const marks: NonNullable<JSONContent['marks']> = []
  if (m.bold) marks.push({ type: 'bold' })
  if (m.italic) marks.push({ type: 'italic' })
  if (m.underline) marks.push({ type: 'underline' })
  if (m.strike) marks.push({ type: 'strike' })
  if (m.vert) marks.push({ type: m.vert })
  if (m.color) marks.push({ type: 'textColor', attrs: { color: m.color } })
  if (m.highlight) marks.push({ type: 'highlight', attrs: { color: m.highlight } })
  if (m.font) marks.push({ type: 'fontFamily', attrs: { font: m.font } })
  if (m.size !== null) marks.push({ type: 'fontSize', attrs: { size: m.size } })
  if (href) marks.push({ type: 'link', attrs: { href } })
  if (rPr) marks.push({ type: 'runProps', attrs: { ref: keep(rPr) } })
  return marks.length ? marks : undefined
}

/** What the reader shows for an element it keeps as it is. */
function rawInline(el: Element, kind: string): JSONContent {
  const textOf = (local: string): string => Array.from(el.getElementsByTagNameNS(NS.w, local)).map((t) => t.textContent ?? '').join('')
  const text = kind === 'deleted' ? textOf('delText') : textOf('t')
  return { type: 'wRawInline', attrs: { ref: keep(el), kind, text } }
}

const HIDDEN_INLINE = new Set(['bookmarkStart', 'bookmarkEnd', 'proofErr', 'commentRangeStart', 'commentRangeEnd', 'permStart', 'permEnd', 'moveFromRangeStart', 'moveFromRangeEnd', 'moveToRangeStart', 'moveToRangeEnd'])
const INLINE_KIND: Record<string, string> = { ins: 'inserted', del: 'deleted', moveTo: 'inserted', moveFrom: 'deleted', fldSimple: 'field', sdt: 'control', smartTag: 'text', customXml: 'text', hyperlink: 'link', oMath: 'equation', oMathPara: 'equation' }

/** A run with one child (and the run's properties): how a part of a run the editor doesn't model is kept. */
function runWith(r: Element, child: Element): Element {
  const copy = r.cloneNode(false) as Element
  const rPr = wChild(r, 'rPr')
  if (rPr) copy.appendChild(rPr.cloneNode(true))
  copy.appendChild(child.cloneNode(true))
  return copy
}

function readRun(r: Element, href: string | null, ctx: ReadCtx, out: JSONContent[]): void {
  const rPr = wChild(r, 'rPr')
  let marks: JSONContent['marks'] | null = null
  const runMarks = (): JSONContent['marks'] => (marks ??= marksOf(rPr, href))
  for (const c of elementsOf(r)) {
    if (isW(c, 'rPr')) continue
    if (isW(c, 't') || isW(c, 'delText')) {
      // Deleted text (w:delText, inside a w:del) is text like any other; its w:del gives it the deletion mark.
      const text = c.textContent ?? ''
      if (text) out.push({ type: 'text', text, marks: runMarks() })
    } else if (isW(c, 'tab')) out.push({ type: 'wTab', marks: runMarks() })
    else if (isW(c, 'br')) {
      const type = wAttr(c, 'type')
      if (type === 'page') out.push({ type: 'wPageBreak' })
      else if (!type || type === 'textWrapping') out.push({ type: 'hardBreak', marks: runMarks() })
      else out.push({ type: 'wRawInline', attrs: { ref: keep(runWith(r, c)), kind: 'break', text: '' } })
    } else if (isW(c, 'cr')) out.push({ type: 'hardBreak', marks: runMarks() })
    else if (isW(c, 'footnoteReference') || isW(c, 'endnoteReference')) {
      // Numbered on the page in order (word.css); the note's text shows when the pointer rests on it.
      const kind = isW(c, 'footnoteReference') ? 'footnote' : 'endnote'
      const note = wAttr(c, 'id')
      out.push({ type: 'wRawInline', attrs: { ref: keep(runWith(r, c)), kind, text: '', note, tip: (note && ctx.notes?.[kind].get(note)?.text) || '' } })
    } else if (isW(c, 'commentReference')) {
      // The comment's mark: its author's initials, and its text when the pointer rests on it.
      const id = wAttr(c, 'id')
      const cm = id ? ctx.comments?.get(id) : undefined
      out.push({ type: 'wRawInline', attrs: { ref: keep(runWith(r, c)), kind: 'comment', text: cm?.initials || 'Comment', note: id, tip: cm ? `${cm.author}: ${cm.text}` : '' } })
    } else if (isW(c, 'footnoteRef') || isW(c, 'endnoteRef')) {
      // A note's own number at its start: drawn by whatever lays the notes out.
      out.push({ type: 'wRawInline', attrs: { ref: keep(runWith(r, c)), kind: 'hidden', text: '' } })
    } else if (isW(c, 'lastRenderedPageBreak')) continue
    else if (isW(c, 'drawing')) out.push(readDrawing(r, c, ctx))
    else {
      const kind = isW(c, 'footnoteReference') ? 'footnote' : isW(c, 'endnoteReference') ? 'endnote' : isW(c, 'commentReference') ? 'comment' : isW(c, 'fldChar') || isW(c, 'instrText') ? 'fieldcode' : 'object'
      out.push({ type: 'wRawInline', attrs: { ref: keep(runWith(r, c)), kind, text: '' } })
    }
  }
}

/** English Metric Units in a CSS pixel (914,400 to the inch). */
export const EMU_PER_PX = 9525

function readDrawing(r: Element, drawing: Element, ctx: ReadCtx): JSONContent {
  const blip = drawing.getElementsByTagNameNS(NS.a, 'blip')[0]
  const embed = blip?.getAttributeNS(NS.r, 'embed') ?? null
  const rel = embed ? ctx.rels.get(embed) : undefined
  const path = rel && !rel.external ? resolveTarget(ctx.pkg.docDir, rel.target) : null
  const extent = drawing.getElementsByTagNameNS(NS.wp, 'extent')[0]
  const cx = Number(extent?.getAttribute('cx') ?? 0)
  const cy = Number(extent?.getAttribute('cy') ?? 0)
  const docPr = drawing.getElementsByTagNameNS(NS.wp, 'docPr')[0]
  const ref = keep(runWith(r, drawing))
  if (!path || !ctx.pkg.files[path]) return { type: 'wRawInline', attrs: { ref, kind: 'drawing', text: '' } }
  return {
    type: 'wImage',
    // cx and cy are the size in the file, exact: a picture whose size didn't change is written back as read.
    attrs: { ref, src: ctx.url(path), width: Math.round(cx / EMU_PER_PX) || null, height: Math.round(cy / EMU_PER_PX) || null, cx: cx || null, cy: cy || null, alt: docPr?.getAttribute('descr') || docPr?.getAttribute('name') || '' }
  }
}

/** A picture's size in EMU: as read while it hasn't changed, else from its width and height in pixels. */
export function pictureEmu(attrs: Record<string, unknown> | undefined): { cx: number; cy: number } {
  const emu = (exact: unknown, px: unknown): number => (Number(exact) > 0 ? Math.round(Number(exact)) : Math.round((Number(px) || 96) * EMU_PER_PX))
  return { cx: emu(attrs?.cx, attrs?.width), cy: emu(attrs?.cy, attrs?.height) }
}

/** Puts a new size into a kept picture's run: its extent (inline or anchored) and the picture's own a:ext, nothing else. */
function resizeDrawing(run: Element, size: { cx: number; cy: number }): void {
  const extent = run.getElementsByTagNameNS(NS.wp, 'extent')[0]
  if (!extent || (Number(extent.getAttribute('cx')) === size.cx && Number(extent.getAttribute('cy')) === size.cy)) return
  extent.setAttribute('cx', String(size.cx))
  extent.setAttribute('cy', String(size.cy))
  // The picture's own a:ext: graphicData > pic:pic > pic:spPr > a:xfrm > a:ext (a picture inside a group is left alone).
  const child = (el: Element | undefined, ns: string, local: string): Element | undefined => (el ? elementsOf(el).find((e) => e.namespaceURI === ns && e.localName === local) : undefined)
  const data = run.getElementsByTagNameNS(NS.a, 'graphicData')[0]
  const ext = child(child(child(child(data, NS.pic, 'pic'), NS.pic, 'spPr'), NS.a, 'xfrm'), NS.a, 'ext')
  if (ext) {
    ext.setAttribute('cx', String(size.cx))
    ext.setAttribute('cy', String(size.cy))
  }
}

function readInline(parent: Element, href: string | null, ctx: ReadCtx, out: JSONContent[]): void {
  for (const c of elementsOf(parent)) {
    if (isW(c, 'pPr')) continue
    if (isW(c, 'r')) readRun(c, href, ctx, out)
    else if (isW(c, 'ins') || isW(c, 'del') || isW(c, 'moveTo') || isW(c, 'moveFrom')) {
      // A tracked change: its runs are read as the document's own text, each carrying the change (a move counts as a
      // deletion where it came from and an insertion where it went). The change's element is kept for writing back.
      const removed = isW(c, 'del') || isW(c, 'moveFrom')
      const change = { type: removed ? 'wDel' : 'wIns', attrs: { ref: keep(c.cloneNode(false) as Element), author: wAttr(c, 'author') ?? '', date: wAttr(c, 'date') ?? '' } }
      const inner: JSONContent[] = []
      readInline(c, href, ctx, inner)
      for (const n of inner) n.marks = [...(n.marks ?? []), change]
      out.push(...inner)
    }
    else if (isW(c, 'hyperlink')) {
      const id = c.getAttributeNS(NS.r, 'id')
      const rel = id ? ctx.rels.get(id) : undefined
      // A link to a web address is edited as one; a link to a place in the document is kept as it is.
      if (rel?.external && /^https?:\/\//i.test(rel.target) && !wAttr(c, 'anchor')) readInline(c, rel.target, ctx, out)
      else out.push(rawInline(c, 'link'))
    } else if (c.namespaceURI === NS.w && HIDDEN_INLINE.has(c.localName)) {
      // A comment's range ends are marked with its id ("s:3", "e:3"), so the editor can show the commented words.
      const range = c.localName === 'commentRangeStart' ? 's' : c.localName === 'commentRangeEnd' ? 'e' : null
      out.push({ type: 'wRawInline', attrs: { ref: keep(c), kind: 'hidden', text: '', ...(range ? { note: `${range}:${wAttr(c, 'id') ?? ''}` } : {}) } })
    }
    else out.push(rawInline(c, INLINE_KIND[c.localName] ?? 'object'))
  }
}

/** Paragraph properties the editor shows and edits. Anything else in a w:pPr rides along unchanged. */
export interface ParaModel {
  style: string | null
  align: string | null
  numId: string | null
  ilvl: number
  indLeft: number | null
  indHanging: number | null
  indFirstLine: number | null
  spacingLine: number | null
  spacingRule: string | null
  /** Space before and after the paragraph (twips). */
  spacingBefore: number | null
  spacingAfter: number | null
}

export function readParaModel(pPr: Element | null): ParaModel {
  const ind = wChild(pPr, 'ind')
  const spacing = wChild(pPr, 'spacing')
  const numPr = wChild(pPr, 'numPr')
  const jc = wVal(wChild(pPr, 'jc'))
  const line = num(wAttr(spacing, 'line'))
  return {
    spacingBefore: num(wAttr(spacing, 'before')),
    spacingAfter: num(wAttr(spacing, 'after')),
    style: wVal(wChild(pPr, 'pStyle')),
    align: jc === 'start' ? 'left' : jc === 'end' ? 'right' : jc,
    numId: wVal(wChild(numPr, 'numId')),
    ilvl: num(wVal(wChild(numPr, 'ilvl'))) ?? 0,
    indLeft: num(wAttr(ind, 'left') ?? wAttr(ind, 'start')),
    indHanging: num(wAttr(ind, 'hanging')),
    indFirstLine: num(wAttr(ind, 'firstLine')),
    spacingLine: line,
    spacingRule: line === null ? null : (wAttr(spacing, 'lineRule') ?? 'auto')
  }
}

function readParagraph(p: Element, ctx: ReadCtx): JSONContent {
  const pPr = wChild(p, 'pPr')
  const content: JSONContent[] = []
  readInline(p, null, ctx, content)
  return { type: 'wParagraph', attrs: { pPr: pPr ? keep(pPr) : null, ...readParaModel(pPr) }, ...(content.length ? { content } : {}) }
}

function tableHasBorders(tbl: Element, ctx: ReadCtx): boolean {
  const lined = (tblPr: Element | null): boolean => {
    const b = wChild(tblPr, 'tblBorders')
    return !!b && elementsOf(b).some((e) => !['none', 'nil'].includes(wVal(e) ?? 'none'))
  }
  const tblPr = wChild(tbl, 'tblPr')
  if (lined(tblPr)) return true
  // Borders set cell by cell (some programs write them so) count too.
  for (const b of Array.from(tbl.getElementsByTagNameNS(NS.w, 'tcBorders'))) {
    if (elementsOf(b).some((e) => !['none', 'nil'].includes(wVal(e) ?? 'none'))) return true
  }
  for (let id = wVal(wChild(tblPr, 'tblStyle')), n = 0; id && n < 10; n++) {
    const s = ctx.styles.byId.get(id)
    if (!s) break
    if (lined(s.tblPr)) return true
    id = s.basedOn
  }
  return false
}

/**
 * A table: its rows and cells, and everything else kept where it was. What comes before the first row (w:tblPr,
 * w:tblGrid) is the table's `lead` and what comes after the last its `trail`; what sits between two rows (a content
 * control of rows, a bookmark) goes with the row after it (`before`). Inside a row the same: before its first cell
 * (w:trPr) the row's `lead`, between cells the next cell's `before`, after the last the row's `trail`.
 */
function readTable(tbl: Element, ctx: ReadCtx): JSONContent {
  const lead: string[] = []
  const rows: JSONContent[] = []
  let between: string[] = []
  for (const c of elementsOf(tbl)) {
    if (isW(c, 'tr')) {
      const rowLead: string[] = []
      const cells: JSONContent[] = []
      let inRow: string[] = []
      for (const k of elementsOf(c)) {
        if (isW(k, 'tc')) {
          const tcPr = wChild(k, 'tcPr')
          const blocks = readBlocks(k, ctx)
          cells.push({
            type: 'wCell',
            attrs: { tcPr: tcPr ? keep(tcPr) : null, span: num(wVal(wChild(tcPr, 'gridSpan'))) ?? 1, merge: wChild(tcPr, 'vMerge') ? (wVal(wChild(tcPr, 'vMerge')) ?? 'continue') : null, before: inRow },
            content: blocks.length ? blocks : [emptyParagraph()]
          })
          inRow = []
        } else if (cells.length) inRow.push(keep(k))
        else rowLead.push(keep(k))
      }
      if (!cells.length) cells.push({ type: 'wCell', attrs: { tcPr: null, span: 1, merge: null, before: [] }, content: [emptyParagraph()] })
      rows.push({ type: 'wRow', attrs: { lead: rowLead, before: between, trail: inRow }, content: cells })
      between = []
    } else if (rows.length) between.push(keep(c))
    else lead.push(keep(c))
  }
  if (!rows.length) return { type: 'wRawBlock', attrs: { ref: keep(tbl), kind: 'table', text: tbl.textContent ?? '' } }
  return { type: 'wTable', attrs: { lead, trail: between, borders: tableHasBorders(tbl, ctx) }, content: rows }
}

export const emptyParagraph = (): JSONContent => ({ type: 'wParagraph', attrs: { pPr: null, style: null, align: null, numId: null, ilvl: 0, indLeft: null, indHanging: null, indFirstLine: null, spacingLine: null, spacingRule: null, spacingBefore: null, spacingAfter: null } })

function readBlocks(parent: Element, ctx: ReadCtx): JSONContent[] {
  const out: JSONContent[] = []
  for (const c of elementsOf(parent)) {
    if (isW(c, 'p')) out.push(readParagraph(c, ctx))
    else if (isW(c, 'tbl')) out.push(readTable(c, ctx))
    else if (isW(c, 'sectPr') || isW(c, 'tcPr')) continue
    else if (isW(c, 'sdt') && wChild(c, 'sdtContent')) {
      // A block content control: its blocks are the document's own; the control itself is kept around them.
      const inner = readBlocks(wChild(c, 'sdtContent')!, ctx)
      out.push({ type: 'wControl', attrs: { ref: keep(c) }, content: inner.length ? inner : [emptyParagraph()] })
    }
    else {
      const hidden = c.namespaceURI === NS.w && HIDDEN_INLINE.has(c.localName)
      out.push({ type: 'wRawBlock', attrs: { ref: keep(c), kind: hidden ? 'hidden' : isW(c, 'sdt') ? 'control' : 'object', text: hidden ? '' : (c.textContent ?? '').trim() } })
    }
  }
  return out
}

/** The page: size and margins in twips (1/20 pt), from the last section. */
export interface PageSetup {
  width: number
  height: number
  top: number
  bottom: number
  left: number
  right: number
}

export interface ReadResult {
  json: JSONContent
  /** The body's last w:sectPr, kept and written back as it was. */
  sectPr: string | null
  page: PageSetup
  /** The headers and footers the last section uses, for laying out pages. Shown, not edited. */
  stories: WordStories
  /** Footnotes and endnotes: shown on the page and in the PDF, kept in the file as they are. */
  notes: WordNotes
  /** Comments with their threads and Resolved state, in the order the file lists them. */
  comments: WordComment[]
}

/** One header or footer: its blocks, with page-number fields marked (FIELD_MARK). */
export type StoryKind = 'default' | 'first' | 'even'

export interface WordStories {
  headers: Partial<Record<StoryKind, JSONContent>>
  footers: Partial<Record<StoryKind, JSONContent>>
  /** A different first page (w:titlePg). */
  titlePg: boolean
  /** Different even and odd pages (w:evenAndOddHeaders in settings.xml). */
  evenOdd: boolean
  /** Distance from the top edge to the header and from the bottom edge to the footer, in twips. */
  headerDist: number
  footerDist: number
  /** Page numbering of the section: the first number and its format (decimal, lowerRoman, upperRoman, ...). */
  pageStart: number | null
  pageFmt: string
}

/**
 * Page-number fields in headers and footers are marked in their text as `NAME`, so whatever draws the page
 * can put the real number there. Word saves the numbers it last showed, which are often wrong (a footer on page 2
 * saved as "Page 1 of 1"), so they are always worked out again.
 */
export const FIELD_MARK = /(PAGE|NUMPAGES|SECTIONPAGES)/g
const PAGE_FIELD = /^\s*(PAGE|NUMPAGES|SECTIONPAGES)\b/i

/** Replaces the saved result of each page-number field in a header or footer with its mark. */
function markPageFields(root: Element): void {
  const w = root.namespaceURI ?? NS.w
  const doc = root.ownerDocument
  const markRun = (before: Node | null, parent: Node, name: string): void => {
    const r = doc.createElementNS(w, 'w:r')
    const t = doc.createElementNS(w, 'w:t')
    t.textContent = `${name}`
    r.appendChild(t)
    parent.insertBefore(r, before)
  }
  // Simple fields: <w:fldSimple w:instr="PAGE">
  for (const f of Array.from(root.getElementsByTagNameNS(NS.w, 'fldSimple'))) {
    const m = PAGE_FIELD.exec(wAttr(f, 'instr') ?? '')
    if (!m) continue
    const ts = Array.from(f.getElementsByTagNameNS(NS.w, 't'))
    ts.forEach((t, i) => (t.textContent = i === 0 ? `${m[1].toUpperCase()}` : ''))
    if (!ts.length) markRun(null, f, m[1].toUpperCase())
  }
  // Complex fields: begin, instrText, separate, the result runs, end.
  const stack: { instr: string; result: boolean; marked: boolean }[] = []
  for (const r of Array.from(root.getElementsByTagNameNS(NS.w, 'r'))) {
    for (const c of elementsOf(r)) {
      const top = stack[stack.length - 1]
      if (isW(c, 'fldChar')) {
        const type = wAttr(c, 'fldCharType')
        if (type === 'begin') stack.push({ instr: '', result: false, marked: false })
        else if (type === 'separate' && top) top.result = true
        else if (type === 'end' && top) {
          const m = PAGE_FIELD.exec(top.instr)
          if (m && !top.marked && stack.length === 1) markRun(r, r.parentNode!, m[1].toUpperCase())
          stack.pop()
        }
      } else if (isW(c, 'instrText') && top && !top.result) top.instr += c.textContent ?? ''
      else if (isW(c, 't') && top?.result && stack.length === 1) {
        const m = PAGE_FIELD.exec(top.instr)
        if (!m) continue
        c.textContent = top.marked ? '' : `${m[1].toUpperCase()}`
        top.marked = true
      }
    }
  }
}

/** The headers and footers a section points to, read like the body (with their own relationships). */
function readStories(pkg: WordPackage, styles: WordStyles, url: (path: string) => string, sectPr: Element | null): WordStories {
  const pgMar = wChild(sectPr, 'pgMar')
  const pgNum = wChild(sectPr, 'pgNumType')
  const settings = partText(pkg, relPart(pkg, 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings'))
  let evenOdd = false
  if (settings) {
    try {
      const s = parseXml(settings, 'The settings part')
      evenOdd = onOff(s.getElementsByTagNameNS(NS.w, 'evenAndOddHeaders')[0] ?? null)
    } catch {
      evenOdd = false
    }
  }
  const out: WordStories = {
    headers: {},
    footers: {},
    titlePg: onOff(wChild(sectPr, 'titlePg')),
    evenOdd,
    headerDist: num(wAttr(pgMar, 'header')) ?? 720,
    footerDist: num(wAttr(pgMar, 'footer')) ?? 720,
    pageStart: num(wAttr(pgNum, 'start')),
    pageFmt: wAttr(pgNum, 'fmt') ?? 'decimal'
  }
  if (!sectPr) return out
  const docRels = new Map(readRels(pkg).map((r) => [r.id, r]))
  for (const ref of elementsOf(sectPr)) {
    const header = isW(ref, 'headerReference')
    if (!header && !isW(ref, 'footerReference')) continue
    const kind = (wAttr(ref, 'type') ?? 'default') as StoryKind
    const rel = docRels.get(ref.getAttributeNS(NS.r, 'id') ?? '')
    if (!rel || rel.external || !['default', 'first', 'even'].includes(kind)) continue
    const part = resolveTarget(pkg.docDir, rel.target)
    const text = partText(pkg, part)
    if (!text) continue
    try {
      const root = parseXml(text, header ? 'A header' : 'A footer').documentElement
      markPageFields(root)
      const rels = new Map(readRels(pkg, relsPathOf(part)).map((r) => [r.id, r]))
      const blocks = readBlocks(root, { pkg, rels, styles, url })
      ;(header ? out.headers : out.footers)[kind] = { type: 'doc', content: blocks.length ? blocks : [emptyParagraph()] }
    } catch {
      // A damaged header or footer is left out of the pages; the part itself is still written back as it was.
    }
  }
  return out
}

/** A page number in a section's number format (w:pgNumType fmt). */
export function pageNumberText(n: number, fmt: string): string {
  const roman = (v: number): string => {
    if (v <= 0 || v >= 4000) return String(v)
    const table: [number, string][] = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]
    let s = ''
    for (const [k, r] of table) while (v >= k) (s += r), (v -= k)
    return s
  }
  const letter = (v: number): string => (v <= 0 ? String(v) : String.fromCharCode(97 + ((v - 1) % 26)).repeat(Math.floor((v - 1) / 26) + 1))
  switch (fmt) {
    case 'lowerRoman':
      return roman(n)
    case 'upperRoman':
      return roman(n).toUpperCase()
    case 'lowerLetter':
      return letter(n)
    case 'upperLetter':
      return letter(n).toUpperCase()
    default:
      return String(n)
  }
}

export function readPage(sectPr: Element | null): PageSetup {
  const pgSz = wChild(sectPr, 'pgSz')
  const pgMar = wChild(sectPr, 'pgMar')
  return {
    width: num(wAttr(pgSz, 'w')) ?? 12240,
    height: num(wAttr(pgSz, 'h')) ?? 15840,
    top: num(wAttr(pgMar, 'top')) ?? 1440,
    bottom: num(wAttr(pgMar, 'bottom')) ?? 1440,
    left: num(wAttr(pgMar, 'left')) ?? 1440,
    right: num(wAttr(pgMar, 'right')) ?? 1440
  }
}

/** The footnotes or endnotes part: each real note (not the separators) by its id. A damaged part gives none. */
function readNotes(pkg: WordPackage, styles: WordStyles, url: (path: string) => string, kind: 'footnote' | 'endnote'): Map<string, WordNote> {
  const out = new Map<string, WordNote>()
  const part = relPart(pkg, `http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s`)
  const text = partText(pkg, part)
  if (!part || !text) return out
  try {
    const root = parseXml(text, kind === 'footnote' ? 'The footnotes' : 'The endnotes').documentElement
    const rels = new Map(readRels(pkg, relsPathOf(part)).map((r) => [r.id, r]))
    for (const n of elementsOf(root)) {
      const id = wAttr(n, 'id')
      if (!isW(n, kind) || id === null || ['separator', 'continuationSeparator', 'continuationNotice'].includes(wAttr(n, 'type') ?? '')) continue
      const blocks = readBlocks(n, { pkg, rels, styles, url })
      const plain = Array.from(n.getElementsByTagNameNS(NS.w, 'p'), (p) => Array.from(p.getElementsByTagNameNS(NS.w, 't'), (t) => t.textContent ?? '').join(''))
      out.set(id, { json: { type: 'doc', content: blocks.length ? blocks : [emptyParagraph()] }, text: plain.join('\n').trim() })
    }
  } catch {
    // Notes that can't be read show as numbered references only; the part is written back as it was.
  }
  return out
}

// ---------------------------------------------------------------- writing comments

/**
 * A change to the comments made in LeafWorks, kept until the file is written: a new comment (or a reply, with the
 * parent's paragraph id), or a comment marked resolved or open again. Everything a part needs is fixed when the change
 * is made (ids, dates), so writing it twice gives the same file.
 */
export type CommentOp =
  | { kind: 'add'; comment: WordComment; paraId: string; parentParaId: string | null; durableId: string; utc: string }
  | { kind: 'done'; id: string; done: boolean }

const COMMENT_PARTS = {
  comments: { rel: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments', name: 'comments.xml', ct: 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml', root: `<w:comments xmlns:w="${NS.w}" xmlns:w14="${W14}"/>` },
  extended: { rel: 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended', name: 'commentsExtended.xml', ct: 'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml', root: `<w15:commentsEx xmlns:w15="${W15}"/>` },
  ids: { rel: 'http://schemas.microsoft.com/office/2016/09/relationships/commentsIds', ct: '' },
  extensible: { rel: 'http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible', ct: '' }
}
const W16CID = 'http://schemas.microsoft.com/office/word/2016/wordml/cid'
const W16CEX = 'http://schemas.microsoft.com/office/word/2018/wordml/cex'

/** A part the main document points to, made (with its relationship and content type) when there is none. */
function ensurePart(pkg: WordPackage, p: { rel: string; name: string; ct: string; root: string }): string {
  const have = relPart(pkg, p.rel)
  if (have && pkg.files[have]) return have
  const path = `${pkg.docDir}${p.name}`
  pkg.files[path] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n${p.root}`)
  addRel(pkg, p.rel, p.name)
  addContentType(pkg, 'Override', `/${path}`, p.ct)
  return path
}

/** A number for a new comment: above every id in the body and the comments, so it can't meet another annotation. */
export function nextCommentId(pkg: WordPackage, taken: Iterable<string> = []): string {
  let max = -1
  for (const part of [pkg.docPath, relPart(pkg, COMMENT_PARTS.comments.rel)]) {
    const text = partText(pkg, part)
    if (!text) continue
    for (const m of text.matchAll(/\bw:id="(-?\d+)"/g)) max = Math.max(max, Number(m[1]))
  }
  for (const t of taken) max = Math.max(max, Number(t) || 0)
  return String(max + 1)
}

/** An 8-digit hex id below 0x80000000, as Word requires of a paragraph id (MS-DOCX w14:paraId). */
export function newParaId(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] & 0x7ffffffe
  return (n || 1).toString(16).toUpperCase().padStart(8, '0')
}

/** Local wall-clock time with a "Z" on the end, as Word writes a comment's date. */
export function wordDate(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00Z`
}

const xmlText = (s: string): string => xmlSafe(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string)

/**
 * Applies comment changes to the package's comment parts (made when missing). An added comment whose id is not in
 * `present` (its marks were deleted or undone in the text) is left out.
 */
export function applyCommentOps(pkg: WordPackage, ops: CommentOp[], present: Set<string>): void {
  const adds = ops.filter((o): o is Extract<CommentOp, { kind: 'add' }> => o.kind === 'add' && present.has(o.comment.id))
  const dones = ops.filter((o): o is Extract<CommentOp, { kind: 'done' }> => o.kind === 'done')
  if (!adds.length && !dones.length) return
  const cPath = ensurePart(pkg, COMMENT_PARTS.comments)
  const cDoc = parseXml(strFromU8(pkg.files[cPath]), 'The comments')
  const croot = cDoc.documentElement
  if (!croot.lookupNamespaceURI('w14')) croot.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns:w14', W14)
  for (const a of adds) {
    const c = a.comment
    const lines = c.text.split(/\r?\n/)
    const paras = lines
      .map((line, i) => {
        const last = i === lines.length - 1
        const mark = i === 0 ? '<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:annotationRef/></w:r>' : ''
        return `<w:p${last ? ` w14:paraId="${a.paraId}" w14:textId="77777777"` : ''}><w:pPr><w:pStyle w:val="CommentText"/></w:pPr>${mark}<w:r><w:t xml:space="preserve">${xmlText(line)}</w:t></w:r></w:p>`
      })
      .join('')
    const frag = parseXml(`<w:comment xmlns:w="${NS.w}" xmlns:w14="${W14}" w:id="${c.id}" w:author="${xmlText(c.author)}" w:date="${c.date}" w:initials="${xmlText(c.initials)}">${paras}</w:comment>`, 'A new comment')
    croot.appendChild(cDoc.importNode(frag.documentElement, true))
  }
  pkg.files[cPath] = strToU8(serializeXml(cDoc))

  // Threads and Resolved: commentsExtended, keyed by each comment's last paragraph id.
  const paraOf = new Map<string, string>()
  for (const c of Array.from(cDoc.getElementsByTagNameNS(NS.w, 'comment'))) {
    const ps = c.getElementsByTagNameNS(NS.w, 'p')
    const last = ps[ps.length - 1]?.getAttributeNS(W14, 'paraId')
    if (last) paraOf.set(wAttr(c, 'id') ?? '', last)
  }
  const xPath = ensurePart(pkg, COMMENT_PARTS.extended)
  const xDoc = parseXml(strFromU8(pkg.files[xPath]), 'The comment threads')
  const entry = (paraId: string): Element => {
    let e = Array.from(xDoc.getElementsByTagNameNS(W15, 'commentEx')).find((x) => x.getAttributeNS(W15, 'paraId') === paraId)
    if (!e) {
      e = xDoc.createElementNS(W15, 'w15:commentEx')
      e.setAttributeNS(W15, 'w15:paraId', paraId)
      e.setAttributeNS(W15, 'w15:done', '0')
      xDoc.documentElement.appendChild(e)
    }
    return e
  }
  for (const a of adds) {
    const e = entry(a.paraId)
    if (a.parentParaId) e.setAttributeNS(W15, 'w15:paraIdParent', a.parentParaId)
    e.setAttributeNS(W15, 'w15:done', a.comment.done ? '1' : '0')
  }
  for (const d of dones) {
    const paraId = paraOf.get(d.id)
    if (paraId) entry(paraId).setAttributeNS(W15, 'w15:done', d.done ? '1' : '0')
  }
  pkg.files[xPath] = strToU8(serializeXml(xDoc))

  // Newer Word keeps two more lists of comments; when the file has them, the new comments join them.
  const idsPath = relPart(pkg, COMMENT_PARTS.ids.rel)
  if (idsPath && pkg.files[idsPath] && adds.length) {
    const d = parseXml(strFromU8(pkg.files[idsPath]), 'The comment ids')
    for (const a of adds) {
      const e = d.createElementNS(W16CID, 'w16cid:commentId')
      e.setAttributeNS(W16CID, 'w16cid:paraId', a.paraId)
      e.setAttributeNS(W16CID, 'w16cid:durableId', a.durableId)
      d.documentElement.appendChild(e)
    }
    pkg.files[idsPath] = strToU8(serializeXml(d))
  }
  const exPath = relPart(pkg, COMMENT_PARTS.extensible.rel)
  if (exPath && pkg.files[exPath] && adds.length) {
    const d = parseXml(strFromU8(pkg.files[exPath]), 'The comment dates')
    for (const a of adds) {
      const e = d.createElementNS(W16CEX, 'w16cex:commentExtensible')
      e.setAttributeNS(W16CEX, 'w16cex:durableId', a.durableId)
      e.setAttributeNS(W16CEX, 'w16cex:dateUtc', a.utc)
      d.documentElement.appendChild(e)
    }
    pkg.files[exPath] = strToU8(serializeXml(d))
  }
}

const isMarkChange = (c: Element): boolean => isW(c, 'ins') || isW(c, 'del') || isW(c, 'moveTo') || isW(c, 'moveFrom')
const isInsLike = (c: Element): boolean => isW(c, 'ins') || isW(c, 'moveTo')
/** A paragraph mark's own tracked changes (w:pPr/w:rPr/w:ins and the rest). */
const markChanges = (p: Element | null): Element[] => {
  const rPr = wChild(p, 'rPr')
  return rPr ? elementsOf(rPr).filter(isMarkChange) : []
}
const newPPr = (): Element => parseXml(`<w:pPr xmlns:w="${NS.w}"/>`, 'A paragraph').documentElement
const keptPPr = (ref: string | null | undefined): Element => (keptElement(ref)?.cloneNode(true) as Element | undefined) ?? newPPr()
const keepPPr = (p: Element): string | null => (elementsOf(p).length || p.attributes.length ? keep(p) : null)

/** Puts `changes` in as the paragraph mark's tracked changes, in CT_ParaRPr's order (first in w:rPr), replacing any. */
function setMarkChanges(p: Element, changes: Element[]): void {
  const doc = p.ownerDocument
  for (const c of markChanges(p)) c.remove()
  let rPr = wChild(p, 'rPr')
  if (changes.length && !rPr) {
    rPr = doc.createElementNS(NS.w, 'w:rPr')
    // w:rPr comes before w:sectPr and w:pPrChange, the last two children a w:pPr can have (CT_PPr).
    p.insertBefore(rPr, elementsOf(p).find((c) => isW(c, 'sectPr') || isW(c, 'pPrChange')) ?? null)
  }
  if (!rPr) return
  const order = ['ins', 'del', 'moveFrom', 'moveTo']
  const first = rPr.firstChild
  for (const c of [...changes].sort((a, b) => order.indexOf(a.localName) - order.indexOf(b.localName))) rPr.insertBefore(doc.importNode(c, true), first)
  if (!elementsOf(rPr).length) rPr.remove()
}

/** Puts a section break in (before w:pPrChange, the only child after it), replacing any. */
function setSection(p: Element, sect: Element | null): void {
  wChild(p, 'sectPr')?.remove()
  if (sect) p.insertBefore(p.ownerDocument.importNode(sect, true), wChild(p, 'pPrChange'))
}

/**
 * A paragraph mark's own tracked change: 'wIns' for inserted or moved here, 'wDel' for deleted or moved away. A mark one
 * author inserted and another deleted counts as deleted.
 */
export function paraMarkChange(pPrRef: string | null | undefined): 'wIns' | 'wDel' | null {
  const all = markChanges(keptElement(pPrRef))
  return all.some((c) => !isInsLike(c)) ? 'wDel' : all.length ? 'wIns' : null
}

/** Which tracked changes a paragraph mark carries: inserted, deleted, or both (deleted out of another's insertion). */
export function paraMarkKinds(pPrRef: string | null | undefined): { ins: boolean; del: boolean } {
  const all = markChanges(keptElement(pPrRef))
  return { ins: all.some(isInsLike), del: all.some((c) => !isInsLike(c)) }
}

/** Who made a paragraph mark's own tracked change (the insertion when it has two), or null when it has none. */
export function paraMarkAuthor(pPrRef: string | null | undefined): string | null {
  const c = markChanges(keptElement(pPrRef))[0]
  return c ? wAttr(c, 'author') : null
}

/** The paragraph's properties without its paragraph mark's tracked change (kept anew), or null when nothing is left. */
export function withoutParaMarkChange(pPrRef: string | null | undefined): string | null {
  const p = keptElement(pPrRef)
  if (!p) return null
  const copy = p.cloneNode(true) as Element
  setMarkChanges(copy, [])
  return keepPPr(copy)
}

/**
 * The paragraph's properties with its paragraph mark tracked as inserted or deleted (`change` is the w:ins or w:del
 * element's XML), kept anew. Accepting or rejecting then removes or keeps the whole paragraph with its words. A deletion
 * keeps an insertion already there (someone else's new paragraph, deleted), as Word does.
 */
export function withParaMarkChange(pPrRef: string | null | undefined, change: string): string {
  const p = keptPPr(pPrRef)
  const el = parseXml(`<x xmlns:w="${NS.w}">${change}</x>`, 'A tracked change').documentElement.firstElementChild!
  setMarkChanges(p, [...(isInsLike(el) ? [] : markChanges(p).filter(isInsLike)), el])
  return keep(p)
}

/**
 * A paragraph split in two (Enter): the paragraph's mark, with its tracked change and the section break it may end,
 * now ends the second paragraph. `first` is the first paragraph's properties without them; `rest` holds only them, for a
 * second paragraph that gets none of the other properties (null when there are none).
 */
export function splitParaProps(pPrRef: string | null | undefined): { first: string | null; rest: string | null } {
  const p = keptElement(pPrRef)
  if (!p) return { first: null, rest: null }
  const first = p.cloneNode(true) as Element
  setMarkChanges(first, [])
  setSection(first, null)
  const rest = newPPr()
  setMarkChanges(rest, markChanges(p))
  setSection(rest, wChild(p, 'sectPr'))
  return { first: keepPPr(first), rest: keepPPr(rest) }
}

/**
 * Two paragraphs joined over the first one's mark: the joined paragraph keeps the first one's properties, but the mark
 * that remains is the second one's, with its tracked change and the section break it may end.
 */
export function joinedParaProps(firstRef: string | null | undefined, secondRef: string | null | undefined): string | null {
  const p = keptPPr(firstRef)
  const second = keptElement(secondRef)
  setMarkChanges(p, markChanges(second))
  setSection(p, wChild(second, 'sectPr'))
  return keepPPr(p)
}

/** The paragraph's properties without the section break they may end (the same id when there is none). */
export function withoutSection(pPrRef: string | null | undefined): string | null {
  const p = keptElement(pPrRef)
  if (!p || !wChild(p, 'sectPr')) return pPrRef ?? null
  const copy = p.cloneNode(true) as Element
  setSection(copy, null)
  return keepPPr(copy)
}

/** Whether a paragraph's properties hold what one paragraph alone may carry: a section break or its mark's change. */
export function hasMarkOrSection(pPrRef: string | null | undefined): boolean {
  const p = keptElement(pPrRef)
  return !!p && (!!wChild(p, 'sectPr') || markChanges(p).length > 0)
}

/** Whether a kept element is a move's range mark (w:moveFromRangeStart and the rest), left over once a move is decided. */
export function isMoveRangeMark(ref: string | null | undefined): boolean {
  const k = keptElement(ref)
  return !!k && k.namespaceURI === NS.w && /^move(From|To)Range(Start|End)$/.test(k.localName)
}

const SETTINGS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings'
/** The w:settings children that come before w:trackRevisions (CT_Settings); Word refuses a file with them out of order. */
const BEFORE_TRACK = new Set(['writeProtection', 'view', 'zoom', 'removePersonalInformation', 'removeDateAndTime', 'doNotDisplayPageBoundaries', 'displayBackgroundShape', 'printPostScriptOverText', 'printFractionalCharacterWidth', 'printFormsData', 'embedTrueTypeFonts', 'embedSystemFonts', 'saveSubsetFonts', 'saveFormsData', 'mirrorMargins', 'alignBordersAndEdges', 'bordersDoNotSurroundHeader', 'bordersDoNotSurroundFooter', 'gutterAtTop', 'hideSpellingErrors', 'hideGrammaticalErrors', 'activeWritingStyle', 'proofState', 'formsDesign', 'attachedTemplate', 'linkStyles', 'stylePaneFormatFilter', 'stylePaneSortMethod', 'documentType', 'mailMerge', 'revisionView'])

/** Whether the file says to track changes (w:trackRevisions in settings.xml). */
export function tracksRevisions(pkg: WordPackage): boolean {
  const text = partText(pkg, relPart(pkg, SETTINGS_REL))
  if (!text) return false
  try {
    return onOff(parseXml(text, 'The settings part').getElementsByTagNameNS(NS.w, 'trackRevisions')[0] ?? null)
  } catch {
    return false
  }
}

/** Sets or clears w:trackRevisions in settings.xml, in its place. False when the file has no settings part. */
export function setTracksRevisions(pkg: WordPackage, on: boolean): boolean {
  const path = relPart(pkg, SETTINGS_REL)
  const text = partText(pkg, path)
  if (!path || !text) return false
  const doc = parseXml(text, 'The settings part')
  const root = doc.documentElement
  for (const e of Array.from(doc.getElementsByTagNameNS(NS.w, 'trackRevisions'))) e.remove()
  if (on) {
    const el = doc.createElementNS(NS.w, `${root.prefix ?? 'w'}:trackRevisions`)
    const kids = elementsOf(root)
    const after = [...kids].reverse().find((k) => k.namespaceURI === NS.w && BEFORE_TRACK.has(k.localName))
    root.insertBefore(el, after ? after.nextSibling : kids[0] ?? null)
  }
  pkg.files[path] = strToU8(serializeXml(doc))
  return true
}

/** Keeps a w: element written as XML (a comment's range mark or reference run), for a node that writes it as it is. */
export function keepXml(xml: string): string {
  const doc = parseXml(`<x xmlns:w="${NS.w}">${xml}</x>`, 'A kept element')
  return keep(doc.documentElement.firstElementChild!)
}

/** The editor's document for the package's body. `url` makes an object URL for a picture part. */
export function readBody(pkg: WordPackage, styles: WordStyles, url: (path: string) => string): ReadResult {
  // What is kept while reading is marked as this package's.
  reading = pkg
  try {
    return readBodyOf(pkg, styles, url)
  } finally {
    reading = null
  }
}

function readBodyOf(pkg: WordPackage, styles: WordStyles, url: (path: string) => string): ReadResult {
  const doc = parseXml(strFromU8(pkg.files[pkg.docPath]), 'The main document part')
  const body = doc.getElementsByTagNameNS(NS.w, 'body')[0]
  if (!body) throw new DocxError('The document has no body.')
  const rels = new Map(readRels(pkg).map((r) => [r.id, r]))
  const notes: WordNotes = { footnote: readNotes(pkg, styles, url, 'footnote'), endnote: readNotes(pkg, styles, url, 'endnote') }
  const comments = readComments(pkg)
  const ctx: ReadCtx = { pkg, rels, styles, url, notes, comments: new Map(comments.map((c) => [c.id, c])) }
  const blocks = readBlocks(body, ctx)
  const sectPr = elementsOf(body).filter((e) => isW(e, 'sectPr')).pop() ?? null
  return {
    json: { type: 'doc', content: blocks.length ? blocks : [emptyParagraph()] },
    sectPr: sectPr ? keep(sectPr) : null,
    page: readPage(sectPr),
    stories: readStories(pkg, styles, url, sectPr),
    notes,
    comments
  }
}

// ---------------------------------------------------------------- writing the body

/** Child order inside w:pPr and w:rPr (CT_PPr, CT_RPr): Word refuses a file whose children are out of order. */
const PPR_ORDER = ['pStyle', 'keepNext', 'keepLines', 'pageBreakBefore', 'framePr', 'widowControl', 'numPr', 'suppressLineNumbers', 'pBdr', 'shd', 'tabs', 'suppressAutoHyphens', 'kinsoku', 'wordWrap', 'overflowPunct', 'topLinePunct', 'autoSpaceDE', 'autoSpaceDN', 'bidi', 'adjustRightInd', 'snapToGrid', 'spacing', 'ind', 'contextualSpacing', 'mirrorIndents', 'suppressOverlap', 'jc', 'textDirection', 'textAlignment', 'textboxTightWrap', 'outlineLvl', 'divId', 'cnfStyle', 'rPr', 'sectPr', 'pPrChange']
const RPR_ORDER = ['rStyle', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike', 'outline', 'shadow', 'emboss', 'imprint', 'noProof', 'snapToGrid', 'vanish', 'webHidden', 'color', 'spacing', 'w', 'kern', 'position', 'sz', 'szCs', 'highlight', 'u', 'effect', 'bdr', 'shd', 'fitText', 'vertAlign', 'rtl', 'cs', 'em', 'lang', 'eastAsianLayout', 'specVanish', 'oMath', 'rPrChange']

interface WriteCtx {
  doc: Document
  w: string
  pkg: WordPackage
  /** Link addresses to relationship ids, for reusing one per address. */
  links: Map<string, string>
  newMedia: Map<string, { bytes: Uint8Array; ext: string }>
  mediaRels: Map<string, string>
  drawingId: number
  /** The Hyperlink character style's id, once a link needed it. */
  hyperlinkStyle?: string
}

function make(ctx: WriteCtx, local: string, attrs: Record<string, string> = {}): Element {
  const e = ctx.doc.createElementNS(NS.w, `${ctx.w}:${local}`)
  for (const [k, v] of Object.entries(attrs)) e.setAttributeNS(NS.w, `${ctx.w}:${k}`, v)
  return e
}
const setW = (ctx: WriteCtx, el: Element, name: string, value: string): void => el.setAttributeNS(NS.w, `${ctx.w}:${name}`, value)
const removeW = (el: Element, name: string): void => {
  el.removeAttributeNS(NS.w, name)
  el.removeAttribute(`w:${name}`)
}

/** Puts `child` (or a new element) into `parent` at its place in `order`, replacing one of the same name. */
function placeChild(ctx: WriteCtx, parent: Element, local: string, order: string[]): Element {
  const existing = wChild(parent, local)
  if (existing) return existing
  const e = make(ctx, local)
  const rank = order.indexOf(local)
  const before = elementsOf(parent).find((c) => c.namespaceURI === NS.w && order.indexOf(c.localName) > rank)
  parent.insertBefore(e, before ?? null)
  return e
}
const dropChild = (parent: Element, local: string): void => {
  const e = wChild(parent, local)
  if (e) parent.removeChild(e)
}
const imported = (ctx: WriteCtx, ref: string | null | undefined): Element | null => {
  const k = keptElement(ref)
  return k ? (ctx.doc.importNode(k, true) as Element) : null
}

function applyRun(ctx: WriteCtx, rPr: Element, want: RunModel, had: RunModel): void {
  const flag = (key: 'bold' | 'italic' | 'strike', local: string): void => {
    if (want[key] === had[key]) return
    if (want[key]) {
      const e = placeChild(ctx, rPr, local, RPR_ORDER)
      removeW(e, 'val')
    } else dropChild(rPr, local)
  }
  flag('bold', 'b')
  flag('italic', 'i')
  flag('strike', 'strike')
  if (want.underline !== had.underline) {
    if (want.underline) setW(ctx, placeChild(ctx, rPr, 'u', RPR_ORDER), 'val', 'single')
    else dropChild(rPr, 'u')
  }
  if (want.vert !== had.vert) {
    if (want.vert) setW(ctx, placeChild(ctx, rPr, 'vertAlign', RPR_ORDER), 'val', want.vert)
    else dropChild(rPr, 'vertAlign')
  }
  if (want.color !== had.color) {
    if (want.color) {
      const e = placeChild(ctx, rPr, 'color', RPR_ORDER)
      for (const a of ['themeColor', 'themeTint', 'themeShade']) removeW(e, a)
      setW(ctx, e, 'val', want.color)
    } else dropChild(rPr, 'color')
  }
  if (want.highlight !== had.highlight) {
    if (want.highlight) setW(ctx, placeChild(ctx, rPr, 'highlight', RPR_ORDER), 'val', want.highlight)
    else dropChild(rPr, 'highlight')
  }
  if (want.font !== had.font) {
    if (want.font) {
      const e = placeChild(ctx, rPr, 'rFonts', RPR_ORDER)
      for (const a of ['asciiTheme', 'hAnsiTheme', 'cstheme']) removeW(e, a)
      setW(ctx, e, 'ascii', want.font)
      setW(ctx, e, 'hAnsi', want.font)
      setW(ctx, e, 'cs', want.font)
    } else {
      const e = wChild(rPr, 'rFonts')
      if (e) {
        for (const a of ['ascii', 'hAnsi', 'cs']) removeW(e, a)
        if (!e.attributes.length) rPr.removeChild(e)
      }
    }
  }
  if (want.size !== had.size) {
    if (want.size !== null) {
      const v = String(Math.round(want.size * 2))
      setW(ctx, placeChild(ctx, rPr, 'sz', RPR_ORDER), 'val', v)
      setW(ctx, placeChild(ctx, rPr, 'szCs', RPR_ORDER), 'val', v)
    } else {
      dropChild(rPr, 'sz')
      dropChild(rPr, 'szCs')
    }
  }
}

type Marks = NonNullable<JSONContent['marks']>
const markAttr = (marks: Marks, type: string, attr: string): unknown => marks.find((m) => m.type === type)?.attrs?.[attr]

function wantRun(marks: Marks): RunModel {
  const has = (t: string): boolean => marks.some((m) => m.type === t)
  const size = markAttr(marks, 'fontSize', 'size')
  return {
    bold: has('bold'),
    italic: has('italic'),
    underline: has('underline'),
    strike: has('strike'),
    vert: has('superscript') ? 'superscript' : has('subscript') ? 'subscript' : null,
    color: (markAttr(marks, 'textColor', 'color') as string | undefined) ?? null,
    highlight: (markAttr(marks, 'highlight', 'color') as string | undefined) ?? null,
    font: (markAttr(marks, 'fontFamily', 'font') as string | undefined) ?? null,
    size: typeof size === 'number' ? size : null
  }
}

function runProps(ctx: WriteCtx, marks: Marks): Element | null {
  const ref = markAttr(marks, 'runProps', 'ref') as string | undefined
  const rPr = imported(ctx, ref) ?? make(ctx, 'rPr')
  applyRun(ctx, rPr, wantRun(marks), readRunModel(ref ? keptElement(ref) : null))
  return elementsOf(rPr).length || rPr.attributes.length ? rPr : null
}

function run(ctx: WriteCtx, marks: Marks, content: Element): Element {
  const r = make(ctx, 'r')
  const rPr = runProps(ctx, marks)
  if (rPr) r.appendChild(rPr)
  r.appendChild(content)
  return r
}

function textRun(ctx: WriteCtx, raw: string, marks: Marks): Element {
  const t = make(ctx, 't')
  const text = xmlSafe(raw)
  if (/^\s|\s$|\s\s/.test(text)) t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
  t.textContent = text
  return run(ctx, marks, t)
}

function linkRel(ctx: WriteCtx, href: string): string {
  let id = ctx.links.get(href)
  if (!id) {
    id = addRel(ctx.pkg, REL_TYPE.hyperlink, href, true)
    ctx.links.set(href, id)
  }
  return id
}

function newDrawing(ctx: WriteCtx, token: string, { cx, cy }: { cx: number; cy: number }, alt: string): Element | null {
  const media = ctx.newMedia.get(token)
  if (!media) return null
  let rid = ctx.mediaRels.get(token)
  if (!rid) {
    let n = 1
    while (ctx.pkg.files[`${ctx.pkg.docDir}media/image${n}.${media.ext}`]) n++
    const name = `media/image${n}.${media.ext}`
    ctx.pkg.files[`${ctx.pkg.docDir}${name}`] = media.bytes
    addContentType(ctx.pkg, 'Default', media.ext, IMAGE_CT[media.ext] ?? 'application/octet-stream')
    rid = addRel(ctx.pkg, REL_TYPE.image, name)
    ctx.mediaRels.set(token, rid)
  }
  const id = ++ctx.drawingId
  const xml =
    `<w:drawing xmlns:w="${NS.w}" xmlns:wp="${NS.wp}" xmlns:a="${NS.a}" xmlns:pic="${NS.pic}" xmlns:r="${NS.r}">` +
    `<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `<wp:docPr id="${id}" name="Picture ${id}" descr="${xmlSafe(alt).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic><a:graphicData uri="${NS.pic}"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="Picture ${id}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`
  return ctx.doc.importNode(parseXml(xml, 'A new picture').documentElement, true) as Element
}

function inlineElements(ctx: WriteCtx, nodes: JSONContent[]): Element[] {
  const out: Element[] = []
  for (const n of nodes) {
    const marks = (n.marks ?? []) as Marks
    if (n.type === 'text') out.push(textRun(ctx, n.text ?? '', marks))
    else if (n.type === 'hardBreak') out.push(run(ctx, marks, make(ctx, 'br')))
    else if (n.type === 'wTab') out.push(run(ctx, marks, make(ctx, 'tab')))
    else if (n.type === 'wPageBreak') out.push(run(ctx, [], make(ctx, 'br', { type: 'page' })))
    else if (n.type === 'wImage') {
      const kept = imported(ctx, n.attrs?.ref as string | null)
      if (kept) {
        resizeDrawing(kept, pictureEmu(n.attrs))
        out.push(kept)
      } else {
        const d = newDrawing(ctx, String(n.attrs?.media ?? ''), pictureEmu(n.attrs), String(n.attrs?.alt ?? ''))
        if (d) out.push(run(ctx, marks.filter((m) => m.type !== 'link'), d))
      }
    } else if (n.type === 'wRawInline') {
      const kept = imported(ctx, n.attrs?.ref as string | null)
      if (kept) out.push(kept)
    }
  }
  return out
}

/**
 * Word draws a link with its Hyperlink character style. A link's runs without a character style get it, and a document
 * that has no such style gets one (blue, underlined), so links look like links in Word too.
 */
function linkStyle(ctx: WriteCtx, r: Element): void {
  if (!isW(r, 'r')) return
  let rPr = wChild(r, 'rPr')
  if (wChild(rPr, 'rStyle')) return
  if (!ctx.hyperlinkStyle) ctx.hyperlinkStyle = ensureHyperlinkStyle(ctx.pkg)
  if (!rPr) rPr = r.insertBefore(make(ctx, 'rPr'), r.firstChild)
  setW(ctx, placeChild(ctx, rPr, 'rStyle', RPR_ORDER), 'val', ctx.hyperlinkStyle)
}

/** The id of the document's Hyperlink character style, added to its styles part when it has none. */
function ensureHyperlinkStyle(pkg: WordPackage): string {
  const path = relPart(pkg, REL_TYPE.styles)
  if (!path) return 'Hyperlink'
  const doc = parseXml(strFromU8(pkg.files[path]), 'The styles part')
  for (const s of Array.from(doc.getElementsByTagNameNS(NS.w, 'style'))) {
    if (wAttr(s, 'type') === 'character' && (wAttr(s, 'styleId') === 'Hyperlink' || (wVal(wChild(s, 'name')) ?? '').toLowerCase() === 'hyperlink')) return wAttr(s, 'styleId')!
  }
  const xml =
    `<w:style xmlns:w="${NS.w}" w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/>` +
    '<w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>'
  doc.documentElement.appendChild(doc.importNode(parseXml(xml, 'A link style').documentElement, true))
  pkg.files[path] = strToU8(serializeXml(doc))
  return 'Hyperlink'
}

/** Consecutive items with the same key, in order. */
function runsOf<T, K>(items: T[], keyOf: (t: T) => K): [K, T[]][] {
  const out: [K, T[]][] = []
  for (const t of items) {
    const k = keyOf(t)
    const last = out[out.length - 1]
    if (last && last[0] === k) last[1].push(t)
    else out.push([k, [t]])
  }
  return out
}

type ChangeMark = { type: string; attrs?: Record<string, unknown> }
const markOf = (n: JSONContent, type: string): ChangeMark | undefined => ((n.marks ?? []) as Marks).find((m) => m.type === type)
/** Which change a mark is, for grouping runs: its kept element, or who and when for a change that has none. */
const changeKey = (m: ChangeMark | undefined): string | null => (m ? String(m.attrs?.ref ?? `${m.attrs?.author ?? ''}|${m.attrs?.date ?? ''}`) : null)

/**
 * A paragraph's content. Runs that link to the same address go inside one w:hyperlink, and tracked changes inside the
 * link, as Word nests them (a w:ins or w:del may hold runs, not links or fields).
 */
function paragraphContent(ctx: WriteCtx, nodes: JSONContent[]): Element[] {
  const hrefOf = (n: JSONContent): string | undefined => (n.type === 'wRawInline' ? undefined : (markAttr((n.marks ?? []) as Marks, 'link', 'href') as string | undefined))
  const out: Element[] = []
  for (const [href, group] of runsOf(nodes, hrefOf)) {
    const content = changedContent(ctx, group)
    if (!href) {
      out.push(...content)
      continue
    }
    const h = make(ctx, 'hyperlink')
    h.setAttributeNS(NS.r, 'r:id', linkRel(ctx, href))
    for (const e of content) {
      for (const r of isW(e, 'r') ? [e] : Array.from(e.getElementsByTagNameNS(NS.w, 'r'))) linkStyle(ctx, r)
      h.appendChild(e)
    }
    out.push(h)
  }
  return out
}

/**
 * Inline content with its tracked changes: runs carrying a change go back inside its kept w:ins, w:del, w:moveTo or
 * w:moveFrom. Words one author deleted out of another's insertion carry both, the w:del inside the w:ins.
 */
function changedContent(ctx: WriteCtx, nodes: JSONContent[]): Element[] {
  const out: Element[] = []
  for (const [, insGroup] of runsOf(nodes, (n) => changeKey(markOf(n, 'wIns')))) {
    const ins = markOf(insGroup[0], 'wIns')
    const inner: Element[] = []
    for (const [, delGroup] of runsOf(insGroup, (n) => changeKey(markOf(n, 'wDel')))) {
      const del = markOf(delGroup[0], 'wDel')
      const els = inlineElements(ctx, delGroup.map((n) => ({ ...n, marks: ((n.marks ?? []) as Marks).filter((m) => m.type !== 'wIns' && m.type !== 'wDel') })))
      inner.push(...(del ? wrapChange(ctx, els, del, 'del') : els))
    }
    out.push(...(ins ? wrapChange(ctx, inner, ins, 'ins') : inner))
  }
  return out
}

/**
 * `elements` inside the change's element (its kept one, or a new w:ins or w:del with who and when). A link or field
 * among them stays where it is and holds the change around its own runs instead. Deleted words are w:delText in Word's
 * files (moved-away text keeps w:t). Ids that repeat are made unique once the body is written (uniqueChangeIds).
 */
function wrapChange(ctx: WriteCtx, elements: Element[], m: ChangeMark, kind: 'ins' | 'del'): Element[] {
  const out: Element[] = []
  const made: Element[] = []
  let cur: Element | null = null
  for (const e of elements) {
    if (isW(e, 'hyperlink') || isW(e, 'fldSimple') || isW(e, 'subDoc')) {
      cur = null
      const kids = elementsOf(e)
      for (const k of kids) e.removeChild(k)
      for (const k of wrapChange(ctx, kids, m, kind)) e.appendChild(k)
      out.push(e)
      continue
    }
    if (!cur) {
      const date: Record<string, string> = m.attrs?.date ? { date: String(m.attrs.date) } : {}
      cur = imported(ctx, m.attrs?.ref as string | null) ?? make(ctx, kind, { id: '0', author: String(m.attrs?.author ?? ''), ...date })
      made.push(cur)
      out.push(cur)
    }
    cur.appendChild(e)
  }
  for (const w of made) {
    if (!isW(w, 'del')) continue
    for (const [from, to] of [['t', 'delText'], ['instrText', 'delInstrText']]) {
      for (const t of Array.from(w.getElementsByTagNameNS(NS.w, from))) {
        const d = make(ctx, to)
        for (const a of Array.from(t.attributes)) d.setAttributeNS(a.namespaceURI, a.name, a.value)
        d.textContent = t.textContent
        t.replaceWith(d)
      }
    }
  }
  return out
}

/** Tracked changes' elements, whose w:id must be unique in the document. */
const CHANGE_ELEMENTS = new Set(['ins', 'del', 'moveFrom', 'moveTo', 'cellIns', 'cellDel', 'cellMerge', 'pPrChange', 'rPrChange', 'sectPrChange', 'tblPrChange', 'tblPrExChange', 'tblGridChange', 'trPrChange', 'tcPrChange', 'numberingChange'])

/**
 * Gives every tracked change in the body an id of its own: one change written in pieces (across paragraphs, or around
 * a link), or pasted more than once, keeps its id on the first piece and gets new ids, after the largest, for the rest.
 */
function uniqueChangeIds(body: Element): void {
  const all = Array.from(body.getElementsByTagNameNS(NS.w, '*')).filter((e) => CHANGE_ELEMENTS.has(e.localName) && wAttr(e, 'id') !== null)
  let next = Math.max(0, ...all.map((e) => Number(wAttr(e, 'id')) || 0)) + 1
  const seen = new Set<string>()
  for (const e of all) {
    const id = wAttr(e, 'id')!
    if (!seen.has(id)) seen.add(id)
    else e.setAttributeNS(NS.w, `${e.prefix ?? 'w'}:id`, String(next++))
  }
}

function applyPara(ctx: WriteCtx, pPr: Element, want: ParaModel, had: ParaModel): void {
  if (want.style !== had.style) {
    if (want.style) setW(ctx, placeChild(ctx, pPr, 'pStyle', PPR_ORDER), 'val', want.style)
    else dropChild(pPr, 'pStyle')
  }
  if (want.numId !== had.numId || want.ilvl !== had.ilvl) {
    if (want.numId) {
      const numPr = placeChild(ctx, pPr, 'numPr', PPR_ORDER)
      while (numPr.firstChild) numPr.removeChild(numPr.firstChild)
      numPr.appendChild(make(ctx, 'ilvl', { val: String(want.ilvl) }))
      numPr.appendChild(make(ctx, 'numId', { val: want.numId }))
    } else dropChild(pPr, 'numPr')
  }
  if (want.spacingLine !== had.spacingLine || want.spacingRule !== had.spacingRule || want.spacingBefore !== had.spacingBefore || want.spacingAfter !== had.spacingAfter) {
    const sp = placeChild(ctx, pPr, 'spacing', PPR_ORDER)
    if (want.spacingLine !== had.spacingLine || want.spacingRule !== had.spacingRule) {
      if (want.spacingLine !== null) {
        setW(ctx, sp, 'line', String(want.spacingLine))
        setW(ctx, sp, 'lineRule', want.spacingRule ?? 'auto')
      } else {
        removeW(sp, 'line')
        removeW(sp, 'lineRule')
      }
    }
    // A set space before or after replaces Word's automatic spacing and its spacing in lines, which would win over it.
    for (const [key, attr] of [['spacingBefore', 'before'], ['spacingAfter', 'after']] as const) {
      if (want[key] === had[key]) continue
      for (const a of [`${attr}Autospacing`, `${attr}Lines`]) removeW(sp, a)
      if (want[key] === null) removeW(sp, attr)
      else setW(ctx, sp, attr, String(want[key]))
    }
    if (!sp.attributes.length) pPr.removeChild(sp)
  }
  if (want.indLeft !== had.indLeft || want.indHanging !== had.indHanging || want.indFirstLine !== had.indFirstLine) {
    const ind = placeChild(ctx, pPr, 'ind', PPR_ORDER)
    for (const [key, attr] of [['indLeft', 'left'], ['indHanging', 'hanging'], ['indFirstLine', 'firstLine']] as const) {
      const v = want[key]
      if (attr === 'left') removeW(ind, 'start')
      if (v === null) removeW(ind, attr)
      else setW(ctx, ind, attr, String(v))
    }
    if (!ind.attributes.length) pPr.removeChild(ind)
  }
  if (want.align !== had.align) {
    if (want.align) setW(ctx, placeChild(ctx, pPr, 'jc', PPR_ORDER), 'val', want.align)
    else dropChild(pPr, 'jc')
  }
}

const paraModelOf = (attrs: Record<string, unknown>): ParaModel => ({
  style: (attrs.style as string | null) ?? null,
  align: (attrs.align as string | null) ?? null,
  numId: (attrs.numId as string | null) ?? null,
  ilvl: Number(attrs.ilvl ?? 0),
  indLeft: (attrs.indLeft as number | null) ?? null,
  indHanging: (attrs.indHanging as number | null) ?? null,
  indFirstLine: (attrs.indFirstLine as number | null) ?? null,
  spacingLine: (attrs.spacingLine as number | null) ?? null,
  spacingRule: (attrs.spacingRule as string | null) ?? null,
  spacingBefore: (attrs.spacingBefore as number | null) ?? null,
  spacingAfter: (attrs.spacingAfter as number | null) ?? null
})

function paragraphElement(ctx: WriteCtx, n: JSONContent): Element {
  const attrs = (n.attrs ?? {}) as Record<string, unknown>
  const p = make(ctx, 'p')
  const ref = attrs.pPr as string | null
  const pPr = imported(ctx, ref) ?? make(ctx, 'pPr')
  applyPara(ctx, pPr, paraModelOf(attrs), readParaModel(ref ? keptElement(ref) : null))
  if (elementsOf(pPr).length || pPr.attributes.length) p.appendChild(pPr)
  for (const e of paragraphContent(ctx, n.content ?? [])) p.appendChild(e)
  return p
}

/** Twips of text width a new table spreads over: the page less its margins, set by the caller. */
let tableWidth = 9360

/** CT_TcPr's child order (a cell's width and merges come first). */
const TCPR_ORDER = ['cnfStyle', 'tcW', 'gridSpan', 'hMerge', 'vMerge', 'tcBorders', 'shd', 'noWrap', 'tcMar', 'textDirection', 'tcFitText', 'vAlign', 'hideMark', 'headers', 'cellIns', 'cellDel', 'cellMerge', 'tcPrChange']

/**
 * A cell's w:tcPr. A cell as it was read (the same merge across and down as its kept w:tcPr says, and a width) is
 * written as it was. A new cell, or one whose merges or columns changed in the editor (tableGrid.ts drops its width),
 * gets w:gridSpan and w:vMerge from the editor and the width of the grid columns it covers, in CT order.
 */
function cellProps(ctx: WriteCtx, c: JSONContent, widths: number[], col: number): Element {
  const tcPr = imported(ctx, c.attrs?.tcPr as string | null) ?? make(ctx, 'tcPr')
  const span = Math.max(1, Number(c.attrs?.span) || 1)
  const merge = c.attrs?.merge === 'restart' ? 'restart' : c.attrs?.merge ? 'continue' : null
  const vMerge = wChild(tcPr, 'vMerge')
  const had = { span: num(wVal(wChild(tcPr, 'gridSpan'))) ?? 1, merge: vMerge ? (wVal(vMerge) === 'restart' ? 'restart' : 'continue') : null }
  if (wChild(tcPr, 'tcW') && had.span === span && had.merge === merge) return tcPr
  const tcW = placeChild(ctx, tcPr, 'tcW', TCPR_ORDER)
  setW(ctx, tcW, 'w', String(widths.slice(col, col + span).reduce((s, w) => s + w, 0) || Math.floor(tableWidth / Math.max(1, widths.length))))
  setW(ctx, tcW, 'type', 'dxa')
  if (span > 1) setW(ctx, placeChild(ctx, tcPr, 'gridSpan', TCPR_ORDER), 'val', String(span))
  else dropChild(tcPr, 'gridSpan')
  if (merge === 'restart') setW(ctx, placeChild(ctx, tcPr, 'vMerge', TCPR_ORDER), 'val', 'restart')
  else if (merge === 'continue') removeW(placeChild(ctx, tcPr, 'vMerge', TCPR_ORDER), 'val')
  else dropChild(tcPr, 'vMerge')
  return tcPr
}

function tableElement(ctx: WriteCtx, n: JSONContent): Element {
  const tbl = make(ctx, 'tbl')
  const lead = ((n.attrs?.lead as string[] | undefined) ?? []).map((r) => imported(ctx, r)).filter((e): e is Element => !!e)
  const rows = n.content ?? []
  // The grid columns the widest row covers: the ones it leaves out at its start and end (w:gridBefore, w:gridAfter)
  // and its cells' spans.
  const trPrOf = (r: JSONContent): Element | null => ((r.attrs?.lead as string[] | undefined) ?? []).map((ref) => keptElement(ref)).find((e) => !!e && isW(e, 'trPr')) ?? null
  const skipped = (r: JSONContent, local: string): number => num(wVal(wChild(trPrOf(r), local))) ?? 0
  const cols = Math.max(1, ...rows.map((r) => skipped(r, 'gridBefore') + (r.content ?? []).reduce((s, c) => s + (Number(c.attrs?.span) || 1), 0) + skipped(r, 'gridAfter')))
  if (!lead.some((e) => isW(e, 'tblPr'))) {
    const tblPr = make(ctx, 'tblPr')
    tblPr.appendChild(make(ctx, 'tblW', { w: '0', type: 'auto' }))
    const borders = make(ctx, 'tblBorders')
    for (const side of ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']) borders.appendChild(make(ctx, side, { val: 'single', sz: '4', space: '0', color: 'auto' }))
    tblPr.appendChild(borders)
    tblPr.appendChild(make(ctx, 'tblLook', { val: '04A0', firstRow: '1', lastRow: '0', firstColumn: '1', lastColumn: '0', noHBand: '0', noVBand: '1' }))
    lead.unshift(tblPr)
  }
  if (!lead.some((e) => isW(e, 'tblGrid'))) {
    const grid = make(ctx, 'tblGrid')
    for (let k = 0; k < cols; k++) grid.appendChild(make(ctx, 'gridCol', { w: String(Math.floor(tableWidth / cols)) }))
    const at = lead.findIndex((e) => isW(e, 'tblPr'))
    lead.splice(at + 1, 0, grid)
  } else {
    // Rows or columns added in the editor: the grid gets a column for each one it lacks.
    const grid = lead.find((e) => isW(e, 'tblGrid'))!
    const have = elementsOf(grid).filter((e) => isW(e, 'gridCol'))
    const w = have.length ? wAttr(have[have.length - 1], 'w') ?? '1440' : '1440'
    for (let k = have.length; k < cols; k++) grid.appendChild(make(ctx, 'gridCol', { w }))
    for (let k = have.length - 1; k >= cols && k >= 0; k--) grid.removeChild(have[k])
  }
  for (const e of lead) tbl.appendChild(e)
  const widths = elementsOf(lead.find((e) => isW(e, 'tblGrid'))!).filter((e) => isW(e, 'gridCol')).map((e) => Number(wAttr(e, 'w')) || 0)
  // Kept elements go back where they were read (readTable): between rows, between cells, after the last.
  const putKept = (parent: Element, refs: unknown): void => {
    for (const ref of (refs as string[] | undefined) ?? []) {
      const e = imported(ctx, ref)
      if (e) parent.appendChild(e)
    }
  }
  for (const r of rows) {
    putKept(tbl, r.attrs?.before)
    const tr = make(ctx, 'tr')
    putKept(tr, r.attrs?.lead)
    // The grid column each cell starts at (after the columns the row leaves out), for the width of a sized cell.
    let col = num(wVal(wChild(wChild(tr, 'trPr'), 'gridBefore'))) ?? 0
    for (const c of r.content ?? []) {
      putKept(tr, c.attrs?.before)
      const tc = make(ctx, 'tc')
      tc.appendChild(cellProps(ctx, c, widths, col))
      col += Math.max(1, Number(c.attrs?.span) || 1)
      const blocks = blockElements(ctx, c.content ?? [])
      // A cell must end with a paragraph.
      if (!blocks.length || !isW(blocks[blocks.length - 1], 'p')) blocks.push(make(ctx, 'p'))
      for (const b of blocks) tc.appendChild(b)
      tr.appendChild(tc)
    }
    putKept(tr, r.attrs?.trail)
    tbl.appendChild(tr)
  }
  putKept(tbl, n.attrs?.trail)
  return tbl
}

function blockElements(ctx: WriteCtx, nodes: JSONContent[]): Element[] {
  const out: Element[] = []
  for (const n of nodes) {
    if (n.type === 'wParagraph') out.push(paragraphElement(ctx, n))
    else if (n.type === 'wTable') out.push(tableElement(ctx, n))
    else if (n.type === 'wControl') {
      // The control as it was (its properties, its end properties), with its content written from the editor's blocks.
      const kept = keptElement(n.attrs?.ref as string | null)
      const sdt = kept ? (ctx.doc.importNode(kept, false) as Element) : make(ctx, 'sdt')
      const content = make(ctx, 'sdtContent')
      for (const e of blockElements(ctx, n.content ?? [])) content.appendChild(e)
      let placed = false
      for (const c of kept ? elementsOf(kept) : []) {
        if (isW(c, 'sdtContent')) {
          sdt.appendChild(content)
          placed = true
        } else sdt.appendChild(ctx.doc.importNode(c, true))
      }
      if (!placed) sdt.appendChild(content)
      out.push(sdt)
    } else if (n.type === 'wRawBlock') {
      const kept = imported(ctx, n.attrs?.ref as string | null)
      if (kept) out.push(kept)
    }
  }
  return out
}

export interface WriteInput {
  json: JSONContent
  sectPr: string | null
  /** Pictures added in the editor, by the token their node carries. */
  newMedia: Map<string, { bytes: Uint8Array; ext: string }>
  /** The relationship each added picture got when it was first saved, so a later save doesn't add it again. Updated. */
  mediaRels: Map<string, string>
  /** The page as Page setup left it; written into the last section when it differs from the file's. */
  page?: PageSetup
}

/** Page size, orientation and margins into a section's properties, the rest of it as it was. */
function applyPage(ctx: WriteCtx, sect: Element, page: PageSetup): void {
  const order = ['footnotePr', 'endnotePr', 'type', 'pgSz', 'pgMar', 'paperSrc', 'pgBorders', 'lnNumType', 'pgNumType', 'cols', 'formProt', 'vAlign', 'noEndnote', 'titlePg', 'textDirection', 'bidi', 'rtlGutter', 'docGrid', 'printerSettings', 'sectPrChange']
  const pgSz = placeChild(ctx, sect, 'pgSz', order)
  setW(ctx, pgSz, 'w', String(page.width))
  setW(ctx, pgSz, 'h', String(page.height))
  if (page.width > page.height) setW(ctx, pgSz, 'orient', 'landscape')
  else removeW(pgSz, 'orient')
  const pgMar = placeChild(ctx, sect, 'pgMar', order)
  for (const side of ['top', 'right', 'bottom', 'left'] as const) setW(ctx, pgMar, side, String(page[side]))
  for (const [attr, dflt] of [['header', '720'], ['footer', '720'], ['gutter', '0']]) if (wAttr(pgMar, attr) === null) setW(ctx, pgMar, attr, dflt)
}

/**
 * Writes the editor's document into the package's main part (the rest of the package as it is, plus what the edit
 * needs: link relationships, new pictures) and returns the .docx's bytes. The package is changed in place.
 */
export function writeDocx(pkg: WordPackage, input: WriteInput): Uint8Array {
  const doc = parseXml(strFromU8(pkg.files[pkg.docPath]), 'The main document part')
  const body = doc.getElementsByTagNameNS(NS.w, 'body')[0]
  const prefix = doc.documentElement.lookupPrefix(NS.w) ?? 'w'
  const links = new Map<string, string>()
  for (const r of readRels(pkg)) if (r.external && r.type === REL_TYPE.hyperlink && !links.has(r.target)) links.set(r.target, r.id)
  // Drawing ids must not repeat in a document: new ones start after the largest there is.
  const ids = Array.from(doc.getElementsByTagNameNS(NS.wp, 'docPr')).map((e) => Number(e.getAttribute('id')) || 0)
  const ctx: WriteCtx = { doc, w: prefix, pkg, links, newMedia: input.newMedia, mediaRels: input.mediaRels, drawingId: Math.max(0, ...ids) }
  const page = readPage(keptElement(input.sectPr))
  tableWidth = Math.max(1440, page.width - page.left - page.right)
  while (body.firstChild) body.removeChild(body.firstChild)
  for (const e of blockElements(ctx, input.json.content ?? [])) body.appendChild(e)
  let sect = imported(ctx, input.sectPr)
  if (input.page && JSON.stringify(input.page) !== JSON.stringify(page)) {
    sect ??= make(ctx, 'sectPr')
    applyPage(ctx, sect, input.page)
  }
  if (sect) body.appendChild(sect)
  uniqueChangeIds(body)
  pkg.files[pkg.docPath] = strToU8(serializeXml(doc))
  return writePackage(pkg)
}

// ---------------------------------------------------------------- editing a style

/** A paragraph style's look as the Modify style dialog shows it: through its basedOn chain and the document defaults. */
export interface StyleLook {
  font: string | null
  /** Points. */
  size: number
  bold: boolean
  italic: boolean
  underline: boolean
  /** RRGGBB, or null for automatic. */
  color: string | null
  align: string
  /** Twips, as the file keeps them. */
  spacingBefore: number
  spacingAfter: number
  spacingLine: number | null
  spacingRule: string | null
  indLeft: number
  indHanging: number | null
  indFirstLine: number | null
}

/** What one Modify style changes: only the fields given, each written into the style as an explicit value. */
export type StylePatch = Partial<StyleLook>

/** The styles changed since the file was read, by style id (the editor keeps them as a document attribute). */
export type StyleEdits = Record<string, StylePatch>

/** A style and the ones it is based on, the base first. */
export function styleChain(styles: WordStyles, id: string): StyleDef[] {
  const out: StyleDef[] = []
  const seen = new Set<string>()
  for (let s = styles.byId.get(id); s && !seen.has(s.id); s = s.basedOn ? styles.byId.get(s.basedOn) : undefined) {
    seen.add(s.id)
    out.unshift(s)
  }
  return out
}

/** The look that these layers of properties give, later layers over earlier ones. */
function lookOf(layers: { rPr: Element | null; pPr: Element | null }[], styles: WordStyles): StyleLook {
  const look: StyleLook = { font: null, size: 10, bold: false, italic: false, underline: false, color: null, align: 'left', spacingBefore: 0, spacingAfter: 0, spacingLine: null, spacingRule: null, indLeft: 0, indHanging: null, indFirstLine: null }
  for (const { rPr, pPr } of layers) {
    const fonts = wChild(rPr, 'rFonts')
    if (fonts) {
      const theme = wAttr(fonts, 'asciiTheme')
      const font = theme ? (theme.startsWith('major') ? styles.majorFont : styles.minorFont) : wAttr(fonts, 'ascii')
      if (font) look.font = font
    }
    const sz = num(wVal(wChild(rPr, 'sz')))
    if (sz !== null) look.size = sz / 2
    for (const [key, local] of [['bold', 'b'], ['italic', 'i']] as const) {
      const e = wChild(rPr, local)
      if (e) look[key] = onOff(e)
    }
    const u = wChild(rPr, 'u')
    if (u) look.underline = (wVal(u) ?? 'single') !== 'none'
    const color = wVal(wChild(rPr, 'color'))
    if (color) look.color = /^[0-9a-f]{6}$/i.test(color) ? color.toUpperCase() : null
    const p = readParaModel(pPr)
    if (p.align) look.align = p.align
    if (p.spacingBefore !== null) look.spacingBefore = p.spacingBefore
    if (p.spacingAfter !== null) look.spacingAfter = p.spacingAfter
    if (p.spacingLine !== null) {
      look.spacingLine = p.spacingLine
      look.spacingRule = p.spacingRule
    }
    if (p.indLeft !== null) look.indLeft = p.indLeft
    if (p.indHanging !== null) {
      look.indHanging = p.indHanging
      look.indFirstLine = null
    } else if (p.indFirstLine !== null) {
      look.indFirstLine = p.indFirstLine
      look.indHanging = null
    }
  }
  return look
}

/** A paragraph style's look, through its basedOn chain and the document defaults. */
export const styleLook = (styles: WordStyles, id: string): StyleLook => lookOf([{ rPr: styles.docRPr, pPr: styles.docPPr }, ...styleChain(styles, id)], styles)

/** Child order inside w:style (CT_Style). */
const STYLE_ORDER = ['name', 'aliases', 'basedOn', 'next', 'link', 'autoRedefine', 'hidden', 'uiPriority', 'semiHidden', 'unhideWhenUsed', 'qFormat', 'locked', 'personal', 'personalCompose', 'personalReply', 'rsid', 'pPr', 'rPr', 'tblPr', 'trPr', 'tcPr', 'tblStylePr']

const unescapeXml = (s: string): string => s.replace(/&(amp|quot|apos|lt|gt);/g, (_m, e: string) => ({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' })[e] as string)

/** Where one w:style element sits in the styles part's text (styles don't nest), or null. */
function styleSpan(text: string, prefix: string, id: string): { from: number; to: number } | null {
  const p = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const open = new RegExp(`<${p}:style\\b[^>]*>`, 'g')
  const idAttr = new RegExp(`\\s${p}:styleId\\s*=\\s*(["'])(.*?)\\1`)
  for (let m = open.exec(text); m; m = open.exec(text)) {
    const at = idAttr.exec(m[0])
    if (!at || unescapeXml(at[2]) !== id) continue
    if (m[0].endsWith('/>')) return { from: m.index, to: m.index + m[0].length }
    const close = text.indexOf(`</${prefix}:style>`, open.lastIndex)
    return close < 0 ? null : { from: m.index, to: close + `</${prefix}:style>`.length }
  }
  return null
}

/**
 * Writes a Modify style into the styles part: only that w:style's w:rPr and w:pPr change, their children in the order
 * Word requires, and the rest of the part stays as it was, byte for byte. A picked font is written as explicit
 * w:ascii and w:hAnsi in place of the theme's; an "off" over one the style inherits is written as an explicit off.
 * Returns false when the document has no such style.
 */
export function writeStyle(pkg: WordPackage, id: string, patch: StylePatch): boolean {
  const path = relPart(pkg, REL_TYPE.styles)
  const text = partText(pkg, path)
  if (!path || !text) return false
  const doc = parseXml(text, 'The styles part')
  const el = Array.from(doc.getElementsByTagNameNS(NS.w, 'style')).find((s) => wAttr(s, 'styleId') === id)
  const w = doc.documentElement.lookupPrefix(NS.w) ?? 'w'
  const span = el ? styleSpan(text, w, id) : null
  if (!el || !span) return false
  const styles = readStyles(pkg)
  const based = styles.byId.get(id)?.basedOn
  const inherited = lookOf([{ rPr: styles.docRPr, pPr: styles.docPPr }, ...(based ? styleChain(styles, based) : [])], styles)
  const ctx: WriteCtx = { doc, w, pkg, links: new Map(), newMedia: new Map(), mediaRels: new Map(), drawingId: 0 }

  const rPr = placeChild(ctx, el, 'rPr', STYLE_ORDER)
  const hadRun = readRunModel(rPr)
  const wantRun: RunModel = { ...hadRun }
  for (const k of ['bold', 'italic', 'underline'] as const) if (patch[k] !== undefined) wantRun[k] = patch[k]!
  if (patch.color !== undefined) wantRun.color = patch.color
  if (patch.font !== undefined) wantRun.font = patch.font
  if (patch.size !== undefined) wantRun.size = patch.size
  applyRun(ctx, rPr, wantRun, hadRun)
  for (const [key, local, value] of [['bold', 'b', '0'], ['italic', 'i', '0'], ['underline', 'u', 'none']] as const) {
    if (patch[key] === false && inherited[key]) setW(ctx, placeChild(ctx, rPr, local, RPR_ORDER), 'val', value)
  }
  if (patch.color === null && inherited.color !== null) {
    const c = placeChild(ctx, rPr, 'color', RPR_ORDER)
    for (const a of ['themeColor', 'themeTint', 'themeShade']) removeW(c, a)
    setW(ctx, c, 'val', 'auto')
  }

  const pPr = placeChild(ctx, el, 'pPr', STYLE_ORDER)
  const hadPara = readParaModel(pPr)
  const wantPara: ParaModel = { ...hadPara }
  if (patch.align !== undefined) wantPara.align = patch.align
  if (patch.spacingBefore !== undefined) wantPara.spacingBefore = patch.spacingBefore
  if (patch.spacingAfter !== undefined) wantPara.spacingAfter = patch.spacingAfter
  if (patch.indLeft !== undefined) wantPara.indLeft = patch.indLeft
  if (patch.spacingLine !== undefined) {
    wantPara.spacingLine = patch.spacingLine
    wantPara.spacingRule = patch.spacingLine === null ? null : (patch.spacingRule ?? 'auto')
  }
  if (patch.indHanging !== undefined || patch.indFirstLine !== undefined) {
    // No first-line indent and no hanging one is written as a first line of 0, over whatever the style inherits.
    const hanging = patch.indHanging ?? null
    wantPara.indHanging = hanging
    wantPara.indFirstLine = hanging === null ? (patch.indFirstLine ?? 0) : null
  }
  applyPara(ctx, pPr, wantPara, hadPara)
  for (const e of [pPr, rPr]) if (!e.attributes.length && !elementsOf(e).length) el.removeChild(e)

  // The element alone, without the namespace declarations the serializer repeats from the part's root.
  const root = doc.documentElement
  const xml = new XMLSerializer().serializeToString(el).replace(/^<[^>]*>/, (tag) => tag.replace(/\s+xmlns(?::([\w.-]+))?="([^"]*)"/g, (m, pre: string | undefined, uri: string) => (root.getAttribute(pre ? `xmlns:${pre}` : 'xmlns') === uri ? '' : m)))
  pkg.files[path] = strToU8(text.slice(0, span.from) + xml + text.slice(span.to))
  return true
}

/** The path of the package's styles part, or null when it has none. */
export const stylesPartPath = (pkg: WordPackage): string | null => relPart(pkg, REL_TYPE.styles)

/** Writes every changed style into the package's styles part (writeStyle, one style at a time). */
export function applyStyleEdits(pkg: WordPackage, edits: StyleEdits | null | undefined): void {
  for (const [id, patch] of Object.entries(edits ?? {})) writeStyle(pkg, id, patch)
}
