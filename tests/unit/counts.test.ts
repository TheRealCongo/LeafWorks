import { describe, expect, it } from 'vitest'
import { docCounts, wordsIn } from '../../src/shared/counts'
import { parseTg } from '../../src/shared/tg/parse'

const SRC = `---
title: Counting
---

# Chapter 1 - Start

## Section I - First

1-1. **Lead.** One two three.

1-2. Four five.

Table 1-1. Things

| Name | Count |
| --- | --- |
| Apples | 3 |

- a bullet here
`

describe('counts', () => {
  it('counts runs of non-space characters', () => {
    expect(wordsIn('')).toBe(0)
    expect(wordsIn('  one   two\tthree\nfour ')).toBe(4)
  })

  it('counts the words, characters, numbered paragraphs, tables and figures a reader sees', () => {
    const doc = parseTg(SRC)
    const c = docCounts(doc)
    expect(c.paragraphs).toBe(2)
    expect(c.tables).toBe(doc.blocks.filter((b) => b.type === 'table').length)
    expect(c.figures).toBe(0)
    // Labels such as 1-1 are not typed text, so they are not counted.
    expect(c.words).toBeGreaterThan(10)
    expect(c.characters).toBeGreaterThan(c.words)
  })

  it('counts nothing in an empty document', () => {
    expect(docCounts(parseTg(''))).toEqual({ words: 0, characters: 0, paragraphs: 0, tables: 0, figures: 0 })
  })
})
