import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { preflightSource } from '@shared/preflight/source'
import { PAPER_STYLE } from '@shared/styles/manifest'
import { getMeta } from '@shared/tg/model'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { attendees, buildMinutes, markBands, mmss, speakerName, type TranscriptPayload } from '@shared/suite/minutes'

const TEMPLATE = readFileSync(join(__dirname, '../../../resources/templates/minutes.md'), 'utf8')

const sample: TranscriptPayload = {
  kind: 'transcript',
  from: 'scribe',
  title: 'Platoon sync',
  recorded: '2026-10-18T19:30:00Z',
  lines: [
    { t: 3, speaker: 'system', text: 'Recording started.' },
    { t: 5, speaker: 'Alex', text: 'Welcome, everyone.' },
    { t: 12.8, speaker: 'Hawk', text: 'Ready on my side.' },
    { t: 61, speaker: 'Alex', text: 'First topic: the convoy route.' },
    { t: 75, speaker: 'Hawk', text: 'Route Blue is  clear.' },
    { t: 130, speaker: 'Raven', text: 'Second topic:\nthe radio plan.' },
    { t: 3725, speaker: 'Alex', text: 'Closing.' }
  ],
  marks: [
    { t: 60, label: 'Convoy route' },
    { t: 125, label: 'Radio plan' },
    { t: 3700, label: '' }
  ]
}

const build = (p: TranscriptPayload = sample): string => buildMinutes(p, TEMPLATE, { author: 'Alex' })
const heads = (text: string): string[] => text.split('\n').filter((l) => /^#{1,2} /.test(l))

describe('the Minutes builder', () => {
  it('takes the title and date from the payload, and the author from the options', () => {
    const doc = parseTg(build())
    expect(getMeta(doc, 'title')).toBe('Platoon sync')
    expect(getMeta(doc, 'date')).toBe('18 October 2026')
    expect(getMeta(doc, 'author')).toBe('Alex')
    expect(getMeta(doc, 'template')).toBeUndefined()
    expect(getMeta(doc, 'style')).toBe('paper')
    expect(build()).toContain('\n## Platoon sync\n\n**Date:** 18 October 2026\n')
  })

  it('lists the distinct speakers, in the order they first speak, and leaves out the system notes', () => {
    expect(attendees(sample.lines)).toEqual(['Alex', 'Hawk', 'Raven'])
    expect(build()).toContain('**Attendees:** Alex, Hawk, Raven\n')
  })

  it("shows Scribe's own speaker words as names", () => {
    expect(['you', 'call', 'system', ' ', 'Dr. *Who*'].map(speakerName)).toEqual(['You', 'Call', 'Note', 'Speaker', 'Dr. Who'])
    expect(attendees([{ t: 1, speaker: 'you', text: 'a' }, { t: 2, speaker: 'call', text: 'b' }, { t: 3, speaker: 'you', text: 'c' }])).toEqual(['You', 'Call'])
  })

  it('makes one band per mark, holding the lines from that mark up to the next', () => {
    const text = build()
    const [, rest] = text.split('## Convoy route\n')
    expect(rest.split('## Radio plan')[0]).toBe(
      '\n**Alex** (01:01) First topic: the convoy route.\n\n**Hawk** (01:15) Route Blue is clear.\n\n'
    )
    const radio = text.split('## Radio plan\n')[1].split('## Mark at')[0]
    expect(radio).toBe('\n**Raven** (02:10) Second topic: the radio plan.\n\n')
    // A mark with no label is named by its time; the last mark runs to the end, and minutes keep counting past 59.
    expect(text).toContain('## Mark at 61:40\n\n**Alex** (62:05) Closing.\n')
  })

  it('puts the lines before the first mark in a band of their own', () => {
    const text = build()
    expect(text).toContain('## Before the first mark\n\n**Note** (00:03) Recording started.\n\n**Alex** (00:05) Welcome, everyone.\n\n**Hawk** (00:12) Ready on my side.\n')
    expect(heads(text).indexOf('## Before the first mark')).toBeLessThan(heads(text).indexOf('## Convoy route'))
  })

  it('writes the full transcript as Appendix A, whatever the marks are', () => {
    const text = build()
    const appendix = text.split('# Appendix A - Transcript\n<!-- header: Transcript -->\n')[1]
    expect(appendix).toBeDefined()
    expect(appendix.trim().split('\n\n')).toEqual([
      'The full transcript, as sent from VoxWorks.',
      '**Note** (00:03) Recording started.',
      '**Alex** (00:05) Welcome, everyone.',
      '**Hawk** (00:12) Ready on my side.',
      '**Alex** (01:01) First topic: the convoy route.',
      '**Hawk** (01:15) Route Blue is clear.',
      '**Raven** (02:10) Second topic: the radio plan.',
      '**Alex** (62:05) Closing.'
    ])
    const doc = parseTg(text)
    const parts = doc.blocks.filter((b) => b.type === 'part')
    expect(parts).toHaveLength(1)
    expect(parts[0]).toMatchObject({ kind: 'appendix', num: 'A', title: 'Transcript' })
  })

  it('keeps the template\'s other sections in order: Decisions and Action items come before the marks', () => {
    expect(heads(build())).toEqual([
      '## Platoon sync',
      '## Decisions',
      '## Action items',
      '## Before the first mark',
      '## Convoy route',
      '## Radio plan',
      '## Mark at 61:40',
      '# Appendix A - Transcript'
    ])
  })

  it('keeps the Notes section when there are no marks, and sorts lines and marks by time', () => {
    const text = build({ ...sample, marks: [] })
    expect(heads(text)).toEqual(['## Platoon sync', '## Decisions', '## Action items', '## Notes', '# Appendix A - Transcript'])
    const shuffled = build({ ...sample, lines: [...sample.lines].reverse(), marks: [...sample.marks].reverse() })
    expect(shuffled).toBe(build())
  })

  it('copes with an empty transcript and with a recorded date it cannot read', () => {
    const text = buildMinutes({ ...sample, lines: [], marks: [], recorded: 'last Tuesday' }, TEMPLATE, { today: new Date(2026, 0, 2) })
    expect(text).toContain('**Date:** last Tuesday')
    expect(text).toContain('**Attendees:** Write the names of the people who were there.')
    expect(text).toContain('No lines were sent.')
    expect(buildMinutes({ ...sample, lines: [], marks: [], recorded: '' }, TEMPLATE, { today: new Date(2026, 0, 2) })).toContain('**Date:** 2 January 2026')
  })

  it('ignores lines with no text and takes asterisks out of names and labels, which would break the markup', () => {
    const text = build({
      ...sample,
      lines: [{ t: 1, speaker: 'A*B', text: 'Hello' }, { t: 2, speaker: 'Quiet', text: '   ' }],
      marks: [{ t: 0, label: '**Loud** label' }]
    })
    expect(text).toContain('**AB** (00:01) Hello')
    expect(text).not.toContain('Quiet')
    expect(text).toContain('## Loud label\n')
  })

  it('makes a document with zero preflight errors under Paper that writes back the same text', () => {
    for (const p of [sample, { ...sample, marks: [] }, { ...sample, lines: [], marks: [] }]) {
      const text = build(p)
      const doc = parseTg(text)
      const r = preflightSource(doc, { style: PAPER_STYLE })
      expect(r.issues.filter((i) => i.severity !== 'info').map((i) => `${i.code}: ${i.message}`)).toEqual([])
      expect(serializeTg(doc)).toBe(text)
    }
  })

  it('works with a template that has CRLF line endings, and returns LF', () => {
    const text = buildMinutes(sample, TEMPLATE.replace(/\r?\n/g, '\r\n'), { author: 'Alex' })
    expect(text).not.toContain('\r')
    expect(text).toBe(build())
  })

  it('says what is missing from a template that does not have the headings it fills in', () => {
    expect(() => buildMinutes(sample, '---\ntitle: x\n---\n\nNothing.\n')).toThrow(/Attendees line/)
    expect(() => buildMinutes(sample, '**Attendees:** x\n\n## Notes\n')).toThrow(/Appendix A/)
    expect(() => buildMinutes(sample, '**Attendees:** x\n\n# Appendix A - T\n\n## Notes\n')).toThrow(/after Appendix A/)
  })

  it('counts minutes past 59 and drops the fraction of a second', () => {
    expect([0, 5.9, 61, 3599, 3600, 4500.5].map(mmss)).toEqual(['00:00', '00:05', '01:01', '59:59', '60:00', '75:00'])
  })

  it('markBands is empty without marks', () => {
    expect(markBands({ lines: sample.lines, marks: [] })).toEqual([])
  })
})
