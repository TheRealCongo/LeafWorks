import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import type { PressDoc } from '@shared/tg/model'
import { preflightSource } from '@shared/preflight/source'
import { RULES, captionEmpty, figureAlt, linkBareUrl, type IssueCode, type Severity } from '@shared/preflight/rules'
import { PAPER_STYLE } from '@shared/styles/manifest'
import { TG, guideText, read } from './helpers'
import { join } from 'node:path'

const HEAD = '# Chapter 1 - Pets\n<!-- header: Pets -->\n\n'
const doc = (body: string): PressDoc => parseTg(HEAD + body)
const run = (d: PressDoc, opts: Parameters<typeof preflightSource>[1] = {}, code?: IssueCode) =>
  preflightSource(d, { style: PAPER_STYLE, ...opts }).issues.filter((i) => !code || i.code === code)

describe('figure-alt', () => {
  const two = doc('1-1. One.\n\n![Figure 1-1. A cat.](a.png)\n\n![Figure 1-2. A dog.](figures/b.png){width=50}\n')

  it('is in the rule list, last but two', () => {
    expect(RULES.slice(-3).map((r) => r.code)).toEqual(['figure-alt', 'caption-empty', 'link-bare-url'])
    expect(RULES.slice(-3).map((r) => r.rule)).toEqual([figureAlt, captionEmpty, linkBareUrl])
  })

  it('fails a figure with no alt text in the sidecar, and says which', () => {
    const issues = run(two, { alt: {} }, 'figure-alt')
    expect(issues.map((i) => [i.severity, i.message])).toEqual([
      ['warning', "Figure 1-1 (a.png) has no alt text. Describe the picture in the Inspector, so a reader who can't see it knows what it shows."],
      ['warning', "Figure 1-2 (figures/b.png) has no alt text. Describe the picture in the Inspector, so a reader who can't see it knows what it shows."]
    ])
    expect(issues[0].at).toMatchObject({ id: two.blocks[2].id, label: 'Figure 1-1' })
  })

  it('passes figures that have alt text', () => {
    expect(run(two, { alt: { 'a.png': 'A grey cat on a mat.', 'figures/b.png': 'A dog at a door.' } }, 'figure-alt')).toEqual([])
  })

  it('names only the figure that lacks it', () => {
    const issues = run(two, { alt: { 'a.png': 'A grey cat on a mat.' } }, 'figure-alt')
    expect(issues.map((i) => i.at.id)).toEqual([two.blocks[3].id])
  })

  it('counts a blank alt text, and one kept under another path, as none', () => {
    expect(run(two, { alt: { 'a.png': '   ', 'figures/b.png': '' } }, 'figure-alt')).toHaveLength(2)
    expect(run(two, { alt: { './a.png': 'A cat', 'b.png': 'A dog' } }, 'figure-alt')).toHaveLength(2)
  })

  it('does not read a path as a property of the map', () => {
    const d = doc('1-1. One.\n\n![Figure 1-1. Odd.](constructor)\n')
    expect(run(d, { alt: {} }, 'figure-alt')).toHaveLength(1)
  })

  it('names a figure with no number by its path', () => {
    const d = doc('1-1. One.\n\n![A cat with no number.](cat.png)\n')
    expect(run(d, { alt: {} }, 'figure-alt')[0].message).toBe("The figure cat.png (cat.png) has no alt text. Describe the picture in the Inspector, so a reader who can't see it knows what it shows.")
  })

  it('does not run when the alt texts are not known, so a document checked without its sidecar is not blamed', () => {
    expect(run(two, {}, 'figure-alt')).toEqual([])
  })

  it('is a warning, so it never fails the check', () => {
    const r = preflightSource(two, { style: PAPER_STYLE, alt: {} })
    expect(r.issues.filter((i) => i.code === 'figure-alt').map((i) => i.severity)).toEqual(['warning', 'warning'])
    expect(preflightSource(two, { style: PAPER_STYLE }).warnings).toBe(r.warnings - 2)
  })

  it('finds every figure of the Studio guide when no alt text has been written', () => {
    const guide = parseTg(guideText())
    expect(run(guide, { alt: {} }, 'figure-alt')).toHaveLength(8)
    expect(run(guide, {}, 'figure-alt')).toEqual([])
  })
})

describe('caption-empty', () => {
  it('fails a figure whose caption is only its number', () => {
    const d = doc('1-1. One.\n\n![Figure 1-1.](a.png)\n')
    const issues = run(d, {}, 'caption-empty')
    expect(issues.map((i) => [i.severity, i.message])).toEqual([['warning', 'Figure 1-1 has no caption text. Say what the picture shows.']])
    expect(issues[0].at.id).toBe(d.blocks[2].id)
  })

  it('fails a figure with no caption text and no number', () => {
    const d = doc('1-1. One.\n\n![A cat.](a.png)\n')
    const fig = d.blocks[2]
    if (fig.type !== 'figure') throw new Error('expected a figure')
    fig.caption = { number: null, text: [{ text: '  ' }] }
    expect(run(d, {}, 'caption-empty')[0].message).toBe('The figure a.png has no caption text. Say what the picture shows.')
  })

  it('passes a figure with a caption', () => {
    expect(run(doc('1-1. One.\n\n![Figure 1-1. A cat.](a.png)\n\n![A dog.](b.png)\n'), {}, 'caption-empty')).toEqual([])
  })

  it('leaves tables alone', () => {
    expect(run(doc('1-1. One.\n\n| a |\n| - |\n| 1 |\n'), {}, 'caption-empty')).toEqual([])
  })

  it('finds none in the Studio guide', () => {
    expect(run(parseTg(guideText()), {}, 'caption-empty')).toEqual([])
  })
})

describe('link-bare-url', () => {
  const bare = (body: string): ReturnType<typeof run> => run(doc(body), {}, 'link-bare-url')

  it('fails a link whose text is its address', () => {
    const issues = bare('1-1. See [https://example.com/guide](https://example.com/guide) now.\n')
    expect(issues.map((i) => [i.severity, i.message])).toEqual([
      ['warning', 'The link text "https://example.com/guide" is the address itself. Say where the link goes instead, for example "the project site".']
    ])
    expect(issues[0].at.label).toBe('1-1')
  })

  it('sees through the scheme, a closing slash and case', () => {
    expect(bare('1-1. [example.com](https://example.com/) and [HTTPS://EXAMPLE.COM/A](https://example.com/a).\n')).toHaveLength(2)
  })

  it('passes a link with words, a different address, and an address written as plain text', () => {
    expect(bare('1-1. See [the guide](https://example.com/guide), [https://example.com/a](https://example.com/b) and https://example.com/c.\n')).toEqual([])
  })

  it('looks in bands, subheads, notes, bullets, tables and figure captions', () => {
    const l = '[https://a.com](https://a.com)'
    const issues = bare(`## Section I - ${l}\n\n### ${l}\n\n> A note ${l}.\n\n- A bullet ${l}.\n\n| Head |\n| --- |\n| ${l} |\nTable: Table 1-1. See ${l}.\n\n![Figure 1-1. See ${l}.](a.png)\n`)
    // The table has the address in a cell and in its caption: one issue for the block.
    expect(issues).toHaveLength(6)
  })

  it('reports one address once for each block', () => {
    expect(bare('1-1. [https://a.com](https://a.com) and again [https://a.com](https://a.com).\n\n1-2. [https://a.com](https://a.com).\n')).toHaveLength(2)
  })

  it('joins a link split by marks', () => {
    const d = doc('1-1. Placeholder.\n')
    const p = d.blocks[1]
    if (p.type !== 'para') throw new Error('expected a paragraph')
    p.text = [{ text: 'https://', href: 'https://x.com' }, { text: 'x.com', marks: ['bold'], href: 'https://x.com' }, { text: ' and ' }, { text: 'a different one', href: 'https://y.com' }]
    const issues = run(d, {}, 'link-bare-url')
    expect(issues).toHaveLength(1)
    expect(issues[0].message).toContain('"https://x.com"')
  })

  it('finds none in the Studio guide, nor in the small fixtures', () => {
    expect(run(parseTg(guideText()), {}, 'link-bare-url')).toEqual([])
    expect(run(parseTg(read(join(TG, 'inline.md'))), {}, 'link-bare-url')).toEqual([])
  })
})

describe('severities', () => {
  it('has info, which is neither an error nor a warning', () => {
    const levels: Severity[] = ['error', 'warning', 'info']
    expect(levels).toHaveLength(3)
    const r = preflightSource(doc('1-1. One.\n'), { style: PAPER_STYLE })
    expect(r.issues.filter((i) => i.severity === 'info')).toEqual([])
  })
})
