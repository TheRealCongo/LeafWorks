// @vitest-environment jsdom
// markKeeps: blocks that sit straight in the article (the Memorandum style has no sections) are kept with the block after
// them, and a style can keep a lead-in with the first item of its list only. jsdom has no layout, so every block "fits".
import { describe, expect, it } from 'vitest'
import { markKeeps } from '@renderer/paged/paginate'

function article(html: string, css = ''): HTMLElement {
  document.body.innerHTML = `<style>${css}</style><article class="doc">${html}</article>`
  return document.querySelector('article') as HTMLElement
}

const LIST = '<ul class="bullets"><li>one</li><li>two</li><li>three</li></ul>'

describe('markKeeps', () => {
  it('keeps a heading with the block after it in a section', () => {
    const a = article('<section><h2 class="band">1. A</h2><p class="para">text</p></section>')
    markKeeps(a)
    expect(a.querySelector('section > .keep > h2.band + p.para')).not.toBeNull()
  })

  it('does the same for blocks straight in the article', () => {
    const a = article('<h2 class="band">3. A</h2><p class="para">text</p><h3 class="subhead">3.1 B</h3><p class="para lead-in">Do this:</p>' + LIST)
    markKeeps(a)
    const keeps = Array.from(a.querySelectorAll(':scope > .keep'))
    expect(keeps).toHaveLength(2)
    expect(keeps[1].querySelector('h3.subhead + p.lead-in + ul.bullets')).not.toBeNull()
    expect(keeps[1].querySelectorAll('li')).toHaveLength(3)
  })

  it('keeps a lead-in with the first item only when the style asks for it', () => {
    const a = article('<p class="para lead-in">Do this:</p>' + LIST, '.doc { --keep-list: first; }')
    markKeeps(a)
    const keep = a.querySelector(':scope > .keep') as HTMLElement
    expect(keep.querySelectorAll('li')).toHaveLength(1)
    expect(keep.querySelector('ul.bullets.head li')?.textContent).toBe('one')
    const tail = a.querySelector(':scope > ul.bullets.tail') as HTMLElement
    expect(Array.from(tail.querySelectorAll('li')).map((li) => li.textContent)).toEqual(['two', 'three'])
    expect(keep.nextElementSibling).toBe(tail)
  })
})
