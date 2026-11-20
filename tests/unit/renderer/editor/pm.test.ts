/// <reference types="node" />
// The editor's PressDoc <-> ProseMirror bridge (src/renderer/editor/pm.ts): the round trip is exact, so opening a
// document and saving it without edits writes it back byte for byte.
import { getSchema } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { insertMarkdown } from '@shared/ops/docOps'
import { docToPm, pmToDoc, rememberSources, structureKey } from '../../../../src/renderer/editor/pm'
import { tgExtensions } from '../../../../src/renderer/editor/schema'
import { GUIDE_PATH, TG, read, tgFixtures } from '../../helpers'
import { join } from 'node:path'

const schema = getSchema(tgExtensions({ docPath: null }))

function roundTrip(src: string) {
  const doc = parseTg(src, null)
  const keep = rememberSources(doc)
  const pm = docToPm(doc, schema)
  pm.check()
  return { doc, back: pmToDoc(pm, doc, keep) }
}

describe('docToPm / pmToDoc', () => {
  it('gives back the same PressDoc and the same bytes for the Studio guide', () => {
    const src = read(GUIDE_PATH)
    const { doc, back } = roundTrip(src)
    expect(back.blocks).toEqual(doc.blocks)
    expect(serializeTg(back)).toBe(src)
  })

  for (const f of tgFixtures()) {
    it(`round-trips ${f}`, () => {
      const src = read(join(TG, f))
      const { doc, back } = roundTrip(src)
      expect(back.blocks).toEqual(doc.blocks)
      expect(serializeTg(back)).toBe(src)
    })
  }

  it('keeps an op result exact after a trip through the editor', () => {
    const doc = parseTg(read(GUIDE_PATH), null)
    const r = insertMarkdown(doc, { label: '1-22' }, 'after', '0-0. **New.** Text.')
    const keep = rememberSources(r.doc, rememberSources(doc))
    const back = pmToDoc(docToPm(r.doc, schema), r.doc, keep)
    expect(serializeTg(back)).toBe(serializeTg(r.doc))
  })

  it('reuses the conversion of unchanged nodes, and its structure key ignores text', () => {
    const doc = parseTg(read(GUIDE_PATH), null)
    const keep = rememberSources(doc)
    const pm = docToPm(doc, schema)
    const a = pmToDoc(pm, doc, keep)
    const b = pmToDoc(pm, doc, keep)
    expect(b.blocks[10]).toBe(a.blocks[10])
    const edited = { ...a, blocks: a.blocks.map((x) => (x.type === 'para' ? { ...x, text: [{ text: 'changed' }] } : x)) }
    expect(structureKey(edited)).toBe(structureKey(a))
  })

  it('makes an empty document one empty paragraph', () => {
    const pm = docToPm(parseTg('', null), schema)
    expect(pm.childCount).toBe(1)
    expect(pm.firstChild?.type.name).toBe('tgPara')
  })
})
