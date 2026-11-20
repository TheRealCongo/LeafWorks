/**
 * Guided documents (docs/spec/kits.md): the kits Library › Templates lists under Guided, the answers a member has typed
 * so far, and the three things the form does: Create (a new, unsaved document in Write), Discard (the answers are
 * thrown away) and Start from (a copy of a finished example). The kits are read by main (src/main/kits.ts); making the
 * document is src/shared/kits/assemble.ts.
 *
 * The answers live here, in memory, so they stay while Press runs and the member moves between pages. They go when the
 * member chooses Create or Discard.
 */
import { create } from 'zustand'
import type { KitListing } from '@shared/api'
import { assemble, startFrom } from '@shared/kits'
import type { Answers, Kit, KitType } from '@shared/kits'
import { longDate } from '@shared/templates'
import type { TemplateValues } from '@shared/templates'
import { newDocumentFromText } from '../../store/documents'
import { notify } from '../../store/notices'
import { setPage } from '../../store/pages'
import { useSettings } from '../../store/settings'
import { confirmDialog } from '../../ui/dialogs'

export interface GuidedState {
  kits: Kit[]
  /** A folder main could not use as a kit, with the plain message that says why. */
  problems: KitListing['problems']
  loaded: boolean
  /** Why the kits could not be read at all. */
  error: string | null
  /** The form that is open. */
  open: { kitId: string; typeId: string } | null
  /** The answers by `<kit id>/<type id>`, kept until Create or Discard. */
  answers: Record<string, Answers>
  /** The member's name for {{author}}. */
  author: string
}

export const useGuided = create<GuidedState>(() => ({ kits: [], problems: [], loaded: false, error: null, open: null, answers: {}, author: '' }))

const plain = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export const guidedKey = (kitId: string, typeId: string): string => `${kitId}/${typeId}`

/** Reads the kits again (when the Library comes on screen). */
export async function refreshKits(): Promise<void> {
  try {
    const { kits, problems } = await window.press.kits.list()
    useGuided.setState((s) => {
      // A form that is open for a kit that is gone closes; the answers stay.
      const stillThere = s.open && kits.some((k) => k.id === s.open!.kitId && k.types.some((t) => t.id === s.open!.typeId))
      return { kits, problems, loaded: true, error: null, open: stillThere ? s.open : null }
    })
  } catch (e) {
    useGuided.setState({ loaded: true, error: `The guided documents couldn't be read: ${plain(e)}` })
  }
}

/** The kit and type of a form, or null. */
export function findType(kits: Kit[], kitId: string, typeId: string): { kit: Kit; type: KitType } | null {
  const kit = kits.find((k) => k.id === kitId)
  const type = kit?.types.find((t) => t.id === typeId)
  return kit && type ? { kit, type } : null
}

/** The types of every kit by `group`: Doctrine, S3 and Memo first in that order, then any other group by name. */
export function typesByGroup(kits: Kit[]): { group: string; items: { kit: Kit; type: KitType }[] }[] {
  const groups = new Map<string, { kit: Kit; type: KitType }[]>()
  for (const kit of kits) for (const type of kit.types) groups.set(type.group, [...(groups.get(type.group) ?? []), { kit, type }])
  const order = ['Doctrine', 'S3', 'Memo']
  const rank = (g: string): number => (order.includes(g) ? order.indexOf(g) : order.length)
  return [...groups.entries()].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b)).map(([group, items]) => ({ group, items }))
}

/** True when any answer has text in it. */
export function hasAnswers(answers: Answers | undefined): boolean {
  return Object.values(answers ?? {}).some((v) => (Array.isArray(v) ? v.some((s) => s.trim()) : !!v?.trim()))
}

/** What the template's own placeholders take: the title the Library gives every new document, today, the member. */
export function formValues(type: KitType, author: string): TemplateValues {
  return { title: `Untitled ${type.label}`, date: longDate(new Date()), author }
}

/** Opens the form for a type, and finds out the member's name for {{author}}. */
export async function openGuided(kitId: string, typeId: string): Promise<void> {
  useGuided.setState({ open: { kitId, typeId } })
  const member = await window.press.suite.member().catch(() => null)
  useGuided.setState({ author: member?.name ?? useSettings.getState().settings.profile.name })
}

/** Back to the list of templates. The answers stay. */
export function leaveGuided(): void {
  useGuided.setState({ open: null })
}

/** Sets the answer to one part. */
export function setAnswer(kitId: string, typeId: string, partId: string, value: string | string[]): void {
  const key = guidedKey(kitId, typeId)
  useGuided.setState((s) => ({ answers: { ...s.answers, [key]: { ...s.answers[key], [partId]: value } } }))
}

function forget(kitId: string, typeId: string): void {
  const key = guidedKey(kitId, typeId)
  useGuided.setState((s) => {
    const { [key]: _gone, ...answers } = s.answers
    return { answers, open: null }
  })
}

/** Create: the document the answers make opens in Write as a new, unsaved document, and the answers go. */
export function createGuided(kitId: string, typeId: string): void {
  const { kits, answers, author } = useGuided.getState()
  const found = findType(kits, kitId, typeId)
  if (!found) return
  let text: string
  try {
    text = assemble(found.kit, typeId, answers[guidedKey(kitId, typeId)] ?? {}, formValues(found.type, author))
  } catch (e) {
    notify('error', plain(e))
    return
  }
  newDocumentFromText(text)
  forget(kitId, typeId)
  setPage('write')
}

/** Discard: the answers are thrown away (after asking, when there are any) and the form closes. */
export async function discardGuided(kitId: string, typeId: string): Promise<boolean> {
  const answers = useGuided.getState().answers[guidedKey(kitId, typeId)]
  if (hasAnswers(answers)) {
    const ok = await confirmDialog({
      title: 'Discard the answers',
      message: "Throw away what you've typed in this form? It can't be brought back.",
      confirmLabel: 'Discard',
      danger: true
    })
    if (!ok) return false
  }
  forget(kitId, typeId)
  return true
}

/** Start from: a copy of a finished example opens in Write as a new, unsaved document with the kit key set. The answers stay. */
export function startFromExample(kitId: string, typeId: string, file: string): void {
  const found = findType(useGuided.getState().kits, kitId, typeId)
  if (!found) return
  try {
    newDocumentFromText(startFrom(found.kit, typeId, file))
  } catch (e) {
    notify('error', plain(e))
    return
  }
  setPage('write')
}
