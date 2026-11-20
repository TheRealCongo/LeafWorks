import { describe, expect, it } from 'vitest'
import { printHtml } from '../../../src/main/printPages'

describe('printHtml', () => {
  it('has one picture per page, each on a print page of its own size', () => {
    const html = printHtml('Plan', [
      { file: 'p1.png', width: 612, height: 792 },
      { file: 'p2.png', width: 792, height: 612 },
      { file: 'p3.png', width: 612, height: 792 }
    ])
    expect(html.match(/<img /g)).toHaveLength(3)
    expect(html).toContain('@page s1 { size: 612pt 792pt; margin: 0 }')
    expect(html).toContain('@page s2 { size: 792pt 612pt; margin: 0 }')
    expect(html.match(/@page s/g)).toHaveLength(2)
    expect(html).toContain('<img class="s2" src="p2.png"')
    expect(html).toContain('<title>Plan</title>')
  })

  it('escapes the title and the file names', () => {
    const html = printHtml('A <b> & "c"', [{ file: 'a"b.png', width: 100, height: 100 }])
    expect(html).toContain('<title>A &lt;b&gt; &amp; &quot;c&quot;</title>')
    expect(html).toContain('src="a&quot;b.png"')
  })
})
