import { describe, expect, it } from 'vitest'
import { emptySidecar, isEmptySidecar, parseSidecar, serializeSidecar, sidecarPathFor, validateSidecar, type Sidecar } from '@shared/review/sidecar'

const author = { id: 'agent:claude', name: 'Claude Code', color: '#d97757', kind: 'agent' as const }
const suggestion = { id: 's_1', author, kind: 'text', anchor: { quote: 'dawn', prefix: 'at ', suffix: '.' }, markdown: 'dusk', createdAt: '2026-10-18T10:00:00Z', status: 'open' }
const thread = { id: 't_1', anchor: { quote: 'dawn', prefix: '', suffix: '' }, comments: [{ id: 'c_1', author, text: 'Why?', createdAt: '2026-10-18T10:00:00Z', mentions: [] }] }

describe('the sidecar', () => {
  it('is named after the document, with either kind of separator', () => {
    expect(sidecarPathFor('C:\\Docs\\Guide.md')).toBe('C:\\Docs\\Guide.press.json')
    expect(sidecarPathFor('/docs/Guide.MD')).toBe('/docs/Guide.press.json')
  })

  it('empty means nothing to keep, so the file is deleted rather than written', () => {
    expect(isEmptySidecar(emptySidecar())).toBe(true)
    expect(isEmptySidecar({ ...emptySidecar(), suggestions: [suggestion as never] })).toBe(false)
    expect(isEmptySidecar({ ...emptySidecar(), export: { style: 'guide' } })).toBe(false)
  })

  it('keeps what it knows and writes it back the same', () => {
    const { sidecar, warnings } = validateSidecar({ format: 'press-sidecar', version: 1, threads: [thread], suggestions: [suggestion], figures: {} })
    expect(warnings).toEqual([])
    expect(sidecar.suggestions[0]).toMatchObject({ id: 's_1', kind: 'text', status: 'open', markdown: 'dusk' })
    expect(sidecar.threads[0].comments[0].text).toBe('Why?')
    const again = parseSidecar(serializeSidecar(sidecar))
    expect(again.sidecar).toEqual(sidecar)
    expect(serializeSidecar(sidecar).endsWith('\n')).toBe(true)
  })

  it('drops unknown fields and skips bad entries, listing them as warnings', () => {
    const { sidecar, warnings } = validateSidecar({
      format: 'press-sidecar',
      version: 1,
      surprise: true,
      threads: [thread, { id: 'broken' }],
      suggestions: [{ ...suggestion, extra: 1 }, { id: 's_2', kind: 'nonsense' }, 'not an object'],
      figures: {}
    })
    expect(sidecar.threads).toHaveLength(1)
    expect(sidecar.suggestions).toHaveLength(1)
    expect('extra' in sidecar.suggestions[0]).toBe(false)
    expect('surprise' in sidecar).toBe(false)
    expect(warnings.length).toBeGreaterThanOrEqual(3)
  })

  it('never throws, whatever the file holds', () => {
    for (const raw of [null, 42, 'text', [], {}, { threads: 5 }, { suggestions: { a: 1 } }]) {
      const r = validateSidecar(raw)
      expect(r.sidecar.format).toBe('press-sidecar')
      expect(Array.isArray(r.sidecar.threads)).toBe(true)
    }
    for (const src of ['', '{', 'null', '[1,2]', '\uFEFF{"threads": []}']) {
      expect(() => parseSidecar(src)).not.toThrow()
    }
    const bad = parseSidecar('{ not json')
    expect(bad.sidecar).toEqual(emptySidecar())
    expect(bad.warnings.length).toBeGreaterThan(0)
  })

  it('keeps a span on a suggestion that covers more than one block', () => {
    const s: Sidecar = validateSidecar({ format: 'press-sidecar', version: 1, threads: [], suggestions: [{ ...suggestion, kind: 'delete', markdown: '', span: 3 }], figures: {} }).sidecar
    expect(s.suggestions[0].span).toBe(3)
  })
})
