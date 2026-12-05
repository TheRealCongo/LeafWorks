/**
 * Long operations (pagination, export, opening a big file). Anything still running after 400 ms shows the progress
 * chip in the bottom bar; after 2 s a cancellable one offers Cancel. Cancel aborts the job's signal; the job must then
 * leave no partial file and no change to the document.
 */
import { create } from 'zustand'
import { newId } from '@shared/ids'

export interface Job {
  id: string
  label: string
  /** Shown in the chip (after 400 ms). */
  shown: boolean
  /** Cancel is offered (after 2 s, cancellable jobs only). */
  offerCancel: boolean
  cancel: (() => void) | null
}

export const SHOW_AFTER_MS = 400
export const CANCEL_AFTER_MS = 2000

export const useProgress = create<{ jobs: Job[] }>(() => ({ jobs: [] }))

function patch(id: string, p: Partial<Job>): void {
  useProgress.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...p } : j)) }))
}

/** The error a cancelled job rejects with. */
export class Cancelled extends Error {
  constructor() {
    super('Cancelled.')
    this.name = 'Cancelled'
  }
}

/**
 * Runs `fn` as a job. With `cancellable`, Cancel aborts the signal it gets. `relabel` changes the chip's text while
 * the job runs ("Recognizing text: page 2 of 5").
 */
export async function runWithProgress<T>(label: string, fn: (signal: AbortSignal, relabel: (text: string) => void) => Promise<T>, opts: { cancellable?: boolean } = {}): Promise<T> {
  const id = newId('j_')
  const ctl = new AbortController()
  useProgress.setState((s) => ({ jobs: [...s.jobs, { id, label, shown: false, offerCancel: false, cancel: opts.cancellable ? () => ctl.abort() : null }] }))
  const show = setTimeout(() => patch(id, { shown: true }), SHOW_AFTER_MS)
  const offer = opts.cancellable ? setTimeout(() => patch(id, { offerCancel: true }), CANCEL_AFTER_MS) : null
  try {
    return await fn(ctl.signal, (text) => patch(id, { label: text }))
  } finally {
    clearTimeout(show)
    if (offer) clearTimeout(offer)
    useProgress.setState((s) => ({ jobs: s.jobs.filter((j) => j.id !== id) }))
  }
}
