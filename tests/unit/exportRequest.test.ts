import { describe, expect, it } from 'vitest'
import { BUILTIN_STYLES } from '@shared/styles/manifest'
import { exportBlocked, exportStyle, buildExportRequest, outlineSpec } from '@shared/exportRequest'
import { parseTg } from '@shared/tg/parse'
import { GUIDE_PATH, read } from './helpers'

const guide = () => parseTg(read(GUIDE_PATH), GUIDE_PATH)

describe('the export request', () => {
  it('lists the parts with their section bands, for the PDF bookmarks', () => {
    const outline = outlineSpec(guide())
    const chapter2 = outline.find((o) => o.title.startsWith('Chapter 2'))!
    expect(chapter2.title).toBe('Chapter 2 - The Media Page')
    expect(chapter2.children.length).toBeGreaterThan(2)
    expect(chapter2.children[0].title).toMatch(/^Section I - /)
    expect(outline.length).toBeGreaterThan(8)
  })

  it('is built the same for the Proof page, the command line and the agent tools', () => {
    const doc = guide()
    const style = exportStyle(doc)
    const req = buildExportRequest(doc, style, '/* print */', { jobId: 'x_1', docPath: GUIDE_PATH, outPath: 'C:\\o.pdf', fileStem: 'Guide', bookmarks: true, tagged: true })
    expect(req).toMatchObject({ jobId: 'x_1', docPath: GUIDE_PATH, outPath: 'C:\\o.pdf', styleId: style.id, bookmarks: true, tagged: true, name: 'Bifrost Studio User Guide' })
    expect(req.html).toContain('<article')
    expect(req.sheets.map((s) => s.url)[0]).toBe(`press-res://styles/${style.id}/print.css`)
    expect(req.sheets[0].text).toBe('/* print */')
    expect(req.outline.length).toBeGreaterThan(8)
    expect(req.info.title).toBe('Bifrost Studio User Guide')
    const noMarks = buildExportRequest(doc, style, '', { jobId: 'x_2', docPath: GUIDE_PATH, fileStem: 'Guide', bookmarks: false, tagged: false })
    expect(noMarks.outline).toEqual([])
    expect('outPath' in noMarks).toBe(false)
  })

  it('prints on the paper asked for when it is not the style\'s own', () => {
    const doc = guide()
    const style = exportStyle(doc)
    const other = style.page.size === 'letter' ? 'a4' : 'letter'
    const req = buildExportRequest(doc, style, '', { jobId: 'x_3', docPath: GUIDE_PATH, fileStem: 'G', bookmarks: true, tagged: true, page: other })
    expect(req.sheets.some((s) => s.url.endsWith('page-size.css'))).toBe(true)
    const same = buildExportRequest(doc, style, '', { jobId: 'x_4', docPath: GUIDE_PATH, fileStem: 'G', bookmarks: true, tagged: true, page: style.page.size })
    expect(same.sheets.some((s) => s.url.endsWith('page-size.css'))).toBe(false)
  })

  it('takes a style by id, and names the styles there are when the id is wrong', () => {
    expect(exportStyle(guide(), BUILTIN_STYLES[0].id).id).toBe(BUILTIN_STYLES[0].id)
    expect(() => exportStyle(guide(), 'no-such-style')).toThrow(/There is no style "no-such-style"\. The styles are /)
  })

  it('blocks the export of a style that needs a release when the front matter has none, and says what to add', () => {
    const needs = BUILTIN_STYLES.find((s) => s.structure.requiredMeta.includes('release'))
    if (!needs) return
    const doc = parseTg(`---\ntitle: T\nstyle: ${needs.id}\n---\n\nText.\n`)
    expect(exportBlocked(doc, needs)).toContain('release')
    expect(exportBlocked(guide())).toBeNull()
  })
})
