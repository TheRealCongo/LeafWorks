/**
 * The Word editor's schema: paragraphs (with their style, alignment, indent, line spacing and list), tables, pictures,
 * tabs, line and page breaks, and the marks a run can carry (bold, italic, underline, strikethrough, superscript,
 * subscript, font colour, highlight, font, size, link). It is the Word document's own, apart from TG's
 * (editor/schema.ts), so TG Markdown keeps its three marks.
 *
 * `pPr`, `runProps` and the raw nodes carry the id of an element kept as read (docx.ts, KEPT): what the editor doesn't
 * model goes back into the file unchanged. They are drawn as data attributes, so a copy and paste keeps them too.
 */
import { Extension, Mark, Node, mergeAttributes, type Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Fragment, Slice, type Node as PmNode, type Schema } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import { keptElement, paraMarkChange, readParaModel, withoutSection, xmlSafe, type ParaModel } from './docx'
import { pictureStyle, pictureView } from './pictureSize'
import { WordTableGrid } from './tableGrid'

const hidden = (dflt: unknown = null) => ({ default: dflt, rendered: false })
const num = (v: string | null): number | null => (v && Number(v) > 0 ? Number(v) : null)

/** A paragraph attribute that a paste reads back from the kept w:pPr the copy carried, so it matches the file's. */
const fromPPr = (key: keyof ParaModel, dflt: unknown = null) => ({
  default: dflt,
  rendered: false,
  parseHTML: (el: HTMLElement) => {
    const kept = keptElement(el.getAttribute('data-ppr'))
    return kept ? readParaModel(kept)[key] : dflt
  }
})

/** Word's highlight colours (ST_HighlightColor) and how the page draws them. */
export const HIGHLIGHTS: { id: string; name: string; css: string }[] = [
  { id: 'yellow', name: 'Yellow', css: '#ffff00' },
  { id: 'green', name: 'Bright green', css: '#00ff00' },
  { id: 'cyan', name: 'Turquoise', css: '#00ffff' },
  { id: 'magenta', name: 'Pink', css: '#ff00ff' },
  { id: 'blue', name: 'Blue', css: '#0000ff' },
  { id: 'red', name: 'Red', css: '#ff0000' },
  { id: 'darkBlue', name: 'Dark blue', css: '#000080' },
  { id: 'darkCyan', name: 'Teal', css: '#008080' },
  { id: 'darkGreen', name: 'Green', css: '#008000' },
  { id: 'darkMagenta', name: 'Violet', css: '#800080' },
  { id: 'darkRed', name: 'Dark red', css: '#800000' },
  { id: 'darkYellow', name: 'Dark yellow', css: '#808000' },
  { id: 'darkGray', name: 'Gray 50%', css: '#808080' },
  { id: 'lightGray', name: 'Gray 25%', css: '#c0c0c0' },
  { id: 'black', name: 'Black', css: '#000000' }
]
const highlightCss = (id: string): string => HIGHLIGHTS.find((h) => h.id === id)?.css ?? '#ffff00'

const pt = (twips: number): string => `${twips / 20}pt`

/** The inline style a paragraph's own (direct) formatting gives it. */
function paraStyle(a: Record<string, unknown>): string {
  const css: string[] = []
  if (a.align) css.push(`text-align: ${a.align === 'both' || a.align === 'distribute' ? 'justify' : a.align === 'right' || a.align === 'end' ? 'right' : a.align === 'center' ? 'center' : 'left'}`)
  if (typeof a.indLeft === 'number') css.push(`margin-left: ${pt(a.indLeft)}`)
  if (typeof a.indHanging === 'number') css.push(`text-indent: -${pt(a.indHanging)}`)
  else if (typeof a.indFirstLine === 'number') css.push(`text-indent: ${pt(a.indFirstLine)}`)
  if (typeof a.spacingLine === 'number') css.push(a.spacingRule === 'auto' || !a.spacingRule ? `line-height: ${(a.spacingLine / 240).toFixed(3)}` : `line-height: ${pt(a.spacingLine)}`)
  // The styles draw their space before and after as padding (css.ts); the paragraph's own replaces it.
  if (typeof a.spacingBefore === 'number') css.push(`padding-top: ${pt(a.spacingBefore)}`)
  if (typeof a.spacingAfter === 'number') css.push(`padding-bottom: ${pt(a.spacingAfter)}`)
  return css.join('; ')
}

/**
 * The document. `styleEdits`: the styles changed with Modify style since the file was read (docx.ts StyleEdits), kept
 * here so that Undo and Redo take them back and forth and a changed style counts as a change to the document.
 */
export const WDocument = Node.create({ name: 'doc', topNode: true, content: 'wBlock+', addAttributes: () => ({ styleEdits: hidden() }) })

export const WParagraph = Node.create({
  name: 'wParagraph',
  group: 'wBlock',
  content: 'inline*',
  addAttributes: () => ({
    // A pasted paragraph leaves a section break behind: the section it ended is still where it was.
    pPr: { default: null, parseHTML: (el: HTMLElement) => withoutSection(el.getAttribute('data-ppr')), renderHTML: () => ({}) },
    style: { default: null, parseHTML: (el: HTMLElement) => el.getAttribute('data-style') ?? (/^H([1-3])$/.test(el.tagName) ? `Heading${el.tagName[1]}` : null), renderHTML: () => ({}) },
    align: fromPPr('align'),
    numId: fromPPr('numId'),
    ilvl: fromPPr('ilvl', 0),
    indLeft: fromPPr('indLeft'),
    indHanging: fromPPr('indHanging'),
    indFirstLine: fromPPr('indFirstLine'),
    spacingLine: fromPPr('spacingLine'),
    spacingRule: fromPPr('spacingRule'),
    spacingBefore: fromPPr('spacingBefore'),
    spacingAfter: fromPPr('spacingAfter')
  }),
  parseHTML: () => [{ tag: 'p' }, { tag: 'h1' }, { tag: 'h2' }, { tag: 'h3' }, { tag: 'h4' }, { tag: 'li' }, { tag: 'blockquote' }],
  renderHTML: ({ node }) => {
    const a = node.attrs
    const attrs: Record<string, string> = { class: 'lw-wp' }
    if (a.style) attrs['data-style'] = String(a.style)
    if (a.pPr) attrs['data-ppr'] = String(a.pPr)
    // A tracked paragraph mark shows as a pilcrow at the paragraph's end, coloured as inserted or deleted words are.
    const mark = paraMarkChange(a.pPr as string | null)
    if (mark) attrs['data-mark'] = mark === 'wIns' ? 'ins' : 'del'
    if (a.numId) {
      attrs['data-num'] = String(a.numId)
      attrs['data-ilvl'] = String(a.ilvl ?? 0)
    }
    const style = paraStyle(a)
    if (style) attrs.style = style
    return ['p', attrs, 0]
  }
})

export const WTable = Node.create({
  name: 'wTable',
  group: 'wBlock',
  content: 'wRow+',
  isolating: true,
  // `lead`: kept elements before the first row (w:tblPr, w:tblGrid first); `trail`: those after the last row.
  addAttributes: () => ({ lead: hidden([]), trail: hidden([]), borders: { default: true, rendered: false } }),
  parseHTML: () => [{ tag: 'table' }],
  renderHTML: ({ node }) => ['table', { class: 'lw-wt', ...(node.attrs.borders ? { 'data-borders': '' } : {}) }, ['tbody', 0]]
})

export const WRow = Node.create({
  name: 'wRow',
  content: 'wCell+',
  // `before`: kept elements between the row before and this one (a content control of rows, a bookmark); `lead`:
  // those before its first cell (w:trPr first); `trail`: those after its last cell.
  addAttributes: () => ({ lead: hidden([]), before: hidden([]), trail: hidden([]) }),
  parseHTML: () => [{ tag: 'tr' }],
  renderHTML: () => ['tr', 0]
})

export const WCell = Node.create({
  name: 'wCell',
  content: 'wBlock+',
  isolating: true,
  // `before`: kept elements between the cell before and this one (a cell in a content control).
  addAttributes: () => ({ tcPr: hidden(), span: hidden(1), merge: hidden(), before: hidden([]) }),
  parseHTML: () => [{ tag: 'td' }, { tag: 'th' }],
  renderHTML: ({ node }) => ['td', { ...(Number(node.attrs.span) > 1 ? { colspan: String(node.attrs.span) } : {}), ...(node.attrs.merge === 'continue' ? { 'data-merged': '' } : {}) }, 0]
})

/**
 * A block content control (w:sdt around paragraphs and tables, as Word wraps its table of contents, cover pages and
 * form blocks): its blocks are read, shown and edited like the rest; its properties are kept and written back as
 * they were.
 */
export const WControl = Node.create({
  name: 'wControl',
  group: 'wBlock',
  content: 'wBlock+',
  defining: true,
  addAttributes: () => ({ ref: hidden() }),
  parseHTML: () => [{ tag: 'div[data-wcontrol]' }],
  renderHTML: () => ['div', { class: 'lw-wcontrol', 'data-wcontrol': '' }, 0]
})

const RAW_LABEL: Record<string, string> = {
  footnote: 'Footnote', endnote: 'Endnote', comment: 'Comment', drawing: 'Drawing', object: 'Object', equation: 'Equation', control: '', field: '', break: 'Break', table: 'Table'
}

export const WRawBlock = Node.create({
  name: 'wRawBlock',
  group: 'wBlock',
  atom: true,
  selectable: true,
  addAttributes: () => ({
    ref: { default: null, parseHTML: (el: HTMLElement) => el.getAttribute('data-ref'), renderHTML: () => ({}) },
    kind: hidden('object'),
    text: hidden('')
  }),
  parseHTML: () => [{ tag: 'div[data-wraw]' }],
  renderHTML: ({ node }) => [
    'div',
    { class: 'lw-wraw', 'data-wraw': String(node.attrs.kind), 'data-ref': String(node.attrs.ref ?? ''), contenteditable: 'false', title: 'Kept as it is in the file: LeafWorks shows it but does not edit it' },
    String(node.attrs.text || RAW_LABEL[String(node.attrs.kind)] || '')
  ]
})

export const WRawInline = Node.create({
  name: 'wRawInline',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({
    ref: { default: null, parseHTML: (el: HTMLElement) => el.getAttribute('data-ref'), renderHTML: () => ({}) },
    kind: hidden('object'),
    text: hidden(''),
    /** A footnote or endnote reference: the note's id, and its text for the tooltip. */
    note: hidden(),
    tip: hidden('')
  }),
  parseHTML: () => [{ tag: 'span[data-wrawi]' }],
  renderHTML: ({ node }) => {
    const kind = String(node.attrs.kind)
    // Note references are numbered by the page's counters (word.css), not by a label.
    const quiet = kind === 'hidden' || kind === 'fieldcode' || kind === 'footnote' || kind === 'endnote'
    const text = String(node.attrs.text || (quiet ? '' : RAW_LABEL[kind] ? `[${RAW_LABEL[kind]}]` : ''))
    const titled = kind === 'footnote' || kind === 'endnote' || kind === 'comment'
    const note = node.attrs.note ? { 'data-note': String(node.attrs.note), ...(titled ? { title: String(node.attrs.tip || RAW_LABEL[kind]) } : {}) } : {}
    return ['span', { class: 'lw-wrawi', 'data-wrawi': kind, 'data-ref': String(node.attrs.ref ?? ''), contenteditable: 'false', ...note }, text]
  }
})

export const WTab = Node.create({
  name: 'wTab',
  group: 'inline',
  inline: true,
  atom: true,
  parseHTML: () => [{ tag: 'span.lw-wtab' }],
  renderHTML: () => ['span', { class: 'lw-wtab' }, '\t']
})

export const WPageBreak = Node.create({
  name: 'wPageBreak',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  parseHTML: () => [{ tag: 'span.lw-wbreak' }],
  renderHTML: () => ['span', { class: 'lw-wbreak', contenteditable: 'false', title: 'Page break' }]
})

export const WImage = Node.create({
  name: 'wImage',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes: () => ({
    ref: { default: null, parseHTML: (el: HTMLElement) => el.getAttribute('data-ref'), renderHTML: () => ({}) },
    media: { default: null, parseHTML: (el: HTMLElement) => el.getAttribute('data-media'), renderHTML: () => ({}) },
    src: { default: '' },
    width: { default: null, parseHTML: (el: HTMLElement) => num(el.getAttribute('width')) },
    height: { default: null, parseHTML: (el: HTMLElement) => num(el.getAttribute('height')) },
    // The size in the file, in EMU (pictureSize.ts): drawn as data attributes so a copy and paste keeps it exact.
    cx: { default: null, parseHTML: (el: HTMLElement) => num(el.getAttribute('data-cx')), renderHTML: () => ({}) },
    cy: { default: null, parseHTML: (el: HTMLElement) => num(el.getAttribute('data-cy')), renderHTML: () => ({}) },
    alt: { default: '' }
  }),
  parseHTML: () => [{ tag: 'img[data-wimg]' }],
  renderHTML: ({ node }) => [
    'img',
    mergeAttributes(
      { 'data-wimg': '', class: 'lw-wimg', src: String(node.attrs.src ?? ''), alt: String(node.attrs.alt ?? ''), draggable: 'false' },
      node.attrs.ref ? { 'data-ref': String(node.attrs.ref) } : {},
      node.attrs.media ? { 'data-media': String(node.attrs.media) } : {},
      node.attrs.width ? { width: String(node.attrs.width) } : {},
      node.attrs.height ? { height: String(node.attrs.height) } : {},
      node.attrs.cx ? { 'data-cx': String(node.attrs.cx) } : {},
      node.attrs.cy ? { 'data-cy': String(node.attrs.cy) } : {},
      pictureStyle(node.attrs) ? { style: pictureStyle(node.attrs) } : {}
    )
  ],
  addNodeView: () => (props) => pictureView(props)
})

// ---------------------------------------------------------------- marks

function toggleKeys(name: string, keys: string[]) {
  return function (this: { editor: Editor }) {
    const toggle = (): boolean => this.editor.commands.toggleMark(name)
    return Object.fromEntries(keys.map((k) => [k, toggle]))
  }
}

export const WBold = Mark.create({
  name: 'bold',
  parseHTML: () => [{ tag: 'strong' }, { tag: 'b', getAttrs: (n) => (n as HTMLElement).style.fontWeight !== 'normal' && null }, { style: 'font-weight', getAttrs: (v) => /^(bold(er)?|[6-9]00)$/.test(String(v)) && null }],
  renderHTML: () => ['strong', 0],
  addKeyboardShortcuts: toggleKeys('bold', ['Mod-b', 'Mod-B'])
})
export const WItalic = Mark.create({
  name: 'italic',
  parseHTML: () => [{ tag: 'em' }, { tag: 'i', getAttrs: (n) => (n as HTMLElement).style.fontStyle !== 'normal' && null }, { style: 'font-style=italic' }],
  renderHTML: () => ['em', 0],
  addKeyboardShortcuts: toggleKeys('italic', ['Mod-i', 'Mod-I'])
})
export const WUnderline = Mark.create({
  name: 'underline',
  parseHTML: () => [{ tag: 'u' }, { style: 'text-decoration', getAttrs: (v) => String(v).includes('underline') && null }],
  renderHTML: () => ['u', 0],
  addKeyboardShortcuts: toggleKeys('underline', ['Mod-u', 'Mod-U'])
})
export const WStrike = Mark.create({
  name: 'strike',
  parseHTML: () => [{ tag: 's' }, { tag: 'del' }, { tag: 'strike' }, { style: 'text-decoration', getAttrs: (v) => String(v).includes('line-through') && null }],
  renderHTML: () => ['s', 0]
})
/**
 * Tracked changes (w:ins, w:del, w:moveTo, w:moveFrom): the text inside is the document's own, carrying the change as a
 * mark. `ref` keeps the change's own element (its id, author and date) so it is written back as it was.
 */
// Drawn as data attributes, so a pasted change keeps its element, author and date. A run can carry both: words one
// author deleted out of another's insertion.
const changeAttr = (name: string, dflt: string | null) => ({
  default: dflt,
  parseHTML: (el: HTMLElement) => el.getAttribute(`data-${name}`) ?? dflt,
  renderHTML: (a: Record<string, unknown>) => (a[name] ? { [`data-${name}`]: String(a[name]) } : {})
})
const changeAttrs = () => ({ ref: changeAttr('ref', null), author: changeAttr('author', ''), date: changeAttr('date', '') })
export const WIns = Mark.create({
  name: 'wIns',
  inclusive: false,
  addAttributes: changeAttrs,
  parseHTML: () => [{ tag: 'ins.lw-wins' }],
  renderHTML: ({ mark, HTMLAttributes }) => ['ins', mergeAttributes(HTMLAttributes, { class: 'lw-wins', title: `Inserted${mark.attrs.author ? ` by ${mark.attrs.author}` : ''}` }), 0]
})
export const WDel = Mark.create({
  name: 'wDel',
  inclusive: false,
  addAttributes: changeAttrs,
  parseHTML: () => [{ tag: 'del.lw-wdel' }],
  renderHTML: ({ mark, HTMLAttributes }) => ['del', mergeAttributes(HTMLAttributes, { class: 'lw-wdel', title: `Deleted${mark.attrs.author ? ` by ${mark.attrs.author}` : ''}` }), 0]
})

export const WSuperscript = Mark.create({ name: 'superscript', excludes: 'subscript', parseHTML: () => [{ tag: 'sup' }], renderHTML: () => ['sup', 0] })
export const WSubscript = Mark.create({ name: 'subscript', excludes: 'superscript', parseHTML: () => [{ tag: 'sub' }], renderHTML: () => ['sub', 0] })

/** A hex colour from a CSS colour, for pasted text. */
function hexOf(css: string): string | null {
  const m = /^#([0-9a-f]{6})$/i.exec(css.trim())
  if (m) return m[1].toUpperCase()
  const rgb = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(css.trim())
  return rgb ? rgb.slice(1, 4).map((x) => Number(x).toString(16).padStart(2, '0')).join('').toUpperCase() : null
}

export const WTextColor = Mark.create({
  name: 'textColor',
  addAttributes: () => ({ color: { default: null } }),
  parseHTML: () => [{ tag: 'span[data-wcolor]', getAttrs: (n) => ({ color: (n as HTMLElement).getAttribute('data-wcolor') }) }, { style: 'color', getAttrs: (v) => (hexOf(String(v)) && hexOf(String(v)) !== '000000' ? { color: hexOf(String(v)) } : false) }],
  renderHTML: ({ mark }) => ['span', { 'data-wcolor': String(mark.attrs.color), style: `color: #${mark.attrs.color}` }, 0]
})
export const WHighlight = Mark.create({
  name: 'highlight',
  addAttributes: () => ({ color: { default: 'yellow' } }),
  parseHTML: () => [{ tag: 'mark', getAttrs: (n) => ({ color: (n as HTMLElement).getAttribute('data-whl') ?? 'yellow' }) }],
  renderHTML: ({ mark }) => ['mark', { 'data-whl': String(mark.attrs.color), style: `background-color: ${highlightCss(String(mark.attrs.color))}; color: inherit` }, 0]
})
export const WFontFamily = Mark.create({
  name: 'fontFamily',
  addAttributes: () => ({ font: { default: null } }),
  parseHTML: () => [{ tag: 'span[data-wfont]', getAttrs: (n) => ({ font: (n as HTMLElement).getAttribute('data-wfont') }) }],
  renderHTML: ({ mark }) => ['span', { 'data-wfont': String(mark.attrs.font), style: `font-family: '${String(mark.attrs.font).replace(/'/g, '')}'` }, 0]
})
export const WFontSize = Mark.create({
  name: 'fontSize',
  addAttributes: () => ({ size: { default: null } }),
  parseHTML: () => [{ tag: 'span[data-wsize]', getAttrs: (n) => ({ size: Number((n as HTMLElement).getAttribute('data-wsize')) }) }],
  renderHTML: ({ mark }) => ['span', { 'data-wsize': String(mark.attrs.size), style: `font-size: ${mark.attrs.size}pt` }, 0]
})
export const WLink = Mark.create({
  name: 'link',
  inclusive: false,
  addAttributes: () => ({ href: { default: null } }),
  parseHTML: () => [{ tag: 'a[href]', getAttrs: (n) => (/^https?:\/\//i.test((n as HTMLElement).getAttribute('href') ?? '') ? { href: (n as HTMLElement).getAttribute('href') } : false) }],
  renderHTML: ({ mark }) => ['a', { href: String(mark.attrs.href), title: String(mark.attrs.href), rel: 'noopener noreferrer nofollow' }, 0]
})
/** The run's own w:rPr as read, for what the editor doesn't model (language, spacing, effects...). */
export const WRunProps = Mark.create({
  name: 'runProps',
  addAttributes: () => ({ ref: { default: null } }),
  parseHTML: () => [{ tag: 'span[data-wrp]', getAttrs: (n) => ({ ref: (n as HTMLElement).getAttribute('data-wrp') }) }],
  renderHTML: ({ mark }) => ['span', { 'data-wrp': String(mark.attrs.ref) }, 0]
})

export const WORD_MARKS = ['bold', 'italic', 'underline', 'strike', 'superscript', 'subscript', 'textColor', 'highlight', 'fontFamily', 'fontSize', 'link', 'runProps'] as const

/**
 * Pasted text as a .docx can hold it: U+000B (a manual line break in text from PowerPoint) becomes a line break,
 * U+000C (a form feed) a page break, and the other characters XML 1.0 forbids go (docx.ts xmlSafe), so the page shows
 * what will be saved.
 */
function pastedText(frag: Fragment, schema: Schema): Fragment {
  const out: PmNode[] = []
  frag.forEach((n) => {
    if (!n.isText) {
      out.push(n.isLeaf ? n : n.copy(pastedText(n.content, schema)))
      return
    }
    for (const part of n.text!.split(/([\u000B\u000C])/)) {
      if (part === '\u000B') out.push(schema.nodes.hardBreak.create(null, null, n.marks))
      else if (part === '\u000C') out.push(schema.nodes.wPageBreak.create())
      else if (xmlSafe(part)) out.push(schema.text(xmlSafe(part), n.marks))
    }
  })
  return Fragment.from(out)
}

export interface WordPasteOptions {
  /** The document's own work on what is pasted or dropped into it, after the text is cleaned (store/words.ts). */
  adopt: (slice: Slice) => Slice
}

/** What a paste or a drop brings into a Word document, made fit for it before it lands. */
export const WordPaste = Extension.create<WordPasteOptions>({
  name: 'wordPaste',
  addOptions: () => ({ adopt: (slice) => slice }),
  addProseMirrorPlugins() {
    const { adopt } = this.options
    const schema = this.editor.schema
    return [new Plugin({ props: { transformPasted: (slice) => adopt(new Slice(pastedText(slice.content, schema), slice.openStart, slice.openEnd)) } })]
  }
})

/** The Word editor's extensions. `keys` is the Word keyboard (word/keys.ts). */
export function wordExtensions(keys: Extension[] = []): (Extension | Node | Mark)[] {
  return [
    StarterKit.configure({
      document: false,
      paragraph: false,
      heading: false,
      blockquote: false,
      bulletList: false,
      orderedList: false,
      listItem: false,
      listKeymap: false,
      codeBlock: false,
      code: false,
      horizontalRule: false,
      strike: false,
      underline: false,
      bold: false,
      italic: false,
      link: false,
      trailingNode: false,
      dropcursor: { color: 'var(--accent, #23a55a)', width: 2 },
      undoRedo: { depth: 1000, newGroupDelay: 500 }
    }),
    WDocument,
    WParagraph,
    WTable,
    WRow,
    WCell,
    WControl,
    WRawBlock,
    WRawInline,
    WTab,
    WPageBreak,
    WImage,
    WBold,
    WItalic,
    WUnderline,
    WStrike,
    WSuperscript,
    WSubscript,
    WTextColor,
    WHighlight,
    WFontFamily,
    WFontSize,
    WLink,
    WRunProps,
    WIns,
    WDel,
    WordTableGrid,
    // A document's own paste handling (store/words.ts) replaces the plain one.
    ...(keys.some((k) => k.name === 'wordPaste') ? [] : [WordPaste]),
    ...keys
  ]
}
