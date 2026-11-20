import { create } from 'zustand'
import { ordered, panesOf, paneKey, registerCommand, useRegistry, type PaneDef } from '../ui/registry'
import { updateSettings, useSettings } from './settings'

interface PagesState {
  /** The page on screen. */
  page: string
  /** Panes shown (true) or hidden (false) with the top-bar tabs, by "<page>.<pane>". Absent: the pane's default. */
  panes: Record<string, boolean>
}

export const usePages = create<PagesState>(() => ({ page: '', panes: {} }))

export function paneVisible(def: PaneDef, panes: Record<string, boolean>): boolean {
  return panes[paneKey(def.page, def.id)] ?? def.defaultVisible
}

function remember(): void {
  const { page, panes } = usePages.getState()
  updateSettings({ ui: { page, panes } })
}

/** Starts on the page the settings remember, or the first page. */
export function restorePages(): void {
  const ui = useSettings.getState().settings.ui
  const pages = useRegistry.getState().pages
  const first = ordered(pages)[0]?.id ?? ''
  usePages.setState({ page: pages[ui.page] ? ui.page : first, panes: { ...ui.panes } })
}

export function setPage(id: string): void {
  if (!useRegistry.getState().pages[id] || usePages.getState().page === id) return
  usePages.setState({ page: id })
  remember()
}

/** Shows or hides a pane. The last pane shown on a page stays: a page is never empty. */
export function togglePane(pageId: string, paneId: string): void {
  const { panes } = usePages.getState()
  const all = panesOf(pageId)
  const def = all.find((p) => p.id === paneId)
  if (!def) return
  const shown = paneVisible(def, panes)
  if (shown && all.filter((p) => paneVisible(p, panes)).length === 1) return
  usePages.setState({ panes: { ...panes, [paneKey(pageId, paneId)]: !shown } })
  remember()
}

/** Keeps a "Go to <page>" command, with the page's shortcut, for every registered page. */
export function installPageCommands(): () => void {
  const removers = new Map<string, () => void>()
  const sync = (pages: ReturnType<typeof useRegistry.getState>['pages']): void => {
    for (const [id, remove] of removers) {
      if (pages[id]) continue
      remove()
      removers.delete(id)
    }
    for (const p of Object.values(pages)) {
      removers.get(p.id)?.()
      removers.set(p.id, registerCommand({ id: `page.${p.id}`, label: `Go to ${p.label}`, keys: p.key, group: 'View', run: () => setPage(p.id) }))
    }
  }
  sync(useRegistry.getState().pages)
  return useRegistry.subscribe((s, prev) => {
    if (s.pages !== prev.pages) sync(s.pages)
  })
}
