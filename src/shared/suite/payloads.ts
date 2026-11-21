// Payload validation: what arrives in the inbox (or from BaseWorks) is untrusted JSON. validatePayload turns it into a
// Payload or says, in a sentence, what is wrong with it. It never throws.

import { validateSidecar, type FigureSource } from '../review/sidecar'
import type { Payload } from './link'

export type PayloadCheck = { ok: true; payload: Payload } | { ok: false; error: string }

/** A transcript longer than this is refused: it is far past a day of talking, and likely a mistake. */
export const MAX_LINES = 100_000
export const MAX_MARKS = 5_000

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : null)
const str = (v: unknown): v is string => typeof v === 'string'
const time = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

const KINDS = ['transcript', 'figure', 'pdf', 'open']

function fail(error: string): PayloadCheck {
  return { ok: false, error }
}

/** The source of a figure, checked by the sidecar's own reader, and the app it names must be the sender. */
function figureSource(raw: unknown, from: 'planner' | 'studio'): FigureSource | string {
  if (!obj(raw)) return 'The figure has no source. Send the frame or still again from the app it came from.'
  const { sidecar } = validateSidecar({ figures: { source: raw } })
  const source = sidecar.figures['source']
  if (!source) {
    return from === 'planner'
      ? "The figure's source isn't a RoadWorks frame (it needs a board and a frame)."
      : "The figure's source isn't a ClipWorks still (it needs a project and a timecode)."
  }
  if (source.app !== from) return `The figure says it is from ${from}, but its source is from ${source.app}.`
  return source
}

export function validatePayload(raw: unknown): PayloadCheck {
  const o = obj(raw)
  if (!o) return fail('The payload is not a JSON object.')
  if (!str(o.kind)) return fail(`The payload has no kind. It must be one of ${KINDS.join(', ')}.`)

  switch (o.kind) {
    case 'transcript': {
      if (o.from !== 'scribe') return fail('A transcript payload must come from scribe.')
      if (!str(o.title) || !o.title.trim()) return fail('The transcript has no title.')
      if (!str(o.recorded)) return fail('The transcript has no recorded date.')
      if (!Array.isArray(o.lines)) return fail('The transcript has no lines.')
      if (o.lines.length > MAX_LINES) return fail(`The transcript has more than ${MAX_LINES} lines, which is too many to open.`)
      const lines: { t: number; speaker: string; text: string }[] = []
      for (let k = 0; k < o.lines.length; k++) {
        const l = obj(o.lines[k])
        if (!l || !time(l.t) || !str(l.speaker) || !str(l.text)) {
          return fail(`Line ${k + 1} of the transcript needs a time in seconds (t), a speaker and some text.`)
        }
        lines.push({ t: l.t, speaker: l.speaker, text: l.text })
      }
      const marksIn = o.marks === undefined ? [] : o.marks
      if (!Array.isArray(marksIn)) return fail('The transcript marks must be a list.')
      if (marksIn.length > MAX_MARKS) return fail(`The transcript has more than ${MAX_MARKS} marks, which is too many to open.`)
      const marks: { t: number; label: string }[] = []
      for (let k = 0; k < marksIn.length; k++) {
        const m = obj(marksIn[k])
        if (!m || !time(m.t) || !str(m.label)) return fail(`Mark ${k + 1} of the transcript needs a time in seconds (t) and a label.`)
        marks.push({ t: m.t, label: m.label })
      }
      return { ok: true, payload: { kind: 'transcript', from: 'scribe', title: o.title, recorded: o.recorded, lines, marks } }
    }
    case 'figure': {
      if (o.from !== 'planner' && o.from !== 'studio') return fail('A figure payload must come from planner or studio.')
      if (!str(o.png) || !o.png.trim() || o.png.includes('\0')) return fail('The figure has no PNG path.')
      if (o.caption !== undefined && !str(o.caption)) return fail('The figure caption must be text.')
      const source = figureSource(o.source, o.from)
      if (typeof source === 'string') return fail(source)
      return { ok: true, payload: { kind: 'figure', from: o.from, png: o.png, caption: str(o.caption) ? o.caption : '', source } }
    }
    case 'pdf': {
      if (o.from !== 'press') return fail('A pdf payload must come from press.')
      if (!str(o.path) || !o.path.trim() || o.path.includes('\0')) return fail('The PDF payload has no path.')
      if (!str(o.title)) return fail('The PDF payload has no title.')
      return { ok: true, payload: { kind: 'pdf', from: 'press', path: o.path, title: o.title } }
    }
    case 'open': {
      if (!str(o.path) || !o.path.trim() || o.path.includes('\0')) return fail('The open payload has no path.')
      if (o.at !== undefined && !str(o.at)) return fail('The open payload\'s "at" must be text, such as 3-12.')
      return { ok: true, payload: o.at === undefined ? { kind: 'open', path: o.path } : { kind: 'open', path: o.path, at: o.at } }
    }
    default:
      return fail(`"${o.kind}" is not a payload kind LeafWorks knows. It must be one of ${KINDS.join(', ')}.`)
  }
}
