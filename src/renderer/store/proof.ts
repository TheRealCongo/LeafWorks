/**
 * The Proof page's state, per document: the last pagination (pages, layout issues, anchors) and the last export.
 * Building the HTML and sheets for a document lives here too, so the Pages pane and Export use the same input.
 */
import { create } from 'zustand'
import type { PressDoc } from '@shared/tg/model'
import { toHtml } from '@shared/tg/html'
import { styleForDoc, type StyleManifest } from '@shared/styles/manifest'
import { GENERATED_URL, generatedCss, type Sheet } from '@shared/styles/sheets'
import type { ExportOutlineItem, ExportResult } from '@shared/api'
import { exportBlocked, outlineSpec } from '@shared/exportRequest'

export interface LayoutIssue {
  code: string
  severity: 'error' | 'warning'
  page: number
  id: string | null
  message: string
}

export interface ProofEntry {
  pages: number | null
  ms: number
  layout: LayoutIssue[]
  error: string | null
  exported: ExportResult | null
  /** Export options, kept per document for this session. */
  bookmarks: boolean
  tagged: boolean
}

const EMPTY: ProofEntry = { pages: null, ms: 0, layout: [], error: null, exported: null, bookmarks: true, tagged: true }

export const useProof = create<{ byDoc: Record<string, ProofEntry> }>(() => ({ byDoc: {} }))

export function proofOf(docId: string | null): ProofEntry {
  return (docId && useProof.getState().byDoc[docId]) || EMPTY
}

export function patchProof(docId: string, p: Partial<ProofEntry>): void {
  useProof.setState((s) => ({ byDoc: { ...s.byDoc, [docId]: { ...(s.byDoc[docId] ?? EMPTY), ...p } } }))
}

export function useProofOf(docId: string | null): ProofEntry {
  return useProof((s) => (docId && s.byDoc[docId]) || EMPTY)
}

const sheetCache = new Map<string, Promise<string>>()

/** The style's print.css, fetched once per style. */
export function printCss(style: StyleManifest): Promise<string> {
  let p = sheetCache.get(style.id)
  if (!p) {
    p = fetch(`press-res://styles/${style.id}/print.css`).then((r) => {
      if (!r.ok) throw new Error(`The style ${style.name} has no page styles (print.css).`)
      return r.text()
    })
    p.catch(() => sheetCache.delete(style.id))
    sheetCache.set(style.id, p)
  }
  return p
}

/** Forgets the fetched print.css files, so the next layout reads them again (Library › Styles › Reload). */
export function forgetPrintCss(): void {
  sheetCache.clear()
}

export interface Built {
  style: StyleManifest
  html: string
  sheets: Sheet[]
  /** Ids whose pages the outline needs. */
  ids: string[]
  outline: OutlineSpec[]
}

export type OutlineSpec = ExportOutlineItem

export { outlineSpec }

/** The HTML and sheets for a document, ready for paginate() or the render window. */
export async function buildFor(doc: PressDoc, alt: Record<string, string> = {}): Promise<Built> {
  const style = styleForDoc(doc)
  const html = toHtml(doc, style)
  void alt
  const sheets: Sheet[] = [
    { url: `press-res://styles/${style.id}/print.css`, text: await printCss(style) },
    { url: GENERATED_URL, text: generatedCss(style, doc) }
  ]
  const outline = outlineSpec(doc)
  const ids = outline.flatMap((o) => [o.id, ...o.children.map((c) => c.id)])
  return { style, html, sheets, ids, outline }
}

export { exportBlocked }
