// How the rest of the PDF page reaches the viewer that is on screen: its pdf.js document (for thumbnails, form
// values, redaction pictures), the PDFViewer (for page geometry) and the event bus. One viewer serves the focused PDF.
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { EventBus, PDFFindController, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import { create } from 'zustand'

export interface Bridge {
  /** The PDF's id in store/pdfs.ts. */
  id: string
  /** Which `bytes` the document was loaded from. */
  version: number
  doc: PDFDocumentProxy
  viewer: PDFViewer
  bus: EventBus
  finder: PDFFindController
  container: HTMLDivElement
}

interface BridgeState {
  current: Bridge | null
  /** Changes when the zoom or the layout changes, so page layers place their marks again. */
  tick: number
}

export const useBridge = create<BridgeState>(() => ({ current: null, tick: 0 }))

export function setBridge(b: Bridge | null): void {
  useBridge.setState({ current: b })
}

export const bumpLayout = (): void => useBridge.setState((s) => ({ tick: s.tick + 1 }))

/** The pdf.js document of PDF `id`, when the viewer has it loaded. */
export function bridgeDoc(id: string): PDFDocumentProxy | undefined {
  const b = useBridge.getState().current
  return b && b.id === id ? b.doc : undefined
}
