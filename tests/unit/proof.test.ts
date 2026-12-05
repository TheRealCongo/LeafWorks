import { readFileSync } from 'fs'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { GUIDE_STYLE } from '@shared/styles/manifest'
import { flatIds, pdfName, placeOutline } from '../../src/main/render/exportPlan'
import { exportBlocked, outlineSpec } from '../../src/renderer/store/proof'
import { CANCEL_AFTER_MS, SHOW_AFTER_MS, runWithProgress, useProgress } from '../../src/renderer/store/progress'

const GUIDE = readFileSync(join(__dirname, '../fixtures/studio-guide/ClipWorks User Guide.md'), 'utf8')

describe('export plan', () => {
  it('names the PDF after the title, safely for Windows', () => {
    expect(pdfName('ClipWorks User Guide')).toBe('ClipWorks User Guide.pdf')
    expect(pdfName('A/B: plan? "v2" ')).toBe('A B plan v2.pdf')
    expect(pdfName('Ends with dots...')).toBe('Ends with dots.pdf')
    expect(pdfName('   ')).toBe('Document.pdf')
    expect(pdfName('CON')).toBe('Document.pdf')
  })

  it('places bookmarks on reported pages and leaves out the ones with no page', () => {
    const items = [
      { id: 'a', title: 'Chapter 1', children: [{ id: 'a1', title: 'Install', children: [] }, { id: 'a2', title: 'Lost', children: [] }] },
      { id: 'b', title: 'Missing', children: [] }
    ]
    expect(flatIds(items)).toEqual(['a', 'a1', 'a2', 'b'])
    expect(placeOutline(items, { a: 3, a1: 4 })).toEqual([{ title: 'Chapter 1', page: 3, children: [{ title: 'Install', page: 4 }] }])
  })

  it('makes one bookmark per part with its section bands under it, from the guide', () => {
    const doc = parseTg(GUIDE)
    const spec = outlineSpec(doc)
    const parts = doc.blocks.filter((b) => b.type === 'part' || b.type === 'front').length
    expect(spec).toHaveLength(parts)
    expect(spec[0].title).toBe('Preface')
    expect(spec.some((p) => /^Chapter 1 - /.test(p.title))).toBe(true)
    expect(spec.some((p) => /^Appendix A - /.test(p.title))).toBe(true)
    const bands = doc.blocks.filter((b) => b.type === 'band' && doc.blocks.indexOf(b) > doc.blocks.findIndex((x) => x.type === 'front')).length
    expect(spec.reduce((n, p) => n + p.children.length, 0)).toBe(bands)
  })

  it('blocks export with one sentence when the style needs a release and the document has none', () => {
    const doc = parseTg(GUIDE)
    expect(exportBlocked(doc, GUIDE_STYLE)).toBeNull()
    const strict = { ...GUIDE_STYLE, name: 'Unit order', structure: { ...GUIDE_STYLE.structure, requiredMeta: [...GUIDE_STYLE.structure.requiredMeta, 'release'] } }
    expect(exportBlocked(doc, strict)).toBe('The Unit order style needs a release before it can be exported: pick Public or Unit in the Inspector, under Release.')
    const released = parseTg(GUIDE.replace('author:\n', 'author:\nrelease: unit\n').replace('author:\r\n', 'author:\r\nrelease: unit\r\n'))
    expect(exportBlocked(released, strict)).toBeNull()
  })
})

describe('progress', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    useProgress.setState({ jobs: [] })
  })

  it('shows the chip after 400 ms and offers Cancel after 2 s; Cancel aborts the job', async () => {
    let seen: AbortSignal | null = null
    const job = runWithProgress(
      'Exporting PDF',
      (signal) =>
        new Promise<string>((resolve, reject) => {
          seen = signal
          signal.addEventListener('abort', () => reject(new Error('Cancelled.')))
          setTimeout(() => resolve('done'), 10_000)
        }),
      { cancellable: true }
    )
    const caught = job.catch((e: Error) => e.message)
    expect(useProgress.getState().jobs[0].shown).toBe(false)
    await vi.advanceTimersByTimeAsync(SHOW_AFTER_MS)
    expect(useProgress.getState().jobs[0].shown).toBe(true)
    expect(useProgress.getState().jobs[0].offerCancel).toBe(false)
    await vi.advanceTimersByTimeAsync(CANCEL_AFTER_MS - SHOW_AFTER_MS)
    expect(useProgress.getState().jobs[0].offerCancel).toBe(true)
    useProgress.getState().jobs[0].cancel!()
    expect(seen!.aborted).toBe(true)
    expect(await caught).toBe('Cancelled.')
    expect(useProgress.getState().jobs).toEqual([])
  })

  it('never shows a job that ends within 400 ms, and offers no Cancel for one that can\'t be cancelled', async () => {
    const quick = runWithProgress('Quick', () => new Promise((r) => setTimeout(() => r(1), 300)))
    await vi.advanceTimersByTimeAsync(300)
    expect(await quick).toBe(1)
    expect(useProgress.getState().jobs).toEqual([])
    const slow = runWithProgress('Slow', () => new Promise((r) => setTimeout(() => r(2), 5000)))
    await vi.advanceTimersByTimeAsync(3000)
    expect(useProgress.getState().jobs[0]).toMatchObject({ shown: true, offerCancel: false, cancel: null })
    await vi.advanceTimersByTimeAsync(2000)
    expect(await slow).toBe(2)
  })
})
