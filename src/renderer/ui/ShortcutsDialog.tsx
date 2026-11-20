import { useMemo } from 'react'
import { create } from 'zustand'
import { Modal } from './dialogs'
import { COMMAND_GROUPS, allKeys, keysText, useRegistry, type CommandDef } from './registry'

const useShortcuts = create<{ open: boolean }>(() => ({ open: false }))

export function openShortcuts(): void {
  useShortcuts.setState({ open: true })
}

/** The commands that have a shortcut, under their group (the groups in the registry's order, then the rest), by label. */
export function shortcutGroups(commands: CommandDef[]): { group: string; commands: CommandDef[] }[] {
  const keyed = commands.filter((c) => allKeys(c).length)
  const names = [...COMMAND_GROUPS, 'Other']
  return names
    .map((group) => ({
      group,
      commands: keyed.filter((c) => (c.group ?? 'Other') === group).sort((a, b) => a.label.localeCompare(b.label))
    }))
    .filter((g) => g.commands.length)
}

/** Every command that has a shortcut, by group (the ? key). It is built from the registry, so a new command shows up here. */
export function ShortcutsDialog(): JSX.Element | null {
  const open = useShortcuts((s) => s.open)
  const rec = useRegistry((s) => s.commands)
  const groups = useMemo(() => shortcutGroups(Object.values(rec)), [rec])
  if (!open) return null
  return (
    <Modal title="Shortcuts" onClose={() => useShortcuts.setState({ open: false })}>
      <table className="shortcuts">
        {groups.map((g) => (
          <tbody key={g.group} data-shortcut-group={g.group}>
            <tr className="group">
              <th colSpan={2} scope="colgroup">
                {g.group}
              </th>
            </tr>
            {g.commands.map((c) => (
              <tr key={c.id} data-shortcut={c.id}>
                <td>{c.label}</td>
                <td>
                  <span className="kbd">{keysText(c)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </Modal>
  )
}
