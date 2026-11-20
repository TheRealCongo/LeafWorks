// Parser parity with build_guide.py's parse() (tg-markdown.md, Parity test). The expected JSON is written by
// tools/dump_blocks.py; `npm run test:oracles` regenerates it with Python and fails if it changed.

import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { parseInline } from '@shared/tg/inline'
import { GUIDE_PATH, TG, read, runsFromReportlab, toParity } from '../helpers'

describe('parity with build_guide.py parse()', () => {
  it('the Studio guide yields the same blocks', () => {
    const expected = JSON.parse(read(join(TG, 'parity.json')))
    const doc = parseTg(read(GUIDE_PATH))
    expect(doc.blocks.filter((b) => b.type === 'raw' || b.type === 'comment')).toEqual([])
    const got = toParity(doc)
    expect(got.meta).toEqual(expected.meta)
    expect(got.blocks.length).toBe(586)
    // One block at a time first, so a failure names the block.
    got.blocks.forEach((b, n) => expect([n, b]).toEqual([n, expected.blocks[n]]))
    expect(got).toEqual(expected)
  })

  it('the meta keys come in the file order', () => {
    const doc = parseTg(read(GUIDE_PATH))
    expect(doc.meta.map((e) => e.key)).toEqual(['title', 'cover_title', 'cover_subtitle', 'authority', 'date', 'pdf_subject', 'author'])
    expect(doc.meta.find((e) => e.key === 'author')?.value).toBe('')
  })

  const dir = join(TG, 'parity')
  const names = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort()

  it('has a parity dump for every small fixture build_guide.py accepts', () => {
    // bom.md: build_guide.py reads the BOM as text, so it sees no front matter; raw.md: it stops on "####".
    const all = readdirSync(TG).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3))
    expect(all.filter((n) => !names.includes(n)).sort()).toEqual(['bom', 'raw'])
  })

  for (const name of names) {
    it(`${name}.md yields the same blocks`, () => {
      const md = join(TG, `${name}.md`)
      expect(existsSync(md)).toBe(true)
      expect(toParity(parseTg(read(md)))).toEqual(JSON.parse(read(join(dir, `${name}.json`))))
    })
  }
})

describe('parity with build_guide.py inline()', () => {
  const cases: [string, string][] = JSON.parse(read(join(TG, 'inline-cases.json')))
  // build_guide.py copies a link's URL into the tag, so its italic pattern can match a "*" inside the URL; the
  // result is markup reportlab rejects. Press keeps the URL as written.
  const URL_STAR = '**[a](https://x.com/*y*)**'

  it('covers the brief\'s edge cases', () => {
    const srcs = cases.map((c) => c[0])
    for (const s of ['2*3*4', '**a** *b*', '**see [the site](https://example.com)**', URL_STAR]) expect(srcs).toContain(s)
  })

  for (const [src, html] of cases) {
    if (src === URL_STAR) {
      it(`known difference: ${src}`, () => {
        expect(html).toContain('href="https://x.com/<i>y</i>"')
        expect(parseInline(src)).toEqual([{ text: 'a', marks: ['bold'], href: 'https://x.com/*y*' }])
      })
      continue
    }
    it(`inline: ${JSON.stringify(src)}`, () => {
      expect(parseInline(src)).toEqual(runsFromReportlab(html))
    })
  }
})
