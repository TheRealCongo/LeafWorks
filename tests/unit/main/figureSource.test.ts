import { promises as fsp } from 'fs'
import path from 'path'
import { beforeEach, describe, expect, it } from 'vitest'
import { parseSidecar, type Thread } from '@shared/review/sidecar'
import { SidecarStore } from '../../../src/main/review'
import { readFigureSources, recordFigureSource } from '../../../src/main/suite/figureSource'
import { tmpRoot } from './tmp'

const planner = { app: 'planner' as const, board: 'b1', frame: 'f1' }
const studio = { app: 'studio' as const, project: 'p1', timecode: '00:01:02:03' }

async function doc(): Promise<{ md: string; sidecar: string }> {
  const dir = tmpRoot()
  const md = path.join(dir, 'Order.md')
  await fsp.writeFile(md, '---\ntitle: x\n---\n')
  return { md, sidecar: path.join(dir, 'Order.press.json') }
}

describe('recording a figure source in the sidecar', () => {
  let store: SidecarStore
  beforeEach(() => {
    store = new SidecarStore()
  })

  it('makes the sidecar when there is none, in the sidecar layout', async () => {
    const d = await doc()
    await recordFigureSource(store, d.md, 'figures/frame.png', planner)
    const text = await fsp.readFile(d.sidecar, 'utf8')
    expect(text.endsWith('\n')).toBe(true)
    expect(Object.keys(JSON.parse(text))).toEqual(['format', 'version', 'threads', 'suggestions', 'figures'])
    expect(parseSidecar(text).sidecar.figures).toEqual({ 'figures/frame.png': planner })
    expect(await readFigureSources(store, d.md)).toEqual({ 'figures/frame.png': planner })
  })

  it('adds to the figures already recorded, and replaces the source of the same figure', async () => {
    const d = await doc()
    await recordFigureSource(store, d.md, 'figures/a.png', planner)
    await recordFigureSource(store, d.md, 'figures/b.png', studio)
    await recordFigureSource(store, d.md, 'figures/a.png', { ...planner, frame: 'f2' })
    expect(await readFigureSources(store, d.md)).toEqual({ 'figures/a.png': { ...planner, frame: 'f2' }, 'figures/b.png': studio })
  })

  it('keeps everything else the file holds: threads, alt text, export settings and fields it does not know', async () => {
    const d = await doc()
    const before = {
      format: 'press-sidecar',
      version: 1,
      threads: [],
      suggestions: [],
      figures: { 'figures/old.png': planner },
      alt: { 'figures/old.png': 'A map of the route' },
      export: { style: 'opord', page: 'letter' },
      future: { anything: [1, 2, 3] }
    }
    await fsp.writeFile(d.sidecar, JSON.stringify(before, null, 2) + '\n')
    await recordFigureSource(store, d.md, 'figures/new.png', studio)
    const after = JSON.parse(await fsp.readFile(d.sidecar, 'utf8'))
    expect(after).toEqual({ ...before, figures: { 'figures/old.png': planner, 'figures/new.png': studio } })
    expect(Object.keys(after)).toEqual(Object.keys(before))
  })

  it('leaves a sidecar that is not valid JSON alone, and says what to do', async () => {
    const d = await doc()
    await fsp.writeFile(d.sidecar, '{ broken')
    await expect(recordFigureSource(store, d.md, 'figures/a.png', planner)).rejects.toThrow(/Order\.press\.json beside the document isn't valid JSON/)
    expect(await fsp.readFile(d.sidecar, 'utf8')).toBe('{ broken')
    await fsp.writeFile(d.sidecar, '[1, 2]')
    await expect(recordFigureSource(store, d.md, 'figures/a.png', planner)).rejects.toThrow(/isn't a JSON object/)
    expect(await readFigureSources(store, d.md)).toEqual({})
  })

  it('a figure recorded while thread writes are queued keeps the threads, and the threads keep the figure', async () => {
    const d = await doc()
    const thread = (id: string): Thread => ({ id, anchor: { document: true }, comments: [{ id: `c_${id}`, author: { id: 'u2', name: 'Ana', color: '#4ea3f2', kind: 'person' }, text: 'x', createdAt: '2026-10-18T10:00:00.000Z', mentions: [] }] })
    const first = store.update(d.md, (s) => ({ ...s, threads: [thread('t_1')] }))
    const figure = recordFigureSource(store, d.md, 'figures/a.png', planner)
    const second = store.update(d.md, (s) => ({ ...s, threads: [...s.threads, thread('t_2')] }))
    await Promise.all([first, figure, second])
    expect((await store.review(d.md)).threads.map((t) => t.id)).toEqual(['t_1', 't_2'])
    expect(await readFigureSources(store, d.md)).toEqual({ 'figures/a.png': planner })
  })

  it('changes only the figures, whatever else is written meanwhile', async () => {
    const d = await doc()
    const queued = store.update(d.md, (s) => ({ ...s, export: { style: 'opord' } }))
    await recordFigureSource(store, d.md, 'figures/a.png', studio)
    await queued
    expect(parseSidecar(await fsp.readFile(d.sidecar, 'utf8')).sidecar).toMatchObject({ export: { style: 'opord' }, figures: { 'figures/a.png': studio } })
  })

  it('reads no sources from a missing sidecar', async () => {
    expect(await readFigureSources(store, (await doc()).md)).toEqual({})
  })
})
