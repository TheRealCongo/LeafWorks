import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { BUILTIN_TEMPLATES, fillTemplate } from '@shared/templates'
import { thumbInput } from '../../../src/main/render/thumbInput'

const RESOURCES = path.join(__dirname, '../../../resources')
const VALUES = { title: 'Operation Example', date: '18 October 2026', author: 'Alex' }
const read = (id: string): string => readFileSync(path.join(RESOURCES, 'templates', `${id}.md`), 'utf8')

describe('what the thumbnail renderer is given', () => {
  it('is the HTML for the style the template asks for and that style\'s print.css, then the generated sheet', async () => {
    const expected: Record<string, string> = { guide: 'guide', sop: 'guide', opord: 'opord', minutes: 'paper', memo: 'paper', 'mod-readme': 'paper' }
    for (const id of BUILTIN_TEMPLATES) {
      const input = await thumbInput(fillTemplate(read(id), VALUES), null, RESOURCES)
      expect(input.styleId).toBe(expected[id])
      expect(input.html).toContain(`<article class="doc" data-style="${expected[id]}"`)
      expect(input.html).toContain('Operation Example')
      expect(input.sheets.map((s) => s.url)).toEqual([`press-res://styles/${expected[id]}/print.css`, 'press-res://styles/generated.css'])
      expect(input.sheets[0].text).toBe(readFileSync(path.join(RESOURCES, 'styles', expected[id], 'print.css'), 'utf8'))
      expect(input.sheets[1].text).toContain('@page { @bottom-left { content: "Operation Example"; } }')
    }
  })

  it('carries the OPORD banner into the generated sheet', async () => {
    const text = fillTemplate(read('opord'), VALUES).replace(/^banner:$/m, 'banner: Exercise only')
    const input = await thumbInput(text, null, RESOURCES)
    expect(input.sheets[1].text).toContain('@top-center { content: "Exercise only"; }')
    const none = await thumbInput(fillTemplate(read('opord'), VALUES), null, RESOURCES)
    expect(none.sheets[1].text).not.toContain('-center')
  })

  it('serves a figure of a saved document through press-doc, and a draft keeps the path', async () => {
    const text = '---\ntitle: T\n---\n\n![A map](figures/map.png)\n'
    expect((await thumbInput(text, 'C:\\Docs\\T.md', RESOURCES)).html).toMatch(/src="press-doc:\/\/doc\/C%3A%5CDocs%5CT\.md\/figures\/map\.png"/)
    expect((await thumbInput(text, null, RESOURCES)).html).toContain('src="figures/map.png"')
  })

  it('fails with the file system\'s error when the style has no print.css', async () => {
    await expect(thumbInput('---\ntitle: T\nstyle: paper\n---\n', null, path.join(RESOURCES, 'nothing-here'))).rejects.toThrow()
  })
})
