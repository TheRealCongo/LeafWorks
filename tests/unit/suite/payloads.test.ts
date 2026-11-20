import { describe, expect, it } from 'vitest'
import { validatePayload, MAX_LINES } from '@shared/suite/payloads'

const transcript = {
  kind: 'transcript',
  from: 'scribe',
  title: 'Platoon sync',
  recorded: '2026-10-18T19:30:00Z',
  lines: [{ t: 1.5, speaker: 'Alex', text: 'Hello.' }],
  marks: [{ t: 0, label: 'Start' }]
}
const planner = { app: 'planner', board: 'b1', frame: 'f1' }
const studio = { app: 'studio', project: 'p1', timecode: '00:01:02:03' }
const figure = { kind: 'figure', from: 'planner', png: 'frame.png', caption: 'Route Blue', source: planner }

const bad = (raw: unknown): string => {
  const r = validatePayload(raw)
  if (r.ok) throw new Error('expected a refusal')
  return r.error
}

describe('payload validation', () => {
  it('accepts a transcript and returns it as it is', () => {
    const r = validatePayload(transcript)
    expect(r).toEqual({ ok: true, payload: transcript })
  })

  it('accepts a transcript with no marks field, an empty one, and a time of 0', () => {
    const { marks: _marks, ...noMarks } = transcript
    expect(validatePayload(noMarks)).toMatchObject({ ok: true, payload: { marks: [] } })
    expect(validatePayload({ ...transcript, lines: [], marks: [] })).toMatchObject({ ok: true })
  })

  it('names what is wrong with a transcript', () => {
    expect(bad({ ...transcript, from: 'planner' })).toMatch(/must come from scribe/)
    expect(bad({ ...transcript, title: '  ' })).toMatch(/no title/)
    expect(bad({ ...transcript, title: 4 })).toMatch(/no title/)
    expect(bad({ ...transcript, recorded: undefined })).toMatch(/recorded date/)
    expect(bad({ ...transcript, lines: 'text' })).toMatch(/no lines/)
    expect(bad({ ...transcript, lines: [{ t: 1, speaker: 'a', text: 'b' }, { t: -1, speaker: 'a', text: 'b' }] })).toMatch(/Line 2/)
    expect(bad({ ...transcript, lines: [{ t: NaN, speaker: 'a', text: 'b' }] })).toMatch(/Line 1/)
    expect(bad({ ...transcript, lines: [{ t: 1, speaker: 'a' }] })).toMatch(/Line 1/)
    expect(bad({ ...transcript, marks: 'x' })).toMatch(/marks must be a list/)
    expect(bad({ ...transcript, marks: [{ t: 'soon', label: 'a' }] })).toMatch(/Mark 1/)
    expect(bad({ ...transcript, marks: [{ t: 1 }] })).toMatch(/Mark 1/)
  })

  it('refuses a transcript with too many lines', () => {
    const lines = Array.from({ length: MAX_LINES + 1 }, () => ({ t: 0, speaker: 'a', text: 'b' }))
    expect(bad({ ...transcript, lines })).toMatch(/too many/)
  })

  it('accepts a figure from Planner or Studio, with a caption or without', () => {
    expect(validatePayload(figure)).toEqual({ ok: true, payload: figure })
    const still = { kind: 'figure', from: 'studio', png: 'C:\\Users\\Me\\still.png', source: studio }
    expect(validatePayload(still)).toEqual({ ok: true, payload: { ...still, caption: '' } })
    expect(validatePayload({ ...figure, source: { ...planner, workspace: 'W' } })).toMatchObject({ ok: true, payload: { source: { workspace: 'W' } } })
  })

  it('refuses a figure whose source is missing, malformed or from the other app', () => {
    expect(bad({ ...figure, from: 'scribe' })).toMatch(/planner or studio/)
    expect(bad({ ...figure, png: '' })).toMatch(/no PNG path/)
    expect(bad({ ...figure, png: 3 })).toMatch(/no PNG path/)
    expect(bad({ ...figure, caption: 5 })).toMatch(/caption must be text/)
    expect(bad({ ...figure, source: undefined })).toMatch(/no source/)
    expect(bad({ ...figure, source: { app: 'planner', board: 'b' } })).toMatch(/board and a frame/)
    expect(bad({ ...figure, source: studio })).toMatch(/from planner, but its source is from studio/)
    expect(bad({ ...figure, from: 'studio', source: { app: 'studio', project: 'p' } })).toMatch(/project and a timecode/)
  })

  it('accepts a pdf and an open payload', () => {
    const pdf = { kind: 'pdf', from: 'press', path: 'C:\\Docs\\Order.pdf', title: 'Order' }
    expect(validatePayload(pdf)).toEqual({ ok: true, payload: pdf })
    expect(validatePayload({ kind: 'open', path: 'C:\\Docs\\Order.md' })).toEqual({ ok: true, payload: { kind: 'open', path: 'C:\\Docs\\Order.md' } })
    expect(validatePayload({ kind: 'open', path: 'a.md', at: '3-12' })).toEqual({ ok: true, payload: { kind: 'open', path: 'a.md', at: '3-12' } })
    expect(bad({ kind: 'pdf', from: 'planner', path: 'a.pdf', title: 't' })).toMatch(/from press/)
    expect(bad({ kind: 'pdf', from: 'press', path: '', title: 't' })).toMatch(/no path/)
    expect(bad({ kind: 'pdf', from: 'press', path: 'a.pdf' })).toMatch(/no title/)
    expect(bad({ kind: 'open', path: 'a.md', at: 3 })).toMatch(/"at" must be text/)
    expect(bad({ kind: 'open' })).toMatch(/no path/)
  })

  it('drops fields it does not know', () => {
    const r = validatePayload({ ...figure, secret: 'x', source: { ...planner, extra: 1 } })
    expect(r).toEqual({ ok: true, payload: figure })
  })

  it('refuses anything else, and never throws', () => {
    expect(bad({ kind: 'launch', path: 'calc.exe' })).toMatch(/not a payload kind/)
    expect(bad({})).toMatch(/no kind/)
    for (const raw of [null, undefined, 42, 'text', [], [transcript], true]) expect(validatePayload(raw).ok).toBe(false)
    expect(bad(null)).toMatch(/not a JSON object/)
  })
})
