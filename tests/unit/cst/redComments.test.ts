import { promises as fsp } from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { CST_RED_COMMENT, splitByColour, type CstBlock, type Cover } from '@shared/pdf/cst'
import { textToDrafts } from '@shared/pdf/toDoc'
import type { TextItem } from '@shared/pdf/text'
import { redAnchors } from '@shared/cst/redAnchors'
import { locate } from '@shared/review/quote'
import type { Author } from '@shared/review/sidecar'
import { addThread, locateThreads } from '@shared/review/threads'
import { parseTg } from '@shared/tg/parse'
import { SidecarStore } from '../../../src/main/review'
import { tmpRoot } from '../main/tmp'

const me: Author = { id: 'u1', name: 'Casey', color: '#4ea3f2', kind: 'person' }
const red: Cover = { chars: 10, by: { yellow: 0, blue: 0, red: 10, green: 0 } }
const block = (text: string, at: number, cover?: Cover, title?: string): CstBlock => ({ text, bullet: false, at, cover, title })

describe('red blocks become review comments', () => {
  const DRAFT = ['# Chapter 1 - One\n<!-- header: One -->', 'Same words here.', '1-1. **Lead.** Same words here.', '- A bullet item', 'The end.'].join('\n\n') + '\n'

  it('anchors a comment on each red block, in order, even when two start alike', () => {
    const doc = parseTg(DRAFT)
    const anchors = redAnchors(doc, ['Same words here.', 'Lead. Same words here.', 'A bullet item'])
    // The first plain paragraph is the first "Same words"; the numbered one is not a second match for it.
    expect(anchors.map((a) => a.quote)).toEqual(['Same words here.', 'Lead. Same words here.', 'A bullet item'])
    const where = locateThreads(doc, anchors.map((a, i) => addThread({ threads: [] }, a, me, 'x', [], `t${i}`)))
    expect(where.map((w) => (w && w !== 'document' ? doc.blocks.findIndex((b) => b.id === w.blockId) : -1))).toEqual([1, 2, 3])
  })

  it('finds a heading by its title and leaves out a block it cannot find', () => {
    const doc = parseTg(DRAFT)
    const found = redAnchors(doc, ['One', 'Not in the draft at all', 'The end.'])
    expect(found.map((a) => a.quote)).toEqual(['One', 'The end.'])
    expect(redAnchors(doc, [''])).toEqual([])
  })

  it('goes from a converted PDF to threads in the sidecar, as the window writes them', async () => {
    const t = (str: string, y: number, size = 12, bold = false): TextItem => ({ str, x: 72, y, w: str.length * size * 0.5, size, bold, page: 1 })
    const items = [t('Kept paragraph stays as it is.', 700), t('Tighten this paragraph a good deal.', 670), t('Last paragraph, no colour.', 640)]
    const marks = [{ page: 1, color: 'red' as const, rects: [{ x: 70, y: 667, w: 260, h: 16 }] }]
    const out = textToDrafts(items, { marks })
    expect(out.reds).toEqual(['Tighten this paragraph a good deal.'])

    const doc = parseTg(out.main)
    const holder = { threads: [] as ReturnType<typeof addThread>[] }
    for (const anchor of redAnchors(doc, out.reds)) addThread(holder, anchor, me, CST_RED_COMMENT, [], '2026-10-19T10:00:00.000Z')
    expect(holder.threads).toHaveLength(1)

    // The window sends its threads to main, which writes them through the one writer.
    const dir = tmpRoot()
    const md = path.join(dir, 'Converted.md')
    await fsp.writeFile(md, out.main)
    const store = new SidecarStore()
    await store.update(md, (s) => ({ ...s, threads: holder.threads }))
    const back = (await store.review(md)).threads
    expect(back).toHaveLength(1)
    expect(back[0].comments[0].text).toBe('CST: condense harder')
    expect(back[0].comments[0].author.id).toBe('u1')
    const at = back[0].anchor
    expect('document' in at).toBe(false)
    const found = locate(doc, at as Exclude<typeof at, { document: true }>)
    expect(found && doc.blocks.find((b) => b.id === found.blockId)).toBeTruthy()
    expect(doc.blocks.findIndex((b) => b.id === found!.blockId)).toBe(1) // the second paragraph; no front matter without a title
  })

  it('lists no red block that was cut or moved to a draft', () => {
    const s = splitByColour([block('Keep me.', 0, red), block('In a draft.', 1, { chars: 10, by: { yellow: 0, blue: 0, red: 0, green: 10 } })])
    expect(s.reds).toEqual(['Keep me.'])
    expect(s.drafts[0].blocks.map((b) => b.text)).toEqual(['In a draft.'])
  })
})
