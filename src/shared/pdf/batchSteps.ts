// Saved actions: the steps and their names, and reading them back from settings. No PDF code here, so settings can
// load it; running the steps is in batch.ts.

export type NumberPlace = 'footer-center' | 'footer-right' | 'header-right'

export type BatchStep =
  | { op: 'reduce' }
  | { op: 'sanitize' }
  | { op: 'flatten' }
  | { op: 'rotate'; degrees: 90 | 180 | 270 }
  | { op: 'pageNumbers'; place: NumberPlace; text: string }
  | { op: 'watermark'; text: string }
  | { op: 'protect' }

export interface BatchAction {
  id: string
  name: string
  steps: BatchStep[]
}

export const STEP_LABEL: Record<BatchStep['op'], string> = {
  reduce: 'Reduce file size',
  sanitize: 'Remove hidden information',
  flatten: 'Flatten form fields',
  rotate: 'Rotate every page',
  pageNumbers: 'Add page numbers',
  watermark: 'Add a watermark',
  protect: 'Protect with a password'
}

/** The step as it starts when it is added. */
export function newStep(op: BatchStep['op']): BatchStep {
  if (op === 'rotate') return { op, degrees: 90 }
  if (op === 'pageNumbers') return { op, place: 'footer-center', text: 'Page {page} of {pages}' }
  if (op === 'watermark') return { op, text: 'DRAFT' }
  return { op }
}

export function stepLabel(s: BatchStep): string {
  if (s.op === 'rotate') return `Rotate every page ${s.degrees === 180 ? 'half a turn' : s.degrees === 90 ? 'right' : 'left'}`
  if (s.op === 'pageNumbers') return `Add page numbers "${s.text}" (${s.place === 'footer-center' ? 'bottom middle' : s.place === 'footer-right' ? 'bottom right' : 'top right'})`
  if (s.op === 'watermark') return `Add the watermark "${s.text}"`
  return STEP_LABEL[s.op]
}

/** Saved actions read back from settings: anything malformed is dropped, not trusted. */
export function cleanActions(raw: unknown): BatchAction[] {
  if (!Array.isArray(raw)) return []
  const out: BatchAction[] = []
  for (const a of raw) {
    const o = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>
    if (typeof o.id !== 'string' || typeof o.name !== 'string' || !o.name.trim() || !Array.isArray(o.steps)) continue
    const steps: BatchStep[] = []
    for (const s of o.steps) {
      const x = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>
      if (x.op === 'reduce' || x.op === 'sanitize' || x.op === 'flatten' || x.op === 'protect') steps.push({ op: x.op })
      else if (x.op === 'rotate' && (x.degrees === 90 || x.degrees === 180 || x.degrees === 270)) steps.push({ op: 'rotate', degrees: x.degrees })
      else if (x.op === 'pageNumbers' && (x.place === 'footer-center' || x.place === 'footer-right' || x.place === 'header-right') && typeof x.text === 'string' && x.text.trim()) steps.push({ op: 'pageNumbers', place: x.place, text: x.text })
      else if (x.op === 'watermark' && typeof x.text === 'string' && x.text.trim()) steps.push({ op: 'watermark', text: x.text })
    }
    if (steps.length) out.push({ id: o.id, name: o.name.trim(), steps })
    if (out.length === 50) break
  }
  return out
}
