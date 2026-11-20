// Speed on the Studio guide (generous limits, as the brief asks): parse + serialize < 100 ms, renumber + refs
// < 50 ms. Each is timed as the best of several runs, so a slow first run (JIT warm-up) doesn't decide it.

import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { renumber } from '@shared/tg/numbering'
import { findRefs, rewriteRefs } from '@shared/tg/refs'
import { insertMarkdown } from '@shared/ops/docOps'
import { guideText } from '../helpers'

function best(fn: () => void, runs = 7): number {
  let min = Infinity
  for (let k = 0; k < runs; k++) {
    const t = performance.now()
    fn()
    min = Math.min(min, performance.now() - t)
  }
  return min
}

describe('speed on the Studio guide', () => {
  const src = guideText()
  const doc = parseTg(src)
  const edited = insertMarkdown(doc, { label: '1-23' }, 'before', '0-0. **New.** Text.').doc

  it('parse + serialize under 100 ms', () => {
    const ms = best(() => serializeTg(parseTg(src)))
    console.log(`parse + serialize: ${ms.toFixed(1)} ms`)
    expect(ms).toBeLessThan(100)
  })

  it('serialize after an edit (patched blocks) under 100 ms', () => {
    const ms = best(() => serializeTg(edited))
    console.log(`serialize after insert: ${ms.toFixed(1)} ms`)
    expect(ms).toBeLessThan(100)
  })

  it('renumber + refs under 50 ms', () => {
    const ms = best(() => {
      const r = renumber(doc)
      rewriteRefs(r.doc, r.map)
      findRefs(r.doc)
    })
    console.log(`renumber + rewriteRefs + findRefs: ${ms.toFixed(1)} ms`)
    expect(ms).toBeLessThan(50)
  })
})
