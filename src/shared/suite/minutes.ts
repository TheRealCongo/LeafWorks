// The Minutes builder: a Scribe transcript becomes a TG document made from the built-in `minutes` template.
//
//   title and date      from the payload (the date as the guides write it, from `recorded`)
//   Attendees           the distinct speakers, in the order they first speak ("system" lines are notes, not people)
//   one ## band         per mark, labelled with the mark, holding the lines from that mark up to the next one as
//                       paragraphs `**Speaker** (mm:ss) text`; lines before the first mark go in a band of their own
//   Appendix A          the full transcript, in the same line form
//
// Pure: the caller reads the template file and opens the text as a new, unsaved document.

import { fillTemplate, longDate, longDateFrom } from '../templates'
import type { Payload } from './link'

export type TranscriptPayload = Extract<Payload, { kind: 'transcript' }>

export interface MinutesOptions {
  /** Fills the template's {{author}}; the sender's name. */
  author?: string
  /** What "today" is when the payload's recorded date can't be read. */
  today?: Date
}

/** The name Press shows for one of Scribe's speaker values (`you`, `call`, `system` are Scribe's own words). */
export function speakerName(speaker: string): string {
  const s = speaker.trim()
  if (!s) return 'Speaker'
  if (s === 'you') return 'You'
  if (s === 'call') return 'Call'
  if (s === 'system') return 'Note'
  return s.replace(/\*/g, '')
}

/** Seconds as `mm:ss`; the minutes keep counting past 59 (75:03). */
export function mmss(t: number): string {
  const total = Math.max(0, Math.floor(t))
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

/** The distinct people who spoke, in order of first appearance (by time, not by the order the lines were sent). */
export function attendees(lines: TranscriptPayload['lines']): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const l of spoken(lines)) {
    if (l.speaker.trim() === 'system') continue
    const name = speakerName(l.speaker)
    if (!seen.has(name)) {
      seen.add(name)
      out.push(name)
    }
  }
  return out
}

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim()

function paragraph(l: { t: number; speaker: string; text: string }): string {
  return `**${speakerName(l.speaker)}** (${mmss(l.t)}) ${oneLine(l.text)}`
}

/** The spoken lines in time order (a stable sort, so lines at the same second keep their order). */
function spoken(lines: TranscriptPayload['lines']): TranscriptPayload['lines'] {
  return lines.filter((l) => oneLine(l.text)).map((l, i) => ({ l, i })).sort((a, b) => a.l.t - b.l.t || a.i - b.i).map((x) => x.l)
}

/** The `##` bands of the discussion: the lines before the first mark, then one band per mark. */
export function markBands(p: Pick<TranscriptPayload, 'lines' | 'marks'>): string[] {
  const lines = spoken(p.lines)
  const marks = p.marks.map((m, i) => ({ m, i })).sort((a, b) => a.m.t - b.m.t || a.i - b.i).map((x) => x.m)
  if (!marks.length) return []
  const out: string[] = []
  const before = lines.filter((l) => l.t < marks[0].t)
  if (before.length) out.push('## Before the first mark', '', ...before.flatMap((l) => [paragraph(l), '']))
  marks.forEach((m, k) => {
    const end = k + 1 < marks.length ? marks[k + 1].t : Infinity
    const label = oneLine(m.label).replace(/\*/g, '') || `Mark at ${mmss(m.t)}`
    out.push(`## ${label}`, '', ...lines.filter((l) => l.t >= m.t && l.t < end).flatMap((l) => [paragraph(l), '']))
  })
  return out
}

function indexOf(lines: string[], re: RegExp, what: string): number {
  const at = lines.findIndex((l) => re.test(l))
  if (at < 0) throw new Error(`The minutes template has no ${what}, so the transcript can't be put into it.`)
  return at
}

/**
 * The text of a Minutes document. `template` is the text of `resources/templates/minutes.md` and keeps its shape:
 * the Notes section gives way to the mark bands (and stays as it is when there are no marks), and the body of
 * Appendix A becomes the transcript. Lines end with "\n". Throws when the template lacks the Attendees line, the
 * Notes band or Appendix A.
 */
export function buildMinutes(p: TranscriptPayload, template: string, opts: MinutesOptions = {}): string {
  const date = longDateFrom(p.recorded) ?? (oneLine(p.recorded) || longDate(opts.today ?? new Date()))
  const filled = fillTemplate(template, { title: oneLine(p.title), date, author: oneLine(opts.author ?? '') })
  const lines = filled.replace(/^\uFEFF/, '').split(/\r?\n/)

  const people = attendees(p.lines)
  const who = indexOf(lines, /^\*\*Attendees:\*\*/, 'Attendees line')
  if (people.length) lines[who] = `**Attendees:** ${people.join(', ')}`

  const appendix = indexOf(lines, /^#\s+Appendix A\b/, 'Appendix A')
  const notes = indexOf(lines, /^##\s+Notes\s*$/, 'Notes band')
  if (notes > appendix) throw new Error("The minutes template has its Notes band after Appendix A, so the transcript can't be put into it.")

  // Appendix A: its heading and header comment stay, then an opening line and the transcript.
  const header = lines[appendix + 1] !== undefined && /^<!--\s*header:/.test(lines[appendix + 1]) ? appendix + 2 : appendix + 1
  const all = spoken(p.lines)
  const transcript = all.length ? all.map(paragraph) : ['No lines were sent.']
  const tail = ['', 'The full transcript, as sent from VoxWorks.', '', ...transcript.flatMap((t) => [t, ''])]
  const bands = markBands(p)
  const before = bands.length ? [...lines.slice(0, notes), ...bands, ...lines.slice(appendix, header)] : lines.slice(0, header)
  return [...before, ...tail].join('\n').replace(/\n+$/, '\n')
}
