// The publication styles end to end: every finished example of the example kit is copied the way Start from copies it
// (so it names the style of its document type), exported through the command line, and the export must pass its own
// checks with no error. The same document with the style named on the command line comes out the same length.
// PRESS_EXPORT_OUT keeps a copy of each PDF for a person to look at.
import { spawnSync } from 'child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { expect, test } from '@playwright/test'
import { checkKit, startFrom } from '../../src/shared/kits'
import type { Kit } from '../../src/shared/kits'
import { ROOT } from './docs'
import { tmpDir } from './helpers'

// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string

const KIT_DIR = join(ROOT, 'resources/kits/example')

/** The kit's .md and .json files by path relative to its folder, as main reads them. */
function kitFiles(dir: string, base = dir, out: Record<string, string> = {}): Record<string, string> {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) kitFiles(full, base, out)
    else if (/\.(md|json)$/i.test(name)) out[full.slice(base.length + 1).replace(/\\/g, '/')] = readFileSync(full, 'utf8')
  }
  return out
}

function realKit(): Kit {
  const { kit, problems } = checkKit(kitFiles(KIT_DIR))
  if (!kit) throw new Error(`The example kit is refused: ${JSON.stringify(problems)}`)
  return kit
}

/** The style each type's template names, which Start from gives a copy of its example. */
const STYLE: Record<string, string> = {
  tg: 'training-guide',
  qg: 'training-guide',
  drill: 'training-guide',
  mfr: 'memo',
  sop: 'memo',
  opord: 'opord',
  warno: 'opord',
  storyboard: 'paper'
}

function leafworks(args: string[], userData: string): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(electronPath, [ROOT, ...args, `--user-data-dir=${userData}`], { encoding: 'utf8', windowsHide: true, timeout: 180_000 })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

const kit = realKit()

test('the kit has one finished example per type, and every type has a style to go with it', () => {
  expect(kit.types.map((t) => t.examples.length)).toEqual(kit.types.map(() => 1))
  for (const t of kit.types) expect(STYLE[t.id], t.id).toBeDefined()
})

for (const type of kit.types) {
  const file = type.examples[0]
  const name = file.replace(/^examples\//, '')
  test(`${name.replace(/\.md$/, '')} exports in its style with no error`, () => {
    test.setTimeout(240_000)
    const styleId = STYLE[type.id]
    const text = startFrom(kit, type.id, file)
    expect(text).toMatch(new RegExp(`^style: ${styleId}$`, 'm'))

    const dir = tmpDir('leafworks-kit-')
    const doc = join(dir, name)
    writeFileSync(doc, text)
    const userData = tmpDir('leafworks-kit-ud-')
    const out = join(dir, name.replace(/\.md$/, '.pdf'))
    const exp = leafworks(['export', doc, '-o', out, '--json'], userData)
    expect(exp.status, exp.stdout + exp.stderr).toBe(0)
    const result = JSON.parse(exp.stdout)
    expect(result).toMatchObject({ ok: true, path: out, errors: 0 })
    expect(existsSync(out)).toBe(true)

    const flagged = join(dir, 'flag.pdf')
    const again = leafworks(['export', doc, '--style', styleId, '-o', flagged, '--json'], userData)
    expect(again.status, again.stdout + again.stderr).toBe(0)
    expect(JSON.parse(again.stdout).pages).toBe(result.pages)

    const keep = process.env.PRESS_EXPORT_OUT
    if (keep) {
      mkdirSync(keep, { recursive: true })
      copyFileSync(out, join(keep, name.replace(/\.md$/, '.pdf')))
    }
    test.info().annotations.push({ type: 'export', description: `${styleId}: ${result.pages} pages` })
  })
}
