// The notes in a PDF as one list: markup already in the file (read with pdf.js) and marks not yet written. The Notes tab
// lists them and Find can search their text.
import { isHighlight, type Mark } from '../../store/pdfs'
import type { Bridge } from './viewerBridge'

export interface Note {
  key: string
  page: number
  author: string
  kind: string
  text: string
  /** ISO date, or '' when the file doesn't say. */
  date: string
  /** Set for marks not yet written; they can be removed here. */
  markId?: string
  /** For a note in the file: its object ("12 0 R"), which a reply or a state names. */
  ref?: string
  /** For a reply: the object of the note it answers. */
  replyTo?: string | null
  /** The review state a state record sets ("Completed", "None"), on the record itself. */
  state?: string | null
}

/** pdf.js names an object "12R" (generation 0) or "12R2"; the file and pdf-lib say "12 0 R". */
export function refOf(id: string | null | undefined): string | null {
  const m = typeof id === 'string' ? /^(\d+)R(\d*)$/.exec(id) : null
  return m ? `${m[1]} ${m[2] || '0'} R` : null
}

export const KIND_LABEL: Record<string, string> = {
  highlight: 'Highlight',
  underline: 'Underline',
  strike: 'Strike-through',
  note: 'Note',
  text: 'Free text',
  ink: 'Ink',
  stamp: 'Stamp',
  square: 'Rectangle',
  circle: 'Oval',
  cloud: 'Cloud',
  line: 'Line',
  arrow: 'Arrow',
  Text: 'Note',
  Highlight: 'Highlight',
  Underline: 'Underline',
  StrikeOut: 'Strike-through',
  FreeText: 'Free text',
  Ink: 'Ink',
  Stamp: 'Stamp',
  Square: 'Rectangle',
  Circle: 'Oval',
  Line: 'Line'
}

function pdfDate(s: unknown): string {
  const m = typeof s === 'string' ? /D:(\d{4})(\d\d)(\d\d)(\d\d)?(\d\d)?(\d\d)?/.exec(s) : null
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4] ?? '00'}:${m[5] ?? '00'}:${m[6] ?? '00'}` : ''
}

export function pendingNotes(pending: Mark[]): Note[] {
  return pending.flatMap((m): Note[] => {
    if (m.kind === 'redact' || m.kind === 'signature' || m.kind === 'burn') return []
    const text = m.kind === 'note' || m.kind === 'text' ? m.text : isHighlight(m) ? (m.text ?? '') : m.kind === 'stamp' ? (m.label ?? 'Picture') : ''
    return [{ key: m.id, markId: m.id, page: m.page, author: m.author, kind: m.kind === 'shape' ? m.shape : m.kind, text, date: m.made }]
  })
}

/** The notes already in the file, read with pdf.js a few pages at a time. */
export async function fileNotes(bridge: Bridge, isLive: () => boolean, push: (n: Note[]) => void): Promise<void> {
  const kinds = new Set(['Text', 'Highlight', 'Underline', 'StrikeOut', 'FreeText', 'Ink', 'Stamp', 'Square', 'Circle', 'Line'])
  for (let n = 1; n <= bridge.doc.numPages && isLive(); n++) {
    const page = await bridge.doc.getPage(n)
    const annots = (await page.getAnnotations()) as {
      subtype: string
      id: string
      titleObj?: { str?: string }
      contentsObj?: { str?: string }
      modificationDate?: string
      creationDate?: string
      inReplyTo?: string | null
      state?: string | null
      stateModel?: string | null
    }[]
    page.cleanup()
    const found = annots
      .filter((a) => kinds.has(a.subtype))
      .map(
        (a): Note => ({
          key: `f${n}-${a.id}`,
          page: n,
          author: a.titleObj?.str ?? '',
          kind: a.subtype,
          text: a.contentsObj?.str ?? '',
          date: pdfDate(a.modificationDate ?? a.creationDate),
          ref: refOf(a.id) ?? undefined,
          replyTo: refOf(a.inReplyTo),
          state: a.stateModel === 'Review' || a.stateModel === null || a.stateModel === undefined ? (a.state ?? null) : null
        })
      )
    if (found.length) push(found)
  }
}
