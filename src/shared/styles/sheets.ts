// What a style's CSS needs besides its files: the running footer's text (from the document) and the manifest's
// colors as --c-<name>. Pure; the renderer and the render window both use it.

import type { PressDoc } from '../tg/model'
import { getMeta } from '../tg/model'
import type { StyleManifest } from './manifest'

/** One stylesheet: its URL (the base for url() inside it) and its text. */
export interface Sheet {
  url: string
  text: string
}

/** A CSS string literal. */
export function cssString(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ')}"`
}

/** The document's title as the footer shows it: cover_title ('|' becomes two spaces), else title. */
function docTitle(doc: PressDoc): string {
  const cover = getMeta(doc, 'cover_title')
  return cover ? cover.split('|').map((s) => s.trim()).join('  ') : (getMeta(doc, 'title') ?? '')
}

/** The footer text as plain text, with {{title}} filled in and the page placeholders left out. */
export function footerTitle(style: StyleManifest, doc: PressDoc): string {
  return style.footer.text.replace(/\{\{title\}\}/g, () => docTitle(doc)).replace(/\{\{pages?\}\}/g, '')
}

/**
 * The footer as a CSS `content` value: text pieces as strings, {{page}} as the page number and {{pages}} as the page
 * count, both filled in by pagination. "{{title}}" alone gives one string.
 */
export function footerContent(style: StyleManifest, doc: PressDoc): string {
  const parts: string[] = []
  for (const piece of style.footer.text.replace(/\{\{title\}\}/g, () => docTitle(doc)).split(/(\{\{pages?\}\})/)) {
    if (piece === '{{page}}') parts.push('counter(page)')
    else if (piece === '{{pages}}') parts.push('counter(pages)')
    else if (piece) parts.push(cssString(piece))
  }
  return parts.length ? parts.join(' ') : '""'
}

/** The document's `banner` key, on one line: the classification-style line the OPORD style prints top and bottom. */
export function bannerText(doc: PressDoc): string {
  return (getMeta(doc, 'banner') ?? '').replace(/\s+/g, ' ').trim()
}

/** The end of the memorandum's footer line when the front matter has no `footer` key; the `unit` key goes before it. */
export const MEMO_FOOTER = 'TRAINING USE ONLY'

/** The memorandum's footer line: the `footer` key, else the `unit` key in capitals and MEMO_FOOTER. */
export function memoFooter(doc: PressDoc): string {
  const flat = (key: string): string => (getMeta(doc, key) ?? '').replace(/\s+/g, ' ').trim()
  return flat('footer') || [flat('unit').toUpperCase(), MEMO_FOOTER].filter(Boolean).join(' ')
}

/**
 * The generated sheet: footer (never on the first page when the style has a cover), color variables, and the
 * `banner` line when the document has one (top and bottom centre of every page; the style's print.css draws it).
 *
 * A style that sets `publication` is the exception: its header comes from the HTML (a running element, see
 * toHtml), the footer is on every page, and `banner` is not used. The memorandum's footer text is the document's
 * `footer` key; the training guide has no footer text, only the page number.
 */
export function generatedCss(style: StyleManifest, doc: PressDoc): string {
  const colors = Object.entries(style.colors)
    .filter(([k, v]) => /^[a-z0-9-]+$/i.test(k) && /^#[0-9a-f]{3,8}$/i.test(v))
    .map(([k, v]) => `--c-${k}: ${v};`)
    .join(' ')
  if (style.publication) {
    const lines = [`.doc { ${colors} }`]
    if (style.publication === 'memo') lines.push(`@page { @bottom-left { content: ${cssString(memoFooter(doc))}; } }`)
    return lines.join('\n')
  }
  const lines = [`.doc { ${colors} }`, `@page { @bottom-left { content: ${footerContent(style, doc)}; } }`]
  if (style.structure.cover) lines.push('@page :first { @bottom-left { content: none; } }')
  const banner = bannerText(doc)
  if (banner) lines.push(`@page { @top-center { content: ${cssString(banner)}; } @bottom-center { content: ${cssString(banner)}; } }`)
  return lines.join('\n')
}

export const GENERATED_URL = 'press-res://styles/generated.css'
