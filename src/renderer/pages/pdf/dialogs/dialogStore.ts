// Which Tools dialog is open. One at a time; opening another replaces it.
import { create } from 'zustand'

export type DialogSpec =
  | { kind: 'extract' | 'crop' | 'replace' | 'split' | 'marks' | 'sanitize' | 'properties' | 'export' | 'print' | 'redact' | 'signatures' | 'links' | 'taborder' | 'access'; docId: string }
  | { kind: 'field'; docId: string; name: string }
  | { kind: 'pdfa'; docId: string }
  | { kind: 'merge'; docId?: string }
  | { kind: 'searchfiles' }
  | { kind: 'ocr'; docId: string }
  | { kind: 'actions' }

export const useDialog = create<{ open: DialogSpec | null }>(() => ({ open: null }))

export const openDialog = (spec: DialogSpec): void => useDialog.setState({ open: spec })
export const closeDialog = (): void => useDialog.setState({ open: null })
