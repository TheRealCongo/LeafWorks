// Picking a style for a document (New TG document, the Style readout, Library > Styles, the bar for a style LeafWorks
// doesn't have). Picking writes the style and the fields that style needs, empty, when the document has none; every
// other value stays, so going back to a style that used it prints it again.

import type { MetaEntry, PressDoc } from '../tg/model'
import { getMeta } from '../tg/model'
import type { StyleManifest } from './manifest'

/** The front matter a new document in this style starts with: the style, then the fields it needs, empty. */
export function newDocMeta(style: StyleManifest): MetaEntry[] {
  return [{ key: 'style', value: style.id }, ...style.structure.requiredMeta.filter((k) => k !== 'style').map((key) => ({ key, value: '' }))]
}

/** What a switch to `style` writes (setMeta fields): the style, and each field it needs that the document lacks. */
export function styleFields(doc: PressDoc, style: StyleManifest): Record<string, string> {
  const fields: Record<string, string> = { style: style.id }
  for (const k of style.structure.requiredMeta) if (k !== 'style' && getMeta(doc, k) === undefined) fields[k] = ''
  return fields
}

/** The fields `style` needs that are empty in the document. A question left by a guided form counts as filled. */
export function emptyRequired(doc: PressDoc, style: StyleManifest): string[] {
  return style.structure.requiredMeta.filter((k) => !(getMeta(doc, k) ?? '').trim())
}

/**
 * The notice after a switch: what is still needed, or how to take it back. `docName` is given when the switch was made
 * from somewhere other than the document (Library > Styles), so the notice says which document it was.
 */
export function switchNotice(styleName: string, empty: number, docName: string | null): { kind: 'ok' | 'info'; text: string } {
  const who = docName ? `${docName} now prints as ${styleName}` : `Switched to ${styleName}`
  if (!empty) return { kind: 'ok', text: `${who}; Ctrl+Z switches it back.` }
  return { kind: 'info', text: `${who}; F8 takes you to the ${empty} empty field${empty === 1 ? '' : 's'} it needs.` }
}
