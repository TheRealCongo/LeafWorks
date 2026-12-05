/**
 * The editor's schema: one TipTap node per TG block (docs/spec/files.md, Block), and the three marks TG has
 * (bold, italic, http/https links). Top-level nodes carry the block's `id`; derived numbers (labels, numerals,
 * part numbers, caption numbers) are attributes the editor shows but never lets anyone type.
 *
 * The Draft view's look comes from the style's screen.css (resources/styles/<id>/screen.css), which styles the
 * `data-tg` elements rendered here.
 */
import { Extension, Mark, Node, mergeAttributes } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { docUrl } from '@shared/docUrl'

/** What node views need from the document they show. Set by the Editor for each open document. */
export interface TgContext {
  docPath: string | null
}

const idAttr = { id: { default: null as string | null, keepOnSplit: false, rendered: false } }

function attr(name: string, dflt: unknown): Record<string, { default: unknown; rendered: boolean }> {
  return { [name]: { default: dflt, rendered: false } }
}

const data = (name: string, v: unknown): Record<string, string> => (v === null || v === undefined || v === false ? {} : { [`data-${name}`]: String(v) })

/** A top-level text block: `tag` element with `data-tg=<type>`, inline content. */
function textBlock(name: string, type: string, tag: string, extra: Record<string, { default: unknown; rendered: boolean }>, dataOf: (a: Record<string, unknown>) => Record<string, string>, opts: { marks?: string; code?: boolean } = {}) {
  return Node.create({
    name,
    group: 'tgBlock',
    content: opts.code ? 'text*' : 'inline*',
    marks: opts.marks,
    code: opts.code,
    defining: true,
    addAttributes: () => ({ ...idAttr, ...extra }),
    parseHTML: () => [{ tag: `[data-tg="${type}"]`, priority: 100 }],
    renderHTML: ({ node, HTMLAttributes }) => [tag, mergeAttributes(HTMLAttributes, { 'data-tg': type }, dataOf(node.attrs)), 0]
  })
}

/**
 * The document. `meta`: the front matter (PressDoc.meta), kept here so that a change to it is a step like any other:
 * it undoes, marks the document unsaved and runs the checks again. It is never drawn by the editor itself.
 */
export const TgDocument = Node.create({ name: 'doc', topNode: true, content: 'tgBlock+', addAttributes: () => ({ meta: { default: [], rendered: false } }) })

export const TgPara = textBlock('tgPara', 'para', 'p', { ...attr('numbered', false), ...attr('label', null) }, (a) => ({
  class: a.numbered ? 'para numbered' : 'para',
  ...data('label', a.numbered ? a.label ?? '?' : null)
})).extend({
  // Pasted paragraphs, headings and list items from elsewhere become plain paragraphs (only TG marks survive).
  parseHTML: () => [{ tag: '[data-tg="para"]', priority: 100 }, { tag: 'p' }, { tag: 'h1' }, { tag: 'h2' }, { tag: 'h3' }, { tag: 'h4' }, { tag: 'li' }, { tag: 'blockquote' }]
})

export const TgBand = textBlock('tgBand', 'band', 'h2', { ...attr('section', false), ...attr('numeral', null) }, (a) => ({
  class: 'band',
  ...data('numeral', a.section ? a.numeral ?? '?' : null)
}))

export const TgSubhead = textBlock('tgSubhead', 'subhead', 'h3', {}, () => ({ class: 'subhead' }))
export const TgNote = textBlock('tgNote', 'note', 'aside', {}, () => ({ class: 'note' }))
export const TgBullet = textBlock('tgBullet', 'bullet', 'div', attr('level', 1), (a) => ({ class: `bullet l${a.level}` }))

export const TgPart = textBlock(
  'tgPart',
  'part',
  'h1',
  { ...attr('kind', 'chapter'), ...attr('num', ''), ...attr('header', '') },
  (a) => ({ class: 'band band-part', 'data-kind': String(a.kind), ...data('num', a.num || '?'), ...data('header', a.header || null) }),
  { marks: '' }
)

export const TgComment = textBlock('tgComment', 'comment', 'aside', {}, () => ({ class: 'margin-note', title: 'Editorial comment: never published' }), { marks: '', code: true })
export const TgRaw = textBlock('tgRaw', 'raw', 'pre', {}, () => ({ class: 'raw', title: 'Kept as written: LeafWorks does not reformat this block' }), { marks: '', code: true })

export const TgFront = Node.create({
  name: 'tgFront',
  group: 'tgBlock',
  atom: true,
  selectable: true,
  addAttributes: () => ({ ...idAttr, ...attr('which', 'Preface') }),
  parseHTML: () => [{ tag: '[data-tg="front"]', priority: 100 }],
  renderHTML: ({ node, HTMLAttributes }) => ['h1', mergeAttributes(HTMLAttributes, { 'data-tg': 'front', class: 'front' }), String(node.attrs.which)]
})

export const TgPagebreak = Node.create({
  name: 'tgPagebreak',
  group: 'tgBlock',
  atom: true,
  selectable: true,
  addAttributes: () => idAttr,
  parseHTML: () => [{ tag: '[data-tg="pagebreak"]', priority: 100 }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-tg': 'pagebreak', class: 'pagebreak', title: 'Page break' })]
})

// ---------------------------------------------------------------- tables: a grid of rows and cells, then the caption

export const TgTable = Node.create({
  name: 'tgTable',
  group: 'tgBlock',
  content: 'tgRow+ tgTableCaption?',
  isolating: true,
  addAttributes: () => ({ ...idAttr, ...attr('widths', null) }),
  parseHTML: () => [{ tag: '[data-tg="table"]', priority: 100 }],
  renderHTML: ({ node, HTMLAttributes }) => {
    const widths = node.attrs.widths as number[] | null
    const cols = node.firstChild?.childCount ?? 1
    const tracks = widths && widths.length === cols ? widths.map((w) => `${Math.max(w, 0.0001)}fr`).join(' ') : `repeat(${cols}, 1fr)`
    return ['div', mergeAttributes(HTMLAttributes, { 'data-tg': 'table', class: 'tg-table', style: `--cols: ${tracks}` }), 0]
  }
})

export const TgRow = Node.create({
  name: 'tgRow',
  content: 'tgCell+',
  parseHTML: () => [{ tag: '[data-tg="row"]', priority: 100 }],
  renderHTML: () => ['div', { 'data-tg': 'row', class: 'tg-row' }, 0]
})

export const TgCell = Node.create({
  name: 'tgCell',
  content: 'inline*',
  isolating: true,
  parseHTML: () => [{ tag: '[data-tg="cell"]', priority: 100 }],
  renderHTML: () => ['div', { 'data-tg': 'cell', class: 'tg-cell' }, 0]
})

export const TgTableCaption = Node.create({
  name: 'tgTableCaption',
  content: 'inline*',
  addAttributes: () => attr('number', null),
  parseHTML: () => [{ tag: '[data-tg="table-caption"]', priority: 100 }],
  renderHTML: ({ node }) => ['div', { 'data-tg': 'table-caption', class: 'caption', ...data('number', node.attrs.number) }, 0]
})

// ---------------------------------------------------------------- figures: the picture (not editable) and its caption

export const TgFigure = Node.create({
  name: 'tgFigure',
  group: 'tgBlock',
  content: 'tgFigCaption',
  isolating: true,
  addOptions: () => ({ context: { docPath: null } as TgContext }),
  addAttributes: () => ({ ...idAttr, ...attr('path', ''), ...attr('width', 100), ...attr('number', null) }),
  parseHTML: () => [{ tag: '[data-tg="figure"]', priority: 100 }],
  renderHTML: ({ HTMLAttributes }) => ['figure', mergeAttributes(HTMLAttributes, { 'data-tg': 'figure', class: 'figure' }), 0],
  addNodeView() {
    const context = this.options.context as TgContext
    return ({ node }) => {
      const dom = document.createElement('figure')
      dom.className = 'figure'
      dom.dataset.tg = 'figure'
      const img = document.createElement('img')
      img.contentEditable = 'false'
      img.draggable = false
      const missing = document.createElement('div')
      missing.className = 'figure-missing'
      missing.contentEditable = 'false'
      const caption = document.createElement('figcaption')
      dom.append(img, missing, caption)
      let current = node
      const paint = (): void => {
        const path = String(current.attrs.path)
        dom.style.setProperty('--w', `${Number(current.attrs.width) || 100}%`)
        missing.hidden = true
        img.hidden = false
        img.alt = path
        img.src = context.docPath ? docUrl(context.docPath, path) : ''
        img.onerror = () => {
          img.hidden = true
          missing.hidden = false
          missing.textContent = `The picture ${path} can't be shown: the file is missing or isn't an image.`
        }
      }
      paint()
      return {
        dom,
        contentDOM: caption,
        update: (next) => {
          if (next.type !== current.type) return false
          const repaint = next.attrs.path !== current.attrs.path || next.attrs.width !== current.attrs.width
          current = next
          if (repaint) paint()
          return true
        },
        ignoreMutation: (m) => m.target === img || m.target === missing || (m.type === 'attributes' && m.target === dom)
      }
    }
  }
})

export const TgFigCaption = Node.create({
  name: 'tgFigCaption',
  content: 'inline*',
  addAttributes: () => attr('number', null),
  parseHTML: () => [{ tag: 'figcaption', priority: 100 }],
  renderHTML: () => ['figcaption', {}, 0]
})

// ---------------------------------------------------------------- marks

/**
 * Bold and italic as TG has them. StarterKit's versions also turn __x__ and _x_ into marks, but TG reads those as
 * plain text, so the editor has its own: `**x**` and `*x*` are typed through inputRules.ts.
 */
function tgMark(name: 'bold' | 'italic', tag: 'strong' | 'em', alt: 'b' | 'i', key: string): Mark {
  const prop = name === 'bold' ? 'fontWeight' : 'fontStyle'
  return Mark.create({
    name,
    parseHTML: () => [{ tag }, { tag: alt, getAttrs: (n) => (n as HTMLElement).style[prop] !== 'normal' && null }],
    renderHTML: ({ HTMLAttributes }) => [tag, mergeAttributes(HTMLAttributes), 0],
    addKeyboardShortcuts() {
      const toggle = (): boolean => this.editor.commands.toggleMark(name)
      return { [`Mod-${key}`]: toggle, [`Mod-${key.toUpperCase()}`]: toggle }
    }
  })
}

export const TgBold = tgMark('bold', 'strong', 'b', 'b')
export const TgItalic = tgMark('italic', 'em', 'i', 'i')

/** The node names, by block type. */
export const NODE = {
  front: 'tgFront',
  part: 'tgPart',
  band: 'tgBand',
  subhead: 'tgSubhead',
  para: 'tgPara',
  note: 'tgNote',
  bullet: 'tgBullet',
  table: 'tgTable',
  figure: 'tgFigure',
  pagebreak: 'tgPagebreak',
  comment: 'tgComment',
  raw: 'tgRaw'
} as const

/** The schema's extensions. `context` is read by node views (the figure's picture). */
export function tgExtensions(context: TgContext, extra: (Extension | Node | Mark)[] = []): (Extension | Node | Mark)[] {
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
      hardBreak: false,
      strike: false,
      underline: false,
      bold: false,
      italic: false,
      trailingNode: false,
      dropcursor: { color: 'var(--accent, #d9892b)', width: 2 },
      undoRedo: { depth: 1000, newGroupDelay: 500 },
      link: {
        openOnClick: false,
        autolink: false,
        linkOnPaste: false,
        protocols: [],
        isAllowedUri: (url: string) => /^https?:\/\//i.test(url)
      }
    }),
    TgDocument,
    TgBold,
    TgItalic,
    TgFront,
    TgPart,
    TgBand,
    TgSubhead,
    TgPara,
    TgNote,
    TgBullet,
    TgTable,
    TgRow,
    TgCell,
    TgTableCaption,
    TgFigure.configure({ context }),
    TgFigCaption,
    TgPagebreak,
    TgComment,
    TgRaw,
    ...extra
  ]
}
