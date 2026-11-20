// What the command palette lists for a query: commands under their group, recent files, and "go to" targets in the
// open document. Pure, so it can be tested without a window.
import type { Settings } from '@shared/api'
import type { PressDoc } from '@shared/tg/model'
import { COMMAND_GROUPS, type CommandDef } from './registry'
import { gotoTargets, type GotoTarget } from './goto'

export type PaletteRow =
  | { kind: 'command'; key: string; section: string; command: CommandDef }
  | { kind: 'file'; key: string; section: string; path: string; name: string; folder: string }
  | { kind: 'goto'; key: string; section: string; target: GotoTarget }

/** How many recent files the palette lists when nothing is typed. */
export const RECENT_SHOWN = 5

const OTHER = 'Other'

const baseName = (p: string): string => p.split(/[\\/]/).pop() || p
const folderOf = (p: string): string => p.slice(0, Math.max(0, p.length - baseName(p).length)).replace(/[\\/]$/, '')

/** Commands whose label has every word of the query, by group (in the registry's order) and then by label. */
export function filterCommands(commands: CommandDef[], query: string): CommandDef[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const rank = (c: CommandDef): number => (c.group ? COMMAND_GROUPS.indexOf(c.group) : COMMAND_GROUPS.length)
  return commands
    .filter((c) => {
      const label = c.label.toLowerCase()
      return words.every((w) => label.includes(w))
    })
    .sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label))
}

export interface PaletteInput {
  query: string
  /** The commands that can run now. */
  commands: CommandDef[]
  recent: Settings['recent']
  /** The focused document, or null. */
  doc: PressDoc | null
}

/**
 * The rows, in the order they show. With nothing typed: the latest recent files, then every command. Typed: the
 * labels it names (3-12, Table 2-1), then matching commands, recent files, and headings. Enter runs the first row,
 * so a label goes there at once and a heading never outranks a command.
 */
export function paletteRows({ query, commands, recent, doc }: PaletteInput): PaletteRow[] {
  const q = query.trim()
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const rows: PaletteRow[] = []
  const goto = doc && q ? gotoTargets(doc, q) : { labels: [], headings: [] }
  const files = recent
    .filter((r) => r.kind === 'doc' && words.every((w) => r.path.toLowerCase().includes(w)))
    .slice(0, q ? 8 : RECENT_SHOWN)
  const fileRows = (): void => {
    for (const r of files) rows.push({ kind: 'file', key: `file:${r.path}`, section: 'Recent files', path: r.path, name: baseName(r.path), folder: folderOf(r.path) })
  }
  const gotoRows = (list: GotoTarget[], section: string): void => {
    for (const t of list) rows.push({ kind: 'goto', key: `goto:${section}:${t.id}`, section, target: t })
  }

  gotoRows(goto.labels, 'Go to')
  if (!q) fileRows()
  for (const c of filterCommands(commands, q)) rows.push({ kind: 'command', key: `cmd:${c.id}`, section: c.group ?? OTHER, command: c })
  if (q) fileRows()
  gotoRows(goto.headings, 'Headings')
  return rows
}
