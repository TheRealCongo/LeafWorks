import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { parseTg } from '../../../src/shared/tg/parse'
import { RECENT_SHOWN, filterCommands, paletteRows } from '../../../src/renderer/ui/paletteRows'
import { shortcutGroups } from '../../../src/renderer/ui/ShortcutsDialog'
import { COMMAND_GROUPS, type CommandDef } from '../../../src/renderer/ui/registry'

const doc = parseTg(readFileSync(join(__dirname, '../../fixtures/studio-guide/ClipWorks User Guide.md'), 'utf8'))
const cmd = (id: string, label: string, group?: CommandDef['group'], keys?: string): CommandDef => ({ id, label, group, keys, run: () => {} })
const commands = [
  cmd('view.zoomIn', 'Zoom in', 'View', 'Ctrl+='),
  cmd('file.save', 'Save', 'File', 'Ctrl+S'),
  cmd('edit.find', 'Find', 'Write', 'Ctrl+F'),
  cmd('file.open', 'Open a document', 'File', 'Ctrl+O'),
  cmd('later.thing', 'Something later'),
  cmd('issues.next', 'Go to the next issue', 'Proof', 'F8')
]
const recent = Array.from({ length: 8 }, (_, i) => ({ path: `C:\\Docs\\Guide ${i}.md`, kind: 'doc' as const, openedAt: '' }))

describe('the palette rows', () => {
  it('lists commands under their groups in the registry order, then label order, with ungrouped ones last', () => {
    const rows = paletteRows({ query: '', commands, recent: [], doc: null })
    expect(rows.map((r) => r.section)).toEqual(['File', 'File', 'Write', 'Proof', 'View', 'Other'])
    expect(rows.filter((r) => r.section === 'File').map((r) => (r.kind === 'command' ? r.command.label : ''))).toEqual(['Open a document', 'Save'])
    expect(COMMAND_GROUPS).toEqual(['File', 'Write', 'Insert', 'Proof', 'View'])
  })

  it('filters by every word of the label', () => {
    expect(filterCommands(commands, 'go next').map((c) => c.id)).toEqual(['issues.next'])
    expect(filterCommands(commands, 'ZOOM').map((c) => c.id)).toEqual(['view.zoomIn'])
    expect(filterCommands(commands, 'nothing like this')).toEqual([])
  })

  it('offers the latest recent files first when nothing is typed', () => {
    const rows = paletteRows({ query: '', commands, recent, doc: null })
    const files = rows.filter((r) => r.kind === 'file')
    expect(files).toHaveLength(RECENT_SHOWN)
    expect(rows[0].kind).toBe('file')
    expect(files[0]).toMatchObject({ section: 'Recent files', name: 'Guide 0.md', folder: 'C:\\Docs' })
  })

  it('goes to a label at once: it is the first row, so Enter goes there', () => {
    const rows = paletteRows({ query: '5-12', commands, recent, doc })
    expect(rows[0]).toMatchObject({ kind: 'goto', section: 'Go to' })
    expect(rows.filter((r) => r.kind === 'command')).toEqual([])
  })

  it('puts a command before a heading with the same words, and recent files before headings', () => {
    const rows = paletteRows({ query: 'save', commands, recent: [{ path: 'C:\\Docs\\Save me.md', kind: 'doc', openedAt: '' }], doc })
    const kinds = rows.map((r) => r.kind)
    expect(kinds[0]).toBe('command')
    expect(kinds.indexOf('file')).toBeGreaterThan(kinds.indexOf('command'))
    const h = rows.findIndex((r) => r.kind === 'goto')
    if (h >= 0) expect(h).toBeGreaterThan(kinds.indexOf('file'))
  })

  it('finds a heading by its words when no command has them', () => {
    const rows = paletteRows({ query: 'install', commands, recent: [], doc })
    expect(rows.every((r) => r.kind === 'goto' && r.section === 'Headings')).toBe(true)
    expect(rows.length).toBeGreaterThan(0)
  })

  it('lists no PDFs among the files, and no go-to without an open document', () => {
    const rows = paletteRows({ query: '5-12', commands, recent: [{ path: 'C:\\Docs\\5-12.pdf', kind: 'pdf', openedAt: '' }], doc: null })
    expect(rows).toEqual([])
  })
})

describe('the ? list', () => {
  it('is built from the registry: every command with a key, by group, with the other keys', () => {
    const withAlt: CommandDef[] = [...commands, { ...cmd('palette.open', 'Command palette', 'View', 'Ctrl+K'), altKeys: ['Alt+Q'] }, cmd('lone', 'No key', 'File')]
    const g = shortcutGroups(withAlt)
    expect(g.map((x) => x.group)).toEqual(['File', 'Write', 'Proof', 'View'])
    const listed = g.flatMap((x) => x.commands.map((c) => c.id)).sort()
    expect(listed).toEqual(withAlt.filter((c) => c.keys).map((c) => c.id).sort())
    expect(g[3].commands.map((c) => c.id)).toContain('palette.open')
  })
})
