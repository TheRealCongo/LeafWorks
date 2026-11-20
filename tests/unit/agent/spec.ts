// What docs/spec/agent-tools.md says about the tools, read from the file so the spec stays the source for the tests.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const SPEC_PATH = join(__dirname, '../../../docs/spec/agent-tools.md')

/** The spec with LF line endings, whatever the checkout used. */
export const specText = (): string => readFileSync(SPEC_PATH, 'utf8').replace(/\r\n/g, '\n')

export interface SpecArg {
  name: string
  optional: boolean
}

export interface SpecTool {
  name: string
  group: string
  args: SpecArg[]
}

/** The cells of a Markdown table row. A pipe written \| belongs to the cell. */
const cells = (line: string): string[] =>
  line
    .split(/(?<!\\)\|/)
    .slice(1, -1)
    .map((c) => c.trim())

/** The argument names in an Arguments cell: each backticked name, `?` marking an optional one. */
function argsOf(cell: string): SpecArg[] {
  const out: SpecArg[] = []
  for (const m of cell.replace(/\([^)]*\)/g, '').matchAll(/`([^`]+)`/g)) {
    const a = /^([a-z_]+)(\?)?/.exec(m[1])
    if (a) out.push({ name: a[1], optional: a[2] === '?' })
  }
  return out
}

const SECTION_GROUPS: [string, string][] = [
  ['Read tools', 'read'],
  ['Write tools', 'write'],
  ['Review tools', 'review'],
  ['PDF tools', '']
]

/** Every tool in the spec's four tool tables, in order, with its group and arguments. */
export function specTools(): SpecTool[] {
  const out: SpecTool[] = []
  let group: string | null = null
  for (const line of specText().split('\n')) {
    if (line.startsWith('## ')) {
      const section = SECTION_GROUPS.find(([title]) => line.slice(3).startsWith(title))
      group = section ? section[1] : null
      continue
    }
    if (group === null || !line.startsWith('|')) continue
    const row = cells(line)
    const name = /^`([a-z_]+)`$/.exec(row[0])?.[1]
    if (!name) continue
    // The PDF table has a Group column; the others take the group from their heading.
    const pdf = group === ''
    out.push({ name, group: pdf ? row[1] : group, args: argsOf(row[pdf ? 2 : 1]) })
  }
  return out
}

/** The `instructions` string: the block quote under "Instructions." joined into one line. */
export function specInstructions(): string {
  const lines = specText().split('\n')
  const start = lines.findIndex((l) => l.startsWith('- **Instructions.**'))
  const quote: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('>')) quote.push(line.replace(/^>\s?/, ''))
    else if (quote.length) break
  }
  return quote.join(' ')
}
