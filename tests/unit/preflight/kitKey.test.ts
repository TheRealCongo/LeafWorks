import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { preflightSource } from '@shared/preflight/source'

// A guided document always carries `kit: <kit>/<type>`. The kit line is an id, not text a reader sees, so it must never
// raise a word-list error (docs/spec/kits.md), even when the id matches a word on the list.
const doc = (meta: string): string => `---\ntitle: Order\n${meta}---\n\n# Chapter 1 - Order\n\n1-1. Members move to the start point.\n`

describe('the kit front-matter key', () => {
  it('is not read by the word lists', () => {
    const issues = preflightSource(parseTg(doc('kit: DaVinci/tg\n'))).issues.filter((i) => i.code === 'prohibited-word')
    expect(issues).toEqual([])
  })

  it('leaves the word lists reading every other key', () => {
    const issues = preflightSource(parseTg(doc('subtitle: DaVinci drills\n'))).issues.filter((i) => i.code === 'prohibited-word')
    expect(issues.length).toBeGreaterThan(0)
  })
})
