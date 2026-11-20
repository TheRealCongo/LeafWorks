// Ported from RoadWorks tests/unit/main/tmp.ts (2.1.0).
import { mkdtempSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/** A temp folder whose path has spaces and non-ASCII characters, as Windows user folders often do. */
export function tmpRoot(): string {
  const base = mkdtempSync(join(tmpdir(), 'press-test-'))
  const root = join(base, 'LeafWorks', 'Документы')
  mkdirSync(root, { recursive: true })
  return root
}
