// The shipped example kit through the real engine: every document type, made from plain answers, passes preflight
// with no errors; an unanswered form can't pass; Start from keeps the kit and raises no kit error (docs/spec/kits.md).
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assemble, checkKit, startFrom } from '@shared/kits'
import type { Answers, Kit, KitType } from '@shared/kits'
import { parseTg } from '@shared/tg/parse'
import { getMeta } from '@shared/tg/model'
import { preflightSource } from '@shared/preflight/source'
import { readKitFolder } from '../../../src/main/kits'

const FILES = await readKitFolder(join(__dirname, '../../../resources/kits/example'))
const VALUES = { title: 'Route Clearance', date: '19 October 2026', author: 'Alex' }

function realKit(): Kit {
  const { kit, problems } = checkKit(FILES)
  if (!kit) throw new Error(`The example kit is refused: ${JSON.stringify(problems)}`)
  return kit
}

function answersFor(kit: Kit, type: KitType): Answers {
  const out: Answers = {}
  for (const p of type.parts) {
    if (p.kind === 'line') out[p.id] = 'Route Clearance'
    else if (p.kind === 'text') out[p.id] = 'Members clear the route before the convoy moves and report each checkpoint.'
    else if (p.kind === 'paragraphs') out[p.id] = ['The team leader briefs the route and the checkpoints.', 'Members move in file and report each checkpoint on the net.']
    else out[p.id] = (p.list ? kit.lists[p.list]?.[0] : undefined) ?? 'Squad Leader'
  }
  return out
}

const errorsOf = (text: string) => preflightSource(parseTg(text)).issues.filter((i) => i.severity === 'error')

describe('the example kit', () => {
  it('loads with no problems', () => {
    expect(checkKit(FILES).problems).toEqual([])
    expect(realKit().types.map((t) => t.id).sort()).toEqual(['drill', 'mfr', 'opord', 'qg', 'sop', 'storyboard', 'tg', 'warno'])
  })

  for (const id of ['tg', 'qg', 'sop', 'drill', 'mfr', 'opord', 'warno', 'storyboard']) {
    it(`makes a ${id} that passes preflight with 0 errors`, () => {
      const kit = realKit()
      const type = kit.types.find((t) => t.id === id)!
      const text = assemble(kit, id, answersFor(kit, type), VALUES)
      expect(text).toContain(`kit: example/${id}`)
      expect(errorsOf(text).map((i) => `${i.code}: ${i.message}`)).toEqual([])
    })

    it(`refuses a ${id} with its questions unanswered`, () => {
      const kit = realKit()
      expect(errorsOf(assemble(kit, id, {}, VALUES)).some((i) => i.code === 'kit-unanswered')).toBe(true)
    })
  }

  it('Start from keeps the kit and raises no kit error', () => {
    const kit = realKit()
    let copies = 0
    for (const type of kit.types) {
      for (const file of type.examples) {
        const text = startFrom(kit, type.id, file)
        expect(text).toContain(`kit: example/${type.id}`)
        expect(errorsOf(text).filter((i) => i.code.startsWith('kit-') || i.code === 'prohibited-word').map((i) => `${file}: ${i.code}: ${i.message}`)).toEqual([])
        copies++
      }
    }
    expect(copies).toBeGreaterThan(0)
  })

  it('Start from gives every copy the style of its type\'s template: training-guide for TG, QG and battle drill, memo for MFR and SOP, opord and paper for the orders and the storyboard', () => {
    const kit = realKit()
    const want: Record<string, string> = { tg: 'training-guide', qg: 'training-guide', drill: 'training-guide', mfr: 'memo', sop: 'memo', opord: 'opord', warno: 'opord', storyboard: 'paper' }
    const seen: string[] = []
    for (const type of kit.types.filter((t) => want[t.id])) {
      for (const file of type.examples) {
        const meta = parseTg(startFrom(kit, type.id, file))
        expect(getMeta(meta, 'style'), file).toBe(want[type.id])
        seen.push(file)
      }
    }
    // One example per type, eight in all.
    expect(new Set(seen).size).toBe(8)
  })
})
