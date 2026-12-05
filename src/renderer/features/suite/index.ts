/**
 * What Press does with what the suite sends it. Payloads arrive from
 * main through SuiteLink (the inbox today, BaseWorks later); the interface never knows which.
 *
 *   transcript   a new, unsaved Minutes document from Scribe's transcript
 *   figure       a picture from Planner or Studio, inserted after the cursor (at the end without one)
 *   open         a document, at a place in it
 *   pdf          a PDF that Press itself sent; opened like any file
 */
import type { FigureSource } from '@shared/review/sidecar'
import { insertFigure } from '@shared/ops/docOps'
import type { Payload } from '@shared/suite/link'
import { buildMinutes } from '@shared/suite/minutes'
import { apply, caretBlock, COVER, focusedSession, newDocumentFromText, useDocs } from '../../store/documents'
import { notify } from '../../store/notices'
import { setPage } from '../../store/pages'
import { useSettings } from '../../store/settings'
import { registerCommand } from '../../ui/registry'
import { openPath } from '../open/openPath'

const plain = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

const APP_NAMES = { planner: 'RoadWorks', studio: 'ClipWorks' } as const

async function author(): Promise<string> {
  const member = await window.press.suite.member().catch(() => null)
  return member?.name ?? useSettings.getState().settings.profile.name
}

async function openMinutes(p: Extract<Payload, { kind: 'transcript' }>): Promise<void> {
  let template: string
  try {
    template = await window.press.templates.read('builtin', 'minutes')
  } catch (e) {
    notify('error', `Couldn't make the minutes: ${plain(e)}`)
    return
  }
  let text: string
  try {
    text = buildMinutes(p, template, { author: await author() })
  } catch (e) {
    notify('error', `Couldn't make the minutes: ${plain(e)}`)
    return
  }
  newDocumentFromText(text)
  setPage('write')
  notify('ok', `Minutes of ${p.title} are open from VoxWorks. Save them to keep them.`)
}

async function insertPicture(p: Extract<Payload, { kind: 'figure' }>): Promise<void> {
  const app = APP_NAMES[p.from]
  const id = useDocs.getState().focused
  const s = focusedSession()
  if (!id || !s) {
    notify('warn', `A figure from ${app} arrived, but no document is open. Open the document it belongs in, then send the figure again.`)
    return
  }
  if (!s.path) {
    notify('warn', `A figure from ${app} arrived. Save the document first, because a figure is kept in a folder beside it, then send the figure again.`)
    return
  }
  let added
  try {
    added = await window.press.suite.addFigure(s.path, p)
  } catch (e) {
    notify('error', `Couldn't add the figure from ${app}: ${plain(e)}`)
    return
  }
  if (added.warning) notify('warn', added.warning)
  const caption = p.caption.trim() || (p.from === 'planner' ? 'Frame from RoadWorks' : 'Still from ClipWorks')
  // After the block the cursor is in; at the end when no cursor has been placed yet.
  // The cover selected (a document just opened): after the block the caret is in.
  const selected = useDocs.getState().selected
  const cursor = useDocs.getState().focused === id ? (selected === COVER ? caretBlock(id) : selected) : null
  const r = apply(id, (doc) => insertFigure(doc, cursor ? { id: cursor } : 'end', 'after', { path: added.path, caption }))
  if (r) setPage('write')
  if (r) notify('ok', `Added the figure "${caption}" from ${app}.`)
}

export async function handlePayload(p: Payload): Promise<void> {
  try {
    if (p.kind === 'transcript') await openMinutes(p)
    else if (p.kind === 'figure') await insertPicture(p)
    else if (p.kind === 'open') await openPath(p.path, p.at)
    else await openPath(p.path)
  } catch (e) {
    notify('error', `Couldn't use what was sent: ${plain(e)}`)
  }
}

/** The message under "Update figures": Press alone can't make a fresh picture, BaseWorks can. */
export function needsHub(sources: FigureSource[]): string {
  const apps = [...new Set(sources.map((s) => APP_NAMES[s.app]))]
  return `Open BaseWorks to update figures from ${apps.join(' and ')}.`
}

async function updateFigures(): Promise<void> {
  const s = focusedSession()
  if (!s?.path) {
    notify('info', 'Save the document first. Figures from RoadWorks and ClipWorks are recorded beside the saved file.')
    return
  }
  const sources = Object.values(await window.press.suite.figureSources(s.path))
  if (!sources.length) {
    notify('info', 'No figure in this document came from RoadWorks or ClipWorks.')
    return
  }
  const fresh = await Promise.all(sources.map((src) => window.press.suite.requestRender(src).catch(() => null)))
  // Replacing a picture with the fresh one is BaseWorks' flow (HubLink, part B); on its own, Press can only say how.
  const stale = sources.filter((_, k) => fresh[k] === null)
  if (stale.length) notify('info', needsHub(stale))
}

/** Listens for payloads and registers the figures command. Run once at start, after the file commands. */
export function installSuite(): void {
  registerCommand({ id: 'figures.update', label: 'Update figures from RoadWorks and ClipWorks', when: () => !!useDocs.getState().focused, run: updateFigures })
  window.press.suite.onPayload((p) => void handlePayload(p))
  window.press.suite.onRefused((r) => notify('warn', `${r.file} in the inbox was left out: ${r.reason}`))
  void window.press.suite.ready().then((queued) => {
    for (const p of queued) void handlePayload(p)
  })
}
