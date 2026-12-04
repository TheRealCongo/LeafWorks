import { describe, expect, it } from 'vitest'
import { REFUSED_TEXT, SAVE_SUGGEST_TEXT, gate, refusalText, type GateResult } from '@shared/agent/gate'
import { TOOLS, TOOL_BY_NAME, type ToolDef } from '@shared/agent/tools'
import type { AgentMode } from '@shared/api'

const MODES: AgentMode[] = ['off', 'suggest', 'edit']
const tool = (name: string): ToolDef => TOOL_BY_NAME.get(name)!

/** A tool of a group that is not one of the three exceptions. */
const ofGroup = (group: ToolDef['group']): ToolDef => ({
  name: `sample_${group}`,
  title: 'Sample',
  description: 'A sample.',
  inputSchema: { type: 'object', properties: {} },
  group
})

/** The spec's table: [Off, Suggest, Edit] for each group. */
const TABLE: Record<ToolDef['group'], GateResult[]> = {
  read: ['run', 'run', 'run'],
  'pdf-read': ['run', 'run', 'run'],
  review: ['refuse', 'run', 'run'],
  write: ['refuse', 'suggest', 'run'],
  'pdf-write': ['refuse', 'run', 'run']
}

describe('gate', () => {
  it('follows the Agents table for every mode and group', () => {
    for (const [group, row] of Object.entries(TABLE)) {
      MODES.forEach((mode, i) => {
        expect(gate(mode, ofGroup(group as ToolDef['group'])), `${group} in ${mode}`).toBe(row[i])
      })
    }
  })

  it('lets read and pdf-read tools run in every mode', () => {
    for (const t of TOOLS.filter((x) => x.group === 'read' || x.group === 'pdf-read')) {
      for (const mode of MODES) expect(gate(mode, t), `${t.name} in ${mode}`).toBe('run')
    }
  })

  it('refuses review tools only when Agents is Off, suggest_edit included', () => {
    for (const name of ['add_comment', 'reply', 'resolve_thread', 'suggest_edit']) {
      expect(gate('off', tool(name))).toBe('refuse')
      expect(gate('suggest', tool(name))).toBe('run')
      expect(gate('edit', tool(name))).toBe('run')
    }
  })

  it('turns write tools into suggestions in Suggest mode, and applies them in Edit mode', () => {
    const plain = TOOLS.filter((t) => t.group === 'write' && !['create_document', 'export_pdf', 'save'].includes(t.name))
    expect(plain.map((t) => t.name)).toEqual([
      'insert_markdown',
      'replace_blocks',
      'replace_text',
      'delete_blocks',
      'move_blocks',
      'set_meta',
      'insert_figure',
      'insert_table',
      'renumber',
      'decide_changes'
    ])
    for (const t of plain) {
      expect(gate('off', t), t.name).toBe('refuse')
      expect(gate('suggest', t), t.name).toBe('suggest')
      expect(gate('edit', t), t.name).toBe('run')
    }
  })

  it('lets the pdf-write tools run in Suggest and Edit mode because they only create new files', () => {
    for (const t of TOOLS.filter((x) => x.group === 'pdf-write')) {
      expect(gate('off', t), t.name).toBe('refuse')
      expect(gate('suggest', t), t.name).toBe('run')
      expect(gate('edit', t), t.name).toBe('run')
    }
  })

  it('has create_document and export_pdf follow the pdf-write row, though they are write tools', () => {
    for (const name of ['create_document', 'export_pdf']) {
      expect(tool(name).group).toBe('write')
      expect(MODES.map((m) => gate(m, tool(name))), name).toEqual(TABLE['pdf-write'])
    }
  })

  it('refuses save in Suggest mode as well as Off, and runs it in Edit mode', () => {
    expect(tool('save').group).toBe('write')
    expect(MODES.map((m) => gate(m, tool('save')))).toEqual(['refuse', 'refuse', 'run'])
  })

  it('never suggests anything but a write tool', () => {
    for (const t of TOOLS) {
      for (const mode of MODES) if (gate(mode, t) === 'suggest') expect(t.group, t.name).toBe('write')
    }
  })

  it('answers all 117 combinations of mode and tool', () => {
    const answers = TOOLS.flatMap((t) => MODES.map((m) => gate(m, t)))
    expect(answers).toHaveLength(117)
    expect(answers.every((a) => a === 'run' || a === 'suggest' || a === 'refuse')).toBe(true)
  })
})

describe('refusal text', () => {
  it('says the Agents switch is Off, word for word', () => {
    expect(REFUSED_TEXT).toBe(
      'Agents are off in LeafWorks (status bar). Ask the user to switch them to Suggest or Edit.'
    )
  })

  it('says the user decides when to save in Suggest mode, word for word', () => {
    expect(SAVE_SUGGEST_TEXT).toBe('In Suggest mode the user decides when to save.')
  })

  it('gives the Off text for every refused call when Agents is Off', () => {
    for (const t of TOOLS.filter((x) => gate('off', x) === 'refuse')) expect(refusalText('off', t), t.name).toBe(REFUSED_TEXT)
    expect(TOOLS.filter((x) => gate('off', x) === 'refuse')).toHaveLength(TOOLS.filter((x) => x.group !== 'read' && x.group !== 'pdf-read').length)
  })

  it('gives the save text for save in Suggest mode', () => {
    expect(refusalText('suggest', tool('save'))).toBe('In Suggest mode the user decides when to save.')
    expect(refusalText('off', tool('save'))).toBe(REFUSED_TEXT)
  })

  it('has no text for a call that is not refused', () => {
    for (const t of TOOLS) {
      for (const mode of MODES) {
        if (gate(mode, t) !== 'refuse') expect(refusalText(mode, t), `${t.name} in ${mode}`).toBeNull()
      }
    }
    expect(refusalText('edit', tool('save'))).toBeNull()
  })
})
