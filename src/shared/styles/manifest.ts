// Style manifests (docs/spec/files.md, Styles). The types are the spec's, as written. CSS comes in brief 04.

import type { PressDoc } from '../tg/model'
import { getMeta } from '../tg/model'
import { GUIDE_WORDS, PUBLICATION_WORDS } from './wordLists'

// ---------------------------------------------------------------- spec

export interface WordRule { pattern: string; caseSensitive?: boolean; why?: string }   // a JavaScript regular expression source

export interface StyleManifest {
  format: 'press-style'
  version: 1
  id: string                         // [a-z0-9-]{2,40}
  name: string
  description: string
  page: { size: 'letter' | 'a4'; margin: { top: number; right: number; bottom: number; left: number } }   // points
  structure: {
    cover: boolean
    parts: 'required' | 'optional' | 'none'
    numbering: 'tg' | 'none'
    requiredMeta: string[]
    breaks: 'first-chapter-and-appendixes' | 'every-part' | 'none'
  }
  fonts: { family: string; file: string; weight?: number; style?: 'normal' | 'italic' }[]
  colors: Record<string, string>     // exposed to CSS as --c-<name>
  footer: { text: string }           // placeholders {{title}}, {{page}}
  words: { public: WordRule[]; unit: WordRule[] }
  /**
   * Set only by the two publication styles (Training Guide and Memorandum): the document is printed as a unit
   * publication, so the page header, the memorandum front block and the footer come from the document's front
   * matter (docs/spec/files.md, "Publication furniture"). A style without it is drawn exactly as before.
   */
  publication?: 'training-guide' | 'memo'
}

// ---------------------------------------------------------------- built-in styles

const LIBERATION = [
  { family: 'Liberation Sans', file: 'LiberationSans-Regular.ttf', weight: 400, style: 'normal' as const },
  { family: 'Liberation Sans', file: 'LiberationSans-Bold.ttf', weight: 700, style: 'normal' as const },
  { family: 'Liberation Sans', file: 'LiberationSans-Italic.ttf', weight: 400, style: 'italic' as const },
  { family: 'Liberation Sans', file: 'LiberationSans-BoldItalic.ttf', weight: 700, style: 'italic' as const },
  { family: 'Liberation Sans Narrow', file: 'LiberationSansNarrow-Bold.ttf', weight: 700, style: 'normal' as const },
  { family: 'Liberation Mono', file: 'LiberationMono-Regular.ttf', weight: 400, style: 'normal' as const }
]

/**
 * The user-guide look. Page and colors are build_guide.py's: Letter, text block x 69.36 to 554.64 pt, top
 * margin 1 in, bottom 56.4 pt; the app's charcoal and amber tokens on white paper.
 */
export const GUIDE_STYLE: StyleManifest = {
  format: 'press-style',
  version: 1,
  id: 'guide',
  name: 'Guide',
  description: 'A user guide: a cover with contents and a Status block, chapters and appendixes with numbered paragraphs, title bands drawn like pane heads.',
  page: { size: 'letter', margin: { top: 72, right: 57.36, bottom: 56.4, left: 69.36 } },
  structure: {
    cover: true,
    parts: 'required',
    numbering: 'tg',
    requiredMeta: ['title', 'cover_title', 'cover_subtitle', 'authority', 'date'],
    breaks: 'first-chapter-and-appendixes'
  },
  fonts: LIBERATION,
  colors: {
    ink: '#12161b',
    amber: '#d9892b',
    wash: '#f4dcbf',
    dim: '#6c7884',
    line: '#d3d8dd',
    zebra: '#f6f4f1',
    caption: '#5b6570',
    subtle: '#5b5b5b',
    link: '#1f4e9c'
  },
  footer: { text: '{{title}}' },
  words: GUIDE_WORDS
}

/** Memos, minutes and short SOPs: no cover, parts optional. Every field a user style leaves out comes from here. */
export const PAPER_STYLE: StyleManifest = {
  format: 'press-style',
  version: 1,
  id: 'paper',
  name: 'Paper',
  description: 'Plain paper for memos, minutes and short SOPs: no cover, parts optional, TG numbering inside parts.',
  page: { size: 'letter', margin: { top: 72, right: 72, bottom: 72, left: 72 } },
  structure: {
    cover: false,
    parts: 'optional',
    numbering: 'tg',
    requiredMeta: ['title'],
    breaks: 'none'
  },
  fonts: LIBERATION,
  colors: { ink: '#12161b', accent: '#d9892b', line: '#d3d8dd', caption: '#5b6570', link: '#1f4e9c' },
  footer: { text: '{{title}}' },
  words: GUIDE_WORDS
}

/** An operation order: paragraphs numbered by their own headings (1. Situation...), not TG labels. */
export const OPORD: StyleManifest = {
  format: 'press-style',
  version: 1,
  id: 'opord',
  name: 'OPORD',
  description: 'The five-paragraph operation order: Situation, Mission, Execution, Sustainment, Command and Signal.',
  page: { size: 'letter', margin: { top: 72, right: 72, bottom: 72, left: 72 } },
  structure: {
    cover: false,
    parts: 'none',
    numbering: 'none',
    requiredMeta: ['title', 'date'],
    breaks: 'none'
  },
  fonts: LIBERATION,
  colors: { ink: '#000000', line: '#808080', caption: '#404040', link: '#1f4e9c' },
  footer: { text: '{{title}}' },
  words: GUIDE_WORDS
}

/** Colors of the two publication styles: the header, the title bands and the grid. */
const PUBLICATION_COLORS = { ink: '#000000', green: '#7dbb68', gray: '#c8c8c8', subtle: '#5b5b5b', grid: '#858585' }

/**
 * The training guide, qualification guide and battle drill look of a unit publication. Letter, text block x 69.36 to
 * 554.64 pt, first line 115.44 pt from the top, black title bands, the header on every page, only the page number in
 * the footer.
 */
export const TRAINING_GUIDE_STYLE: StyleManifest = {
  format: 'press-style',
  version: 1,
  id: 'training-guide',
  name: 'Training Guide',
  description: 'A unit training guide: a cover with the unit, contents and authority statement, black title bands, the classification and distribution header on every page.',
  page: { size: 'letter', margin: { top: 115.44, right: 57.36, bottom: 56.4, left: 69.36 } },
  structure: {
    cover: true,
    parts: 'required',
    numbering: 'tg',
    requiredMeta: ['title', 'cover_title', 'cover_subtitle', 'authority', 'date', 'distribution_1'],
    breaks: 'first-chapter-and-appendixes'
  },
  fonts: LIBERATION,
  colors: PUBLICATION_COLORS,
  footer: { text: '' },
  words: PUBLICATION_WORDS,
  publication: 'training-guide'
}

/**
 * A unit's memorandum for record and standard operating procedure memorandum: no cover, an office symbol line,
 * SUBJECT and a contents list on the first page, numbered paragraph headings in capitals, the header on every page,
 * a footer line and the page number.
 */
export const MEMO_STYLE: StyleManifest = {
  format: 'press-style',
  version: 1,
  id: 'memo',
  name: 'Memorandum',
  description: 'A memorandum for record: office symbol and date, SUBJECT, contents, numbered paragraphs, the classification and distribution header on every page.',
  page: { size: 'letter', margin: { top: 90.93, right: 64.8, bottom: 69.36, left: 64.8 } },
  structure: {
    cover: false,
    parts: 'optional',
    numbering: 'tg',
    requiredMeta: ['title', 'subject', 'date', 'distribution_1'],
    breaks: 'none'
  },
  fonts: LIBERATION,
  colors: { ...PUBLICATION_COLORS, green: '#4f8a58', gray: '#777777', footer: '#4f6b57', band: '#1e1e1e', zebra: '#f3f3f3', grid: '#a0a0a0' },
  footer: { text: '' },
  words: PUBLICATION_WORDS,
  publication: 'memo'
}

export const BUILTIN_STYLES: readonly StyleManifest[] = [GUIDE_STYLE, PAPER_STYLE, OPORD, TRAINING_GUIDE_STYLE, MEMO_STYLE]

// ---------------------------------------------------------------- user styles

/**
 * The user's own styles (`%APPDATA%\LeafWorks\styles\<id>\`, docs/spec/files.md, Styles). Each process sets them once
 * it has read that folder: the main process at start and on every rescan, the window from what main lists. Built-in
 * styles can't be replaced, so a user style with a built-in id (or an id listed twice) is left out.
 */
let userStyles: readonly StyleManifest[] = []

export function isBuiltinStyle(id: string): boolean {
  return BUILTIN_STYLES.some((s) => s.id === id)
}

export function setUserStyles(list: readonly StyleManifest[]): void {
  const seen = new Set<string>()
  userStyles = list.filter((s) => !isBuiltinStyle(s.id) && !seen.has(s.id) && seen.add(s.id))
}

/** The user's styles, as last set. */
export function getUserStyles(): readonly StyleManifest[] {
  return userStyles
}

/** Every style a document can name: the built-in ones, then the user's. */
export function allStyles(): readonly StyleManifest[] {
  return [...BUILTIN_STYLES, ...userStyles]
}

/**
 * The style a document asks for: its `style` key, or else Guide when it has `cover_title` and Paper
 * otherwise. `styles` is where to look (the built-in and user styles); an unknown id falls back to Paper.
 */
export function styleForDoc(doc: PressDoc, styles: readonly StyleManifest[] = allStyles()): StyleManifest {
  const id = getMeta(doc, 'style') || (getMeta(doc, 'cover_title') !== undefined ? 'guide' : 'paper')
  return styles.find((s) => s.id === id) ?? BUILTIN_STYLES.find((s) => s.id === id) ?? PAPER_STYLE
}

/**
 * The style a document names that LeafWorks doesn't have (a typo, a style's name in place of its id, a Bifrost Press
 * style such as tfh-guide, a user style that didn't load), or null. Such a document prints as Paper (styleForDoc).
 */
export function unknownStyleOf(doc: PressDoc, styles: readonly StyleManifest[] = allStyles()): string | null {
  const id = getMeta(doc, 'style')
  if (!id) return null
  return styles.some((s) => s.id === id) || isBuiltinStyle(id) ? null : id
}

/** The `release` key: 'public' (the default) or 'unit'. */
export function releaseOf(doc: PressDoc): 'public' | 'unit' {
  return getMeta(doc, 'release') === 'unit' ? 'unit' : 'public'
}

// ---------------------------------------------------------------- validation

type Obj = Record<string, unknown>

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback
}

function words(v: unknown, fallback: WordRule[], list: string, warnings: string[]): WordRule[] {
  if (!Array.isArray(v)) return fallback
  const out: WordRule[] = []
  v.forEach((r, k) => {
    if (!isObj(r) || typeof r.pattern !== 'string') {
      warnings.push(`words.${list}[${k}] has no pattern and was skipped.`)
      return
    }
    try {
      new RegExp(r.pattern, r.caseSensitive === true ? '' : 'i')
    } catch {
      warnings.push(`words.${list}[${k}] is not a valid regular expression (${r.pattern}) and was skipped.`)
      return
    }
    const rule: WordRule = { pattern: r.pattern }
    if (r.caseSensitive === true) rule.caseSensitive = true
    if (typeof r.why === 'string') rule.why = r.why
    out.push(rule)
  })
  return out
}

/**
 * A style manifest from untrusted JSON. Missing or bad fields are filled from Paper, unknown fields are
 * dropped, and bad entries are skipped and described in `warnings` (when given). Never throws.
 */
export function validateStyle(raw: unknown, warnings: string[] = []): StyleManifest {
  const base = PAPER_STYLE
  const r: Obj = isObj(raw) ? raw : {}
  if (!isObj(raw)) warnings.push('The style is not a JSON object; Paper is used instead.')
  const id = typeof r.id === 'string' && /^[a-z0-9-]{2,40}$/.test(r.id) ? r.id : base.id
  if (r.id !== undefined && id !== r.id) warnings.push(`The style id must be 2 to 40 of a-z, 0-9 and -; "${String(r.id)}" was replaced.`)
  const page = isObj(r.page) ? r.page : {}
  const margin = isObj(page.margin) ? page.margin : {}
  const st = isObj(r.structure) ? r.structure : {}
  const fonts = Array.isArray(r.fonts)
    ? r.fonts.filter((f): f is Obj => isObj(f) && typeof f.family === 'string' && typeof f.file === 'string').map((f) => {
        const font: StyleManifest['fonts'][number] = { family: f.family as string, file: f.file as string }
        if (typeof f.weight === 'number') font.weight = f.weight
        if (f.style === 'normal' || f.style === 'italic') font.style = f.style
        return font
      })
    : base.fonts
  const colors: Record<string, string> = {}
  if (isObj(r.colors)) {
    for (const [k, v] of Object.entries(r.colors)) {
      if (typeof v === 'string' && /^[a-z0-9-]+$/i.test(k)) colors[k] = v
      else warnings.push(`colors.${k} was skipped.`)
    }
  } else Object.assign(colors, base.colors)
  const w = isObj(r.words) ? r.words : {}
  return {
    format: 'press-style',
    version: 1,
    id,
    name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : base.name,
    description: typeof r.description === 'string' ? r.description : base.description,
    page: {
      size: oneOf(page.size, ['letter', 'a4'] as const, base.page.size),
      margin: {
        top: num(margin.top, base.page.margin.top),
        right: num(margin.right, base.page.margin.right),
        bottom: num(margin.bottom, base.page.margin.bottom),
        left: num(margin.left, base.page.margin.left)
      }
    },
    structure: {
      cover: typeof st.cover === 'boolean' ? st.cover : base.structure.cover,
      parts: oneOf(st.parts, ['required', 'optional', 'none'] as const, base.structure.parts),
      numbering: oneOf(st.numbering, ['tg', 'none'] as const, base.structure.numbering),
      requiredMeta: Array.isArray(st.requiredMeta) ? st.requiredMeta.filter((k): k is string => typeof k === 'string') : [...base.structure.requiredMeta],
      breaks: oneOf(st.breaks, ['first-chapter-and-appendixes', 'every-part', 'none'] as const, base.structure.breaks)
    },
    fonts,
    colors,
    footer: { text: isObj(r.footer) && typeof r.footer.text === 'string' ? r.footer.text : base.footer.text },
    words: {
      public: words(w.public, base.words.public, 'public', warnings),
      unit: words(w.unit, base.words.unit, 'unit', warnings)
    },
    ...(r.publication === 'training-guide' || r.publication === 'memo' ? { publication: r.publication } : {})
  }
}
