// What the PDF page is set to: the tool, its colour, the layout, the selected pages. Nothing here is saved in a file.
import { create } from 'zustand'
import type { ShapeKind } from '@shared/pdf/annotate'
import type { PageWay } from '@shared/pdf/redact'

export type Tool = 'select' | 'highlight' | 'note' | 'text' | 'ink' | 'stamp' | 'signature' | 'redact' | 'fill' | 'field' | 'shape' | 'link' | 'edittext'
/** The kind of form field the Field tool adds (Forms tab, Add a field). */
export type FieldKind = 'text' | 'checkbox' | 'dropdown'
export type MarkVariant = 'highlight' | 'underline' | 'strike'
export type FillKind = 'text' | 'check' | 'cross' | 'date'
export type Layout = 'continuous' | 'single' | 'two-up'

// Yellow, blue, red and green are the CST colours (src/shared/pdf/cst.ts): cut, full, tighter, own guide.
export const MARK_COLORS = ['yellow', 'green', 'blue', 'red', 'pink', 'orange'] as const
export const TEXT_STAMPS = ['APPROVED', 'REVIEWED', 'DRAFT', 'NOT APPROVED'] as const

export const DEFAULT_REASONS = ['Privacy', 'Personal information', 'Security', 'Not for release']
const REASONS_KEY = 'press.redactReasons'

function loadReasons(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(REASONS_KEY) ?? 'null')
    const list = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : []
    return list.length ? list : DEFAULT_REASONS
  } catch {
    return DEFAULT_REASONS
  }
}

export interface PdfUi {
  tool: Tool
  variant: MarkVariant
  color: string
  inkWidth: number
  /** The stamp waiting to be placed: words or a picture. */
  stamp: { label?: string; image?: Uint8Array } | null
  /** The signature waiting to be placed. */
  signature: Uint8Array | null
  fill: FillKind
  fieldKind: FieldKind
  /** The shape the Shape tool draws. */
  shape: ShapeKind
  /** The reason new redaction marks get, and the editable list it is chosen from. */
  reason: string
  reasons: string[]
  showReasons: boolean
  layout: Layout
  coverAlone: boolean
  findOpen: boolean
  /** Words for the find bar to search for when it opens (Search many PDFs sets it). */
  findQuery: string
  focusMode: boolean
  thumbsTab: 'pages' | 'outline' | 'attachments' | 'layers'
  toolsTab: 'tools' | 'notes' | 'forms' | 'redact'
  /** Selected pages by PDF id, from 1. */
  selection: Record<string, number[]>
  /** Timings the last open took, for the large-file check. */
  metrics: { openStart: number; firstPageAt: number | null; firstPageMs: number | null; thumbsMs: number | null; path: string | null }
  /** How each marked page was redacted, by the id of the redacted copy that Apply redactions opened. */
  redactReport: Record<string, PageWay[]>
}

export const usePdfUi = create<PdfUi>(() => {
  const reasons = loadReasons()
  return {
    tool: 'select',
    variant: 'highlight',
    color: 'yellow',
    inkWidth: 2,
    stamp: null,
    signature: null,
    fill: 'text',
    fieldKind: 'text',
    shape: 'square',
    reason: reasons[0],
    reasons,
    showReasons: false,
    layout: 'continuous',
    coverAlone: false,
    findOpen: false,
    findQuery: '',
    focusMode: false,
    thumbsTab: 'pages',
    toolsTab: 'tools',
    selection: {},
    metrics: { openStart: 0, firstPageAt: null, firstPageMs: null, thumbsMs: null, path: null },
    redactReport: {}
  }
})

export const setUi = (p: Partial<PdfUi>): void => usePdfUi.setState(p)

export function setTool(tool: Tool): void {
  usePdfUi.setState((s) => ({ tool: s.tool === tool && tool !== 'select' ? 'select' : tool }))
}

export function setReasons(reasons: string[]): void {
  const clean = [...new Set(reasons.map((r) => r.trim()).filter(Boolean))]
  const list = clean.length ? clean : DEFAULT_REASONS
  try {
    localStorage.setItem(REASONS_KEY, JSON.stringify(list))
  } catch {
    // The list still works for this run.
  }
  usePdfUi.setState((s) => ({ reasons: list, reason: list.includes(s.reason) ? s.reason : list[0] }))
}

export function setSelection(docId: string, pages: number[]): void {
  usePdfUi.setState((s) => ({ selection: { ...s.selection, [docId]: [...new Set(pages)].sort((a, b) => a - b) } }))
}

export const selectedPages = (docId: string | null | undefined): number[] => (docId ? (usePdfUi.getState().selection[docId] ?? []) : [])
