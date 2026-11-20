// Two parts of Press registering the same command, settings tab, bottom-bar item, readout or page would silently replace
// each other (the registry keeps the last). This scans the interface's source so a merge of two features cannot do it.
import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '../../src/renderer')
const files: string[] = []
const walk = (dir: string): void => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const f = join(dir, e.name)
    if (e.isDirectory()) walk(f)
    else if (/\.(ts|tsx)$/.test(e.name)) files.push(f)
  }
}
walk(ROOT)

function ids(kind: string): string[] {
  const re = new RegExp(`${kind}\\(\\s*\\{\\s*id:\\s*'([^']+)'`, 'g')
  return files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(re)].map((m) => m[1]))
}

describe('registrations are made once', () => {
  for (const kind of ['registerCommand', 'registerSettingsTab', 'registerBottomItem', 'registerReadout', 'registerPage']) {
    it(`${kind} has no id twice`, () => {
      const all = ids(kind)
      expect(all.length).toBeGreaterThan(0)
      expect(all.filter((id, i) => all.indexOf(id) !== i)).toEqual([])
    })
  }
})
