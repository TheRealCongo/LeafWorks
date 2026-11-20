import { describe, expect, it } from 'vitest'
import { carryIds } from '@shared/tg/carryIds'
import { parseTg } from '@shared/tg/parse'
import { GUIDE_PATH, read } from '../helpers'

describe('carryIds', () => {
  it('keeps every id when the text is the same', () => {
    const src = read(GUIDE_PATH)
    const a = parseTg(src)
    const b = carryIds(a, parseTg(src))
    expect(b.blocks.map((x) => x.id)).toEqual(a.blocks.map((x) => x.id))
  })

  it('keeps ids around an inserted paragraph and gives the new one its own', () => {
    const a = parseTg('# Preface\n\nOne.\n\nTwo.\n')
    const b = carryIds(a, parseTg('# Preface\n\nOne.\n\nNew.\n\nTwo.\n'))
    expect(b.blocks[0].id).toBe(a.blocks[0].id)
    expect(b.blocks[1].id).toBe(a.blocks[1].id)
    expect(b.blocks[3].id).toBe(a.blocks[2].id)
    expect(a.blocks.map((x) => x.id)).not.toContain(b.blocks[2].id)
  })

  it('never reuses an id for repeated text, and keeps document order', () => {
    const a = parseTg('Same.\n\nSame.\n')
    const b = carryIds(a, parseTg('Same.\n\nSame.\n\nSame.\n'))
    expect(new Set(b.blocks.map((x) => x.id)).size).toBe(3)
    expect(b.blocks[0].id).toBe(a.blocks[0].id)
    expect(b.blocks[1].id).toBe(a.blocks[1].id)
  })
})
