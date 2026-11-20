/**
 * Settings › General › "Reopen last session's files". The open documents' paths are kept in settings (lastSession);
 * with the option on, the next start opens the ones that still exist.
 */
import { openPaths } from '../pages/write/fileCommands'
import { useDocs } from './documents'
import { notify } from './notices'
import { updateSettings, useSettings } from './settings'

const sameList = (a: string[], b: string[]): boolean => a.length === b.length && a.every((p, i) => p === b[i])
const openPathsNow = (): string[] => useDocs.getState().docs.map((d) => d.path).filter((p): p is string => !!p)

/** Opens last session's files, when the option is on. Resolves once they are open. */
export async function reopenLastSession(): Promise<void> {
  const { reopenLastSession: on, lastSession } = useSettings.getState().settings
  if (!on || !lastSession.length) return
  const here: string[] = []
  const gone: string[] = []
  for (const p of lastSession) (await window.press.files.exists(p).catch(() => false) ? here : gone).push(p)
  if (here.length) await openPaths(here)
  if (gone.length) notify('info', `${gone.length === 1 ? 'A file from last time is' : `${gone.length} files from last time are`} gone and weren't reopened: ${gone.map((p) => p.split(/[\\/]/).pop()).join(', ')}.`)
}

/** Keeps `lastSession` equal to the open documents. When the window is asked to close, the list is fixed first: closing the tabs one by one must not empty it. */
export function installLastSession(): void {
  let closing = false
  useDocs.subscribe((s, prev) => {
    if (s.docs.length > prev.docs.length) closing = false
    if (closing) return
    const next = openPathsNow()
    if (!sameList(next, useSettings.getState().settings.lastSession)) updateSettings({ lastSession: next })
  })
  window.press.app.onCloseRequested(() => {
    const next = openPathsNow()
    if (!sameList(next, useSettings.getState().settings.lastSession)) updateSettings({ lastSession: next })
    closing = true
  })
}
