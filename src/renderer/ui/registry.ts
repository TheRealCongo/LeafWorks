/**
 * The shell's extension points. Pages, panes, commands, settings tabs, top-bar readouts and bottom-bar items are
 * registered here, and the shell draws whatever is registered: later milestones plug in without editing the shell.
 * Registering an id again replaces the earlier entry. Each register function returns a function that removes it.
 */
import type { ComponentType } from 'react'
import { create } from 'zustand'
import { notify } from '../store/notices'

export interface IconProps {
  size?: number | string
  className?: string
}

export interface PageDef {
  id: string
  label: string
  order: number
  /** Its shortcut, such as 'Shift+1'. */
  key?: string
  icon?: ComponentType<IconProps>
  /** Lays out the page's visible panes. Default: the panes side by side (PaneRow). */
  Component?: ComponentType<PageProps>
}

export interface PageProps {
  page: PageDef
  /** Every pane of the page in order, with whether it is shown. */
  panes: { def: PaneDef; visible: boolean }[]
}

export interface PaneDef {
  /** The page it belongs to. */
  page: string
  id: string
  label: string
  order: number
  defaultVisible: boolean
  Component: ComponentType
  /** A fixed width in px; without one the pane takes the room that's left. */
  width?: number
}

/** The groups the palette and the ? list show commands under, in this order. A command without one comes last. */
export const COMMAND_GROUPS = ['File', 'Write', 'Insert', 'Proof', 'View'] as const
export type CommandGroup = (typeof COMMAND_GROUPS)[number]

export interface CommandDef {
  id: string
  /** Sentence case, as the palette shows it. */
  label: string
  /** A shortcut such as 'Ctrl+K', 'Shift+1', 'F8' or '?'. */
  keys?: string
  /** More shortcuts for the same command (Alt+Q opens the palette as Ctrl+K does). */
  altKeys?: string[]
  /** The task the command belongs to: the palette and the ? list show it under that heading. */
  group?: CommandGroup
  run: () => void | Promise<void>
  /** When it returns false the command is hidden from the palette and its shortcut does nothing. */
  when?: () => boolean
  /** Why the command can't run now, in a sentence ("Open a document first."). A disabled button for it says this. */
  why?: string
}

export interface SettingsTabDef {
  id: string
  label: string
  order: number
  Component: ComponentType
}

export interface ReadoutValue {
  text: string
  /** 'error' draws it in the off color (ISSUES when any issue is an error). */
  tone?: 'error' | 'warn'
  /** The tooltip, when it should say more than the value (the DOC readout lists every open file). */
  title?: string
}

export interface ReadoutDef {
  id: string
  label: string
  order: number
  /**
   * Whose fact it is. 'write' (the default) is the Write document's: shown on every page except the PDF page, where
   * a PDF is in front and its style, words and issues would be someone else's. 'pdf' is the open PDF's: shown only
   * on the PDF page. 'any' shows on every page.
   */
  scope?: 'write' | 'pdf' | 'any'
  /** A React hook, called while the top bar renders. */
  useValue: () => string | ReadoutValue
  /** Numbers: drawn in Spline Sans Mono. */
  mono?: boolean
  /** Makes the readout a button that does this when clicked. */
  onClick?: () => void
  /** Makes the readout a button that opens this beside it when clicked. */
  Popover?: ComponentType<{ close: () => void }>
  /** What the button does, for its tooltip and its screen-reader name ("Go to the next issue"). */
  action?: string
}

/**
 * A control in the toolbar or the status bar. 'left' items go in the toolbar: from order 40 on they are page tools
 * (Zoom), before that file actions (New, Open, Export). 'right' items go in the status bar: from order 100 on at its far
 * right (the version), before that on its left.
 */
export interface BottomItemDef {
  id: string
  side: 'left' | 'right'
  order: number
  Component: ComponentType
}

export interface RegistryState {
  pages: Record<string, PageDef>
  panes: Record<string, PaneDef>
  commands: Record<string, CommandDef>
  settingsTabs: Record<string, SettingsTabDef>
  readouts: Record<string, ReadoutDef>
  bottomItems: Record<string, BottomItemDef>
}

export const useRegistry = create<RegistryState>(() => ({
  pages: {},
  panes: {},
  commands: {},
  settingsTabs: {},
  readouts: {},
  bottomItems: {}
}))

function put<K extends keyof RegistryState>(kind: K, key: string, def: RegistryState[K][string]): () => void {
  useRegistry.setState((s) => ({ [kind]: { ...s[kind], [key]: def } }) as Partial<RegistryState>)
  return () =>
    useRegistry.setState((s) => {
      if (s[kind][key] !== def) return s
      const next = { ...s[kind] }
      delete next[key]
      return { [kind]: next } as Partial<RegistryState>
    })
}

export const paneKey = (page: string, pane: string): string => `${page}.${pane}`

export const registerPage = (def: PageDef): (() => void) => put('pages', def.id, def)
export const registerPane = (def: PaneDef): (() => void) => put('panes', paneKey(def.page, def.id), def)
export const registerCommand = (def: CommandDef): (() => void) => put('commands', def.id, def)
export const registerSettingsTab = (def: SettingsTabDef): (() => void) => put('settingsTabs', def.id, def)
export const registerReadout = (def: ReadoutDef): (() => void) => put('readouts', def.id, def)
export const registerBottomItem = (def: BottomItemDef): (() => void) => put('bottomItems', def.id, def)

/** Whether a readout belongs in the top bar on this page (see `ReadoutDef.scope`). */
export function readoutShown(r: Pick<ReadoutDef, 'scope'>, page: string): boolean {
  if (r.scope === 'any') return true
  return (r.scope === 'pdf') === (page === 'pdf')
}

/** Entries by `order`, then id. */
export function ordered<T extends { id: string; order: number }>(rec: Record<string, T>): T[] {
  return Object.values(rec).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
}

export function panesOf(pageId: string, panes: Record<string, PaneDef> = useRegistry.getState().panes): PaneDef[] {
  return ordered(panes).filter((p) => p.page === pageId)
}

/** Every shortcut of a command, the main one first. */
export function allKeys(c: Pick<CommandDef, 'keys' | 'altKeys'>): string[] {
  return [...(c.keys ? [c.keys] : []), ...(c.altKeys ?? [])]
}

/** The shortcuts as shown: "Ctrl+K or Alt+Q". Empty when the command has none. */
export function keysText(c: Pick<CommandDef, 'keys' | 'altKeys'>): string {
  return allKeys(c).join(' or ')
}

export function commandAvailable(c: CommandDef): boolean {
  try {
    return c.when ? c.when() : true
  } catch {
    return false
  }
}

/** Runs a command by id. Returns false when there's no such command or it isn't available now. */
export function runCommand(id: string): boolean {
  const c = useRegistry.getState().commands[id]
  if (!c || !commandAvailable(c)) return false
  Promise.resolve()
    .then(c.run)
    .catch((e: unknown) => notify('error', `${c.label} didn't finish: ${e instanceof Error ? e.message : String(e)}`))
  return true
}
