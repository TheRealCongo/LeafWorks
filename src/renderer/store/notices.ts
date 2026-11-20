import { create } from 'zustand'
import { newId } from '@shared/ids'

export type NoticeKind = 'ok' | 'info' | 'warn' | 'error'

export interface NoticeAction {
  label: string
  run: () => void
}

export interface Notice {
  id: string
  kind: NoticeKind
  text: string
  action?: NoticeAction
}

export const useNotices = create<{ list: Notice[] }>(() => ({ list: [] }))

/** How long each kind stays up; errors stay until closed, because they say what to do next. */
const LIFETIME: Record<NoticeKind, number | null> = { ok: 4000, info: 5000, warn: 8000, error: null }
const MAX_SHOWN = 4

export function dismiss(id: string): void {
  useNotices.setState((s) => ({ list: s.list.filter((n) => n.id !== id) }))
}

/** Shows a short message above the status bar. Plain words, sentence case. Returns its id. */
export function notify(kind: NoticeKind, text: string, action?: NoticeAction): string {
  const id = newId('n_')
  useNotices.setState((s) => ({ list: [...s.list, { id, kind, text, action }].slice(-MAX_SHOWN) }))
  const ms = LIFETIME[kind]
  if (ms !== null) setTimeout(() => dismiss(id), ms)
  return id
}
