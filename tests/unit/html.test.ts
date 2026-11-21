import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_COVER, contentsHtml, escapeHtml, inlineHtml, toHtml } from '@shared/tg/html'
import { parseInline } from '@shared/tg/inline'
import { parseTg } from '@shared/tg/parse'
import { findRefs } from '@shared/tg/refs'
import type { PressDoc } from '@shared/tg/model'
import { GUIDE_STYLE, PAPER_STYLE } from '@shared/styles/manifest'
import { TG, guideText, read } from './helpers'

const fixture = (name: string): PressDoc => parseTg(read(join(TG, name)))

/** Block ids are random, so a snapshot names each one by its place in the document: b0, b1, ... */
function stable(html: string, doc: PressDoc): string {
  let out = html
  doc.blocks.forEach((b, k) => {
    out = out.split(b.id).join(`b${k}`)
  })
  return out
}

/** One element per line, so a snapshot reads as a document and a diff shows what moved. */
function pretty(html: string): string {
  return html
    .replace(/<(article|header|section|figure|table|colgroup|thead|tbody|tr|ul|nav)(\s|>)/g, '\n<$1$2')
    .replace(/<\/(article|header|section|figure|table|colgroup|thead|tbody|ul|nav)>/g, '\n</$1>')
    .replace(/<(p|h1|h2|h3|li|aside|div|figcaption|col|img)(\s|>)/g, '\n<$1$2')
    .replace(/\n\s*\n/g, '\n')
    .trim()
}

const snap = (name: string, opts = {}): string => {
  const doc = fixture(name)
  return pretty(stable(toHtml(doc, GUIDE_STYLE, opts), doc))
}

describe('escaping and inline marks', () => {
  it('escapes the four characters HTML needs', () => {
    expect(escapeHtml('<a & "b">')).toBe('&lt;a &amp; &quot;b&quot;&gt;')
  })

  it('writes bold, italic and links, and escapes text between them', () => {
    expect(inlineHtml(parseInline('**b** *i* [l](https://x.com) <x>'))).toBe('<strong>b</strong> <em>i</em> <a href="https://x.com">l</a> &lt;x&gt;')
    expect(inlineHtml(parseInline('***both***'))).toBe('<strong><em>both</em></strong>')
  })

  it('escapes quotes in a link address and refuses other schemes', () => {
    expect(inlineHtml([{ text: 'x', href: 'https://a.com/?q="1"&r=<2>' }])).toBe('<a href="https://a.com/?q=&quot;1&quot;&amp;r=&lt;2&gt;">x</a>')
    expect(inlineHtml([{ text: 'x', href: 'javascript:alert(1)' }])).toBe('x')
  })

  it('escapes the document: nothing in a paragraph, cell, caption or header becomes markup', () => {
    const doc = parseTg('---\ntitle: T\n---\n\n# Chapter 1 - A <b>title</b> & more\n<!-- header: <i>Hi</i> -->\n\n1-1. A <script>alert("x")</script> paragraph.\n\n| <h> |\n| --- |\n| a & b |\nTable: Table 1-1. <caption>.\n')
    const html = toHtml(doc, GUIDE_STYLE, { cover: null })
    expect(html).not.toMatch(/<script|<b>|<h>|<caption>|<i>/)
    expect(html).toContain('A &lt;b&gt;title&lt;/b&gt; &amp; more')
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;')
    expect(html).toContain('<th>&lt;h&gt;</th>')
    expect(html).toContain('<td>a &amp; b</td>')
    expect(html).toContain('Table 1-1. &lt;caption&gt;.')
  })

  it('escapes attribute values that come from the document', () => {
    const doc = parseTg('# Chapter 1 - T\n<!-- header: H -->\n\n1-1. x\n')
    doc.blocks[1] = { ...doc.blocks[1], id: 'b"><x' } as never
    const html = toHtml(doc, { ...GUIDE_STYLE, id: 'a-b' }, { cover: null })
    expect(html).toContain('id="b&quot;&gt;&lt;x"')
    expect(html).not.toContain('<x')
  })
})

describe('the contract', () => {
  const src =
    '---\nrelease: unit\n---\n\n# Preface\n\nP-1. **A.** B.\n\n# Chapter 1 - Start\n<!-- header: Begin -->\n\nThe deck.\n\n## Section I - One\n\n1-1. Lead:\n\n- x\n  - y\n\n> Note.\n\n### Sub\n\n| h |\n| --- |\n| c |\nTable: Table 1-1. T.\n\n![Figure 1-1. F.](f.png){width=50}\n\n<!-- comment -->\n\n#### raw\n\n<!-- pagebreak -->\n'

  it('uses the contract\'s elements, classes and data attributes', () => {
    const doc = parseTg(src)
    const id = (k: number): string => doc.blocks[k].id
    expect(toHtml(doc, GUIDE_STYLE, { cover: null })).toBe(
      '<article class="doc" data-style="guide" data-release="unit">' +
        `<section class="front" id="${id(0)}" data-front="Preface"><h1>Preface</h1>` +
        `<p class="para" id="${id(1)}" data-label="P-1"><span class="label">P-1.</span> <strong>A.</strong> B.</p></section>` +
        `<section class="part" id="${id(2)}" data-kind="chapter" data-num="1"><div class="part-header">Begin</div><h1 class="band band-part"><span class="part-id">Chapter 1</span> <span class="part-title">Start</span></h1>` +
        `<p class="deck" id="${id(3)}">The deck.</p>` +
        `<h2 class="band" id="${id(4)}" data-numeral="I">Section I - One</h2>` +
        `<p class="para lead-in" id="${id(5)}" data-label="1-1"><span class="label">1-1.</span> Lead:</p>` +
        `<ul class="bullets"><li class="l1" id="${id(6)}">x</li><li class="l2" id="${id(7)}">y</li></ul>` +
        `<aside class="note" id="${id(8)}">Note.</aside>` +
        `<h3 class="subhead" id="${id(9)}">Sub</h3>` +
        `<figure class="table" id="${id(10)}" data-number="1-1"><table><colgroup><col style="width:100%"></colgroup><thead><tr><th>h</th></tr></thead><tbody><tr><td>c</td></tr></tbody></table><figcaption>Table 1-1. T.</figcaption></figure>` +
        `<figure class="figure" id="${id(11)}" data-number="1-1" style="--w:50%"><img src="f.png" alt=""><figcaption>Figure 1-1. F.</figcaption></figure>` +
        '<div class="pagebreak"></div></section></article>'
    )
  })

  it('never outputs comments or raw blocks', () => {
    const html = toHtml(parseTg(src), GUIDE_STYLE, { cover: null })
    expect(html).not.toMatch(/comment|raw|<!--/)
  })

  it('gives the release as public unless the front matter says unit', () => {
    expect(toHtml(parseTg('# Preface\n'), PAPER_STYLE)).toContain('data-release="public"')
    expect(toHtml(parseTg('---\nrelease: other\n---\n# Preface\n'), PAPER_STYLE)).toContain('data-release="public"')
    expect(toHtml(parseTg('---\nrelease: unit\n---\n# Preface\n'), PAPER_STYLE)).toContain('data-release="unit"')
  })

  it('marks a lead-in whether or not it has a label, and a deck only straight after a part', () => {
    const doc = parseTg('# Chapter 1 - A\n<!-- header: H -->\n\nDeck text:\n\n1-1. Labeled lead-in:\n\nUnlabeled lead-in:\n\nPlain.\n\n# Chapter 2 - B\n<!-- header: H -->\n\n1-2. Not a deck.\n\nAfter.\n')
    const html = toHtml(doc, PAPER_STYLE)
    expect(html.match(/<p class="([^"]+)"/g)).toEqual(['<p class="deck"', '<p class="para lead-in"', '<p class="para lead-in"', '<p class="para"', '<p class="para"', '<p class="para"'])
  })

  it('keeps the ids it was given, so the same document gives the same HTML', () => {
    const doc = fixture('tables.md')
    const a = toHtml(doc, GUIDE_STYLE)
    expect(toHtml(doc, GUIDE_STYLE)).toBe(a)
    for (const b of doc.blocks) {
      if (b.type === 'comment' || b.type === 'raw' || b.type === 'pagebreak') continue
      expect(a).toContain(`id="${b.id}"`)
    }
    const ids = [...a.matchAll(/ id="([^"]+)"/g)].map((m) => m[1])
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('tables and figures', () => {
  it('sizes columns by their widths, or equally without any', () => {
    const doc = parseTg('# Chapter 1 - T\n<!-- header: H -->\n\n<!-- widths: 14 12 74 -->\n| a | b | c |\n| - | - | - |\n| 1 | 2 | 3 |\n\n| x | y | z |\n| - | - | - |\n| 1 | 2 | 3 |\n\n<!-- widths: 1 2 -->\n| p | q | r |\n| - | - | - |\n| 1 | 2 | 3 |\n')
    const cols = [...toHtml(doc, PAPER_STYLE).matchAll(/<colgroup>(.*?)<\/colgroup>/g)].map((m) => m[1])
    expect(cols).toEqual([
      '<col style="width:14%"><col style="width:12%"><col style="width:74%">',
      '<col style="width:33.3333%"><col style="width:33.3333%"><col style="width:33.3333%">',
      // two widths for three columns: preflight reports it, and the table still draws
      '<col style="width:33.3333%"><col style="width:33.3333%"><col style="width:33.3333%">'
    ])
  })

  it('writes a caption only when there is one, with its number when it has one', () => {
    const doc = parseTg('# Chapter 1 - T\n<!-- header: H -->\n\n| a |\n| - |\n| 1 |\n\n| b |\n| - |\n| 2 |\nTable: Table 1-2. Numbered.\n\n| c |\n| - |\n| 3 |\nTable: Unnumbered.\n')
    const html = toHtml(doc, PAPER_STYLE)
    expect(html.match(/<figcaption>.*?<\/figcaption>/g)).toEqual(['<figcaption>Table 1-2. Numbered.</figcaption>', '<figcaption>Unnumbered.</figcaption>'])
    expect(html.match(/data-number="[^"]*"/g)).toEqual(['data-number="1-2"'])
  })

  it('turns a figure path into a press-doc URL beside a saved document, and keeps it as written otherwise', () => {
    const src = '# Chapter 1 - T\n<!-- header: H -->\n\n![Figure 1-1. Media.](figures/page media.png){width=60}\n'
    const saved = parseTg(src, 'C:\\Docs\\Guide.md')
    expect(toHtml(saved, PAPER_STYLE)).toContain('<img src="press-doc://doc/C%3A%5CDocs%5CGuide.md/figures/page%20media.png" alt="">')
    expect(toHtml(parseTg(src), PAPER_STYLE)).toContain('<img src="figures/page media.png" alt="">')
    expect(toHtml(saved, PAPER_STYLE, { imageUrl: (p) => `file:///x/${p}` })).toContain('<img src="file:///x/figures/page media.png" alt="">')
  })
})

describe('alt text', () => {
  const src = '# Chapter 1 - T\n<!-- header: H -->\n\n![Figure 1-1. A cat.](figures/cat.png)\n\n![Figure 1-2. A dog.](figures/dog.png)\n\n![Figure 1-3. Third.](other.png)\n'
  const alts = (html: string): string[] => [...html.matchAll(/<img [^>]*alt="([^"]*)">/g)].map((m) => m[1])

  it('puts the sidecar\'s alt text on each figure, by path', () => {
    const html = toHtml(parseTg(src), PAPER_STYLE, { alt: { 'figures/cat.png': 'A grey cat on a mat.', 'figures/dog.png': 'A dog at a door.' } })
    expect(alts(html)).toEqual(['A grey cat on a mat.', 'A dog at a door.', ''])
  })

  it('gives alt="" to a figure with no alt text, and to every figure when none is passed', () => {
    expect(alts(toHtml(parseTg(src), PAPER_STYLE))).toEqual(['', '', ''])
    expect(alts(toHtml(parseTg(src), PAPER_STYLE, { alt: {} }))).toEqual(['', '', ''])
    expect(toHtml(parseTg(src), PAPER_STYLE)).toContain('<img src="figures/cat.png" alt="">')
  })

  it('escapes it', () => {
    const html = toHtml(parseTg(src), PAPER_STYLE, { alt: { 'figures/cat.png': 'A "cat" <b>& more</b>' } })
    expect(alts(html)[0]).toBe('A &quot;cat&quot; &lt;b&gt;&amp; more&lt;/b&gt;')
    expect(html).not.toContain('<b>')
  })

  it('reads the map only for the paths in it', () => {
    const d = parseTg('# Chapter 1 - T\n<!-- header: H -->\n\n![Figure 1-1. Odd.](constructor)\n\n![Figure 1-2. Odd.](toString)\n')
    expect(alts(toHtml(d, PAPER_STYLE, { alt: {} }))).toEqual(['', ''])
    expect(alts(toHtml(d, PAPER_STYLE, { alt: { constructor: 'real' } as Record<string, string> }))).toEqual(['real', ''])
  })

  it('leaves a figure\'s caption as it was', () => {
    const html = toHtml(parseTg(src), PAPER_STYLE, { alt: { 'figures/cat.png': 'A grey cat.' } })
    expect(html).toContain('<figcaption>Figure 1-1. A cat.</figcaption>')
  })
})

describe('paragraph labels', () => {
  const NBSP = '\u00a0'

  it('are followed by an ordinary space, never a non-breaking one', () => {
    const doc = parseTg(guideText())
    const html = toHtml(doc, GUIDE_STYLE)
    const labels = html.match(/<span class="label">[^<]*<\/span>[^<]/g)!
    expect(labels).toHaveLength(doc.blocks.filter((b) => b.type === 'para' && b.numbered).length)
    expect(labels.filter((l) => !l.endsWith('</span> '))).toEqual([])
    expect(html).not.toContain(NBSP)
    expect(html).not.toContain('&nbsp;')
    expect(html).not.toContain('&#160;')
  })

  it('stay a plain space when the source put a non-breaking one after the label', () => {
    const doc = parseTg(`# Chapter 1 - T\n<!-- header: H -->\n\n1-1.${NBSP}**Title.** Text.\n\n1-2.${NBSP} Next.\n`)
    const html = toHtml(doc, PAPER_STYLE)
    expect(html).toContain('<span class="label">1-1.</span> <strong>Title.</strong> Text.')
    expect(html).toContain('<span class="label">1-2.</span> Next.')
    expect(html).not.toContain(NBSP)
  })
})

describe('references as links', () => {
  const doc = parseTg(
    '# Chapter 1 - First\n<!-- header: H -->\n\n1-1. **Target.** Text.\n\n1-2. **Second.** More.\n\n## Section I - Here\n\n1-3. See paragraph 1-1, and paragraphs 1-1 and 1-2, or Chapters 1 through 2.\n\n1-4. A broken one: paragraph 1-9, and **paragraph 1-1** in bold. FM 3-0 says to see paragraph 1-2.\n\n1-5. In a [link to paragraph 1-1](https://example.com) the text stays a link.\n\n| a |\n| - |\n| see Figure 1-1 |\nTable: Table 1-1. See Chapter 1.\n\n![Figure 1-1. Shown in Table 1-1.](a.png)\n\n# Chapter 2 - Second\n<!-- header: H -->\n\n2-1. Back to Appendix A, which is missing.\n'
  )
  const html = toHtml(doc, PAPER_STYLE)
  const id = (k: number): string => doc.blocks[k].id

  it('links a reference with one label over the whole phrase', () => {
    expect(html).toContain(`See <a class="ref" href="#${id(1)}">paragraph 1-1</a>, and`)
  })

  it('links each label of a list on its own', () => {
    expect(html).toContain(`paragraphs <a class="ref" href="#${id(1)}">1-1</a> and <a class="ref" href="#${id(2)}">1-2</a>, or Chapters <a class="ref" href="#${id(0)}">1</a> through <a class="ref" href="#${id(doc.blocks.findIndex((b) => b.type === 'part' && b.num === '2'))}">2</a>.`)
  })

  it('leaves a reference to nothing, an outside citation, and an outside link as text', () => {
    expect(html).toContain('A broken one: paragraph 1-9, and')
    expect(html).toContain('. FM 3-0 says to see paragraph 1-2.')
    expect(html).toContain('Back to Appendix A, which is missing.')
    expect(html).toContain('<a href="https://example.com">link to paragraph 1-1</a> the text stays a link.')
    expect(html).not.toMatch(/<a[^>]*><a /)
  })

  it('spans a link over marks without breaking the nesting', () => {
    expect(html).toContain(`<a class="ref" href="#${id(1)}"><strong>paragraph 1-1</strong></a> in bold`)
    expect(inlineHtml([{ text: 'see para' }, { text: 'graph 1-1', marks: ['bold'] }, { text: '!' }], [{ start: 4, end: 17, id: 'x' }])).toBe(
      'see <a class="ref" href="#x">para<strong>graph 1-1</strong></a>!'
    )
  })

  it('links references in table cells and captions', () => {
    const table = doc.blocks.findIndex((b) => b.type === 'table')
    const fig = doc.blocks.findIndex((b) => b.type === 'figure')
    expect(html).toContain(`<td>see <a class="ref" href="#${id(fig)}">Figure 1-1</a></td>`)
    expect(html).toContain(`<figcaption>Table 1-1. See <a class="ref" href="#${id(0)}">Chapter 1</a>.</figcaption>`)
    expect(html).toContain(`<figcaption>Figure 1-1. Shown in <a class="ref" href="#${id(table)}">Table 1-1</a>.</figcaption>`)
  })

  it('does not link a reference the editor has marked as dangling', () => {
    const d = parseTg('# Chapter 1 - T\n<!-- header: H -->\n\n1-1. One.\n\n1-2. See paragraph 1-1.\n')
    d.blocks[2] = { ...d.blocks[2], danglingRefs: ['1-1'] } as never
    expect(toHtml(d, PAPER_STYLE)).toContain('See paragraph 1-1.')
  })
})

describe('the cover and the contents', () => {
  const doc = parseTg(
    '---\ntitle: Guide & Co\ncover_title: SAMPLE | USER GUIDE\ncover_subtitle: How <to>\nauthority: A **bold** claim, see [site](https://example.com).\ndate: 14 October 2026\ncover_logo: img/logo.png\n---\n\n# Preface\n\n# Introduction\n\n# Chapter 1 - First\n<!-- header: H -->\n\n# Chapter 10 - Tenth\n<!-- header: H -->\n\n# Appendix B - Second & Last\n<!-- header: H -->\n',
    'C:\\Docs\\g.md'
  )
  const ids = doc.blocks.map((b) => b.id)

  it('lists the front parts and parts with their numbers', () => {
    expect(contentsHtml(doc)).toBe(
      `<a class="toc" href="#${ids[0]}" data-num="">Preface</a>` +
        `<a class="toc" href="#${ids[1]}" data-num="">Introduction</a>` +
        `<a class="toc" href="#${ids[2]}" data-num="01">First</a>` +
        `<a class="toc" href="#${ids[3]}" data-num="10">Tenth</a>` +
        `<a class="toc" href="#${ids[4]}" data-num="B">Second &amp; Last</a>`
    )
  })

  it('fills the style\'s cover.html and puts it first in the article', () => {
    const template = '<div class="sheet">{{cover_title}}|{{ cover_title_text }}|{{cover_subtitle}}|{{title}}|{{date}}|{{authority}}|{{logo}}|{{nothing}}</div><nav>{{contents}}</nav>'
    const html = toHtml(doc, GUIDE_STYLE, { cover: template })
    expect(html.startsWith('<article class="doc" data-style="guide" data-release="public"><header class="cover">')).toBe(true)
    expect(html).toContain('<span class="line">SAMPLE</span><span class="line">USER GUIDE</span>|SAMPLE  USER GUIDE|How &lt;to&gt;|Guide &amp; Co|14 October 2026|')
    expect(html).toContain('A <strong>bold</strong> claim, see <a href="https://example.com">site</a>.|')
    expect(html).toContain('<img class="logo" src="press-doc://doc/C%3A%5CDocs%5Cg.md/img/logo.png" alt="">|</div><nav><a class="toc"')
  })

  it('expands a placeholder once: what a value holds stays as written', () => {
    const d = parseTg('---\ntitle: {{authority}}\nauthority: x\n---\n# Preface\n')
    expect(toHtml(d, GUIDE_STYLE, { cover: '{{title}}' })).toContain('<header class="cover">{{authority}}</header>')
  })

  it('draws a plain cover for a style that has one, and none for a style that hasn\'t', () => {
    expect(toHtml(doc, GUIDE_STYLE)).toContain('<header class="cover">')
    expect(toHtml(doc, GUIDE_STYLE)).toContain('<nav class="contents"><a class="toc"')
    expect(toHtml(doc, PAPER_STYLE)).not.toContain('<header')
    expect(toHtml(doc, GUIDE_STYLE, { cover: null })).not.toContain('<header')
    expect(toHtml(doc, GUIDE_STYLE, { cover: '' })).not.toContain('<header')
    expect(DEFAULT_COVER).toContain('{{contents}}')
  })

  it('has a logo only when the document names one', () => {
    const none = parseTg('---\ncover_title: T\n---\n# Preface\n')
    expect(toHtml(none, GUIDE_STYLE, { cover: '[{{logo}}]' })).toContain('[]')
  })
})

describe('snapshots of the small fixtures', () => {
  // Ids are named by position (b0, b1...) so the snapshot is the same on every run.
  for (const name of ['figures.md', 'tables.md', 'notes-bullets.md', 'inline.md', 'comments.md', 'raw.md', 'no-front-matter.md', 'spacing.md', 'wrapped.md']) {
    it(name, () => {
      expect(snap(name)).toMatchSnapshot()
    })
  }

  it('figures.md beside a saved document', () => {
    const doc = parseTg(read(join(TG, 'figures.md')), 'C:\\Docs\\figures.md')
    expect(pretty(stable(toHtml(doc, GUIDE_STYLE, { cover: null }), doc))).toMatchSnapshot()
  })
})

describe('the Studio guide', () => {
  const doc = parseTg(guideText(), 'C:\\Docs\\ClipWorks User Guide.md')
  const t0 = Date.now()
  const html = toHtml(doc, GUIDE_STYLE)
  const ms = Date.now() - t0

  it('has a section for each front part and part, and a contents link to each', () => {
    expect(html.match(/<section /g)).toHaveLength(14)
    expect(html.match(/<section class="front"/g)).toHaveLength(2)
    expect(html.match(/<section class="part" [^>]*data-kind="chapter"/g)).toHaveLength(10)
    expect(html.match(/<section class="part" [^>]*data-kind="appendix"/g)).toHaveLength(2)
    expect(html.match(/<a class="toc" href="#[^"]+" data-num="[^"]*">/g)).toHaveLength(14)
    expect(html.match(/<a class="toc"[^>]*data-num="(\d\d|[A-Z])"/g)).toHaveLength(12)
  })

  it('has every labeled paragraph, table, figure and band the model has', () => {
    const count = (f: (b: PressDoc['blocks'][number]) => boolean): number => doc.blocks.filter(f).length
    expect(html.match(/ data-label="/g)).toHaveLength(count((b) => b.type === 'para' && b.numbered))
    expect(html.match(/<figure class="table"/g)).toHaveLength(count((b) => b.type === 'table'))
    expect(html.match(/<figure class="figure"/g)).toHaveLength(8)
    expect(html.match(/<h2 class="band"/g)).toHaveLength(count((b) => b.type === 'band'))
    expect(html.match(/<li class="l[12]"/g)).toHaveLength(count((b) => b.type === 'bullet'))
    // A deck is the unlabeled paragraph straight after a part's heading.
    const decks = doc.blocks.filter((b, k) => b.type === 'para' && !b.numbered && doc.blocks[k - 1]?.type === 'part')
    expect(decks.length).toBeGreaterThan(8)
    expect(html.match(/<p class="deck"/g)).toHaveLength(decks.length)
  })

  it('links all 102 references the oracle finds, and every link lands on an id', () => {
    const refs = findRefs(doc).filter((r) => r.target)
    expect(refs).toHaveLength(findRefs(doc).length)
    const phrases = new Set(refs.map((r) => `${r.id}|${JSON.stringify(r.field)}|${r.phrase.start}`))
    expect(html.match(/<a class="ref" /g)!.length).toBeGreaterThanOrEqual(phrases.size)
    const ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]))
    const hrefs = [...html.matchAll(/ href="#([^"]+)"/g)].map((m) => m[1])
    expect(hrefs.length).toBeGreaterThan(110)
    expect(hrefs.filter((h) => !ids.has(h))).toEqual([])
  })

  it('is balanced HTML with no markup left from the source', () => {
    const stack: string[] = []
    const voids = new Set(['col', 'img'])
    for (const m of html.matchAll(/<(\/?)([a-z0-9]+)\b[^>]*>/g)) {
      if (voids.has(m[2])) continue
      if (m[1]) expect(stack.pop()).toBe(m[2])
      else stack.push(m[2])
    }
    expect(stack).toEqual([])
    expect(html).not.toMatch(/<!--|\*\*/)
  })

  it('is quick', () => {
    expect(ms).toBeLessThan(2000)
  })
})
