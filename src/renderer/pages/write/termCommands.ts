// "Swap Reforger terms": the words a kit's terms.json lists (a radio net, a soldier) found in the document become
// suggestions, each with the reason as its comment. Only for a document with a `kit` key. Suggestions are kept in the
// review file beside the document, so the document has to be saved first, as it has to be for Compare's suggestions.
import exampleTerms from '../../../../resources/kits/example/terms.json'
import { newId } from '@shared/ids'
import { compareAuthor } from '@shared/review/compare'
import { getMeta } from '@shared/tg/model'
import { parseTerms, swapSuggestions, type Terms } from '@shared/kits/terms'
import { currentDoc, session, useDocs } from '../../store/documents'
import { notify } from '../../store/notices'
import { useSuggestions } from '../../store/suggestions'
import { setPage } from '../../store/pages'
import { registerCommand } from '../../ui/registry'

/** The term lists that ship, by kit id (the part of the document's `kit` value before the slash). */
const TERMS: Record<string, Terms> = { example: parseTerms(exampleTerms).terms }

/** Who the suggestions are from. */
const AUTHOR = compareAuthor('Reforger terms')

/** The kit id a document names in its front matter (`kit: example/tg` is `example`), or null for a document with no kit. */
function kitOf(id: string | null): string | null {
  const doc = id ? currentDoc(id) : null
  const kit = doc ? getMeta(doc, 'kit')?.trim() : ''
  return kit ? kit.split('/')[0].toLowerCase() : null
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** Adds a suggestion for every swap found in the focused document. */
export async function swapReforgerTerms(): Promise<void> {
  const id = useDocs.getState().focused
  const doc = id ? currentDoc(id) : null
  const kit = kitOf(id)
  if (!id || !doc || !kit) {
    notify('info', 'Open a document made from a kit first. Its front matter has a kit line.')
    return
  }
  const terms = TERMS[kit]
  if (!terms || !terms.swaps.length) {
    notify('info', `LeafWorks has no Reforger terms for the "${kit}" kit.`)
    return
  }
  const path = session(id)?.path
  if (!path) {
    notify('info', 'Save the document first: the suggestions are kept in a review file beside it.')
    return
  }
  const made = swapSuggestions(doc, terms.swaps, { author: AUTHOR, now: new Date().toISOString(), newId: () => newId() })
  // A term already offered and still waiting is not offered again.
  const key = (s: { kind: string; markdown: string; anchor: { quote: string; prefix: string; suffix: string }; author: { id: string } }): string =>
    JSON.stringify([s.author.id, s.kind, s.markdown, s.anchor.quote, s.anchor.prefix, s.anchor.suffix])
  const waiting = new Set((useSuggestions.getState().lists[id] ?? []).filter((s) => s.status === 'open').map(key))
  const fresh = made.suggestions.filter((s) => !waiting.has(key(s)))
  if (!fresh.length) {
    notify('info', made.suggestions.length ? 'Every Reforger term in this document is already waiting as a suggestion.' : 'No Reforger terms to swap in this document.')
    return
  }
  try {
    await window.press.review.addSuggestions(path, fresh)
  } catch (e) {
    notify('error', e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    return
  }
  setPage('write')
  notify(
    'ok',
    `${plural(fresh.length, 'Reforger term')} offered as ${fresh.length === 1 ? 'a suggestion' : 'suggestions'}. The text changes as you accept them.${made.skipped ? ` ${plural(made.skipped, 'place')} in bold or italic text, or repeated in one paragraph, could not be offered.` : ''}`
  )
}

registerCommand({
  id: 'cst.swapTerms',
  label: 'Swap Reforger terms',
  group: 'Write',
  when: () => kitOf(useDocs.getState().focused) !== null,
  why: 'Open a document made from a kit first.',
  run: swapReforgerTerms
})
