// Opening a file by its extension: .md in Write, .pdf on the PDF page, .leafworks (or an old .press) as a package. Every way in goes
// through openPath: File > Open, Recent, a dropped file, "Open with", a second start and a leafworks:// link.
import { resolve } from '@shared/ops/anchors'
import { routeFor, type OpenRequest } from '@shared/openRequest'
import { currentDoc, openDocument, revealBlock } from '../../store/documents'
import { notify } from '../../store/notices'
import { setPage } from '../../store/pages'
import { openPdf } from '../../store/pdfs'
import { openWordDocument } from '../../store/words'
import { importPackageFromPath } from '../packages'

const nameOf = (path: string): string => path.split(/[\\/]/).pop() || path

/** Where an open request went; end-to-end tests read the log through window.__press.opened(). */
export interface OpenedEntry {
  path: string
  at?: string
  route: 'write' | 'word' | 'pdf' | 'package' | 'unsupported'
}

const log: OpenedEntry[] = []
export const openedLog = (): OpenedEntry[] => [...log]

/** Two frames, so the Write page has drawn the editor before it is scrolled; never longer than 150 ms. */
function afterPaint(): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 150)
    requestAnimationFrame(() => requestAnimationFrame(() => (clearTimeout(timer), resolve())))
  })
}

/** Puts the cursor in the block with this label (1-5, Table 2-1, Chapter 3) and scrolls to it; says why when there is none. */
async function revealLabel(docId: string, at: string): Promise<void> {
  await afterPaint()
  const doc = currentDoc(docId)
  if (!doc) return
  const place = resolve(doc, { label: at })
  if ('error' in place) notify('warn', place.error)
  else revealBlock(place.id, docId)
}

/**
 * Opens one file by its extension. `at` (from a leafworks:// link) is the label to scroll to, for a document.
 * - `.md`: in Write.
 * - `.pdf`: on the PDF page. A link's `at` names a place in a document and is not used for a PDF.
 * - `.leafworks` and `.press`: shows what the package holds, asks for the folder, unpacks it and opens its document in Write.
 * - anything else: says Press doesn't open it.
 */
export async function openPath(path: string, at?: string): Promise<void> {
  const route = routeFor(path)
  log.push({ path, ...(at ? { at } : {}), route: route ?? 'unsupported' })
  if (log.length > 100) log.shift()
  if (route === 'write') {
    const id = await openDocument(path)
    if (id === null) return
    setPage('write')
    if (at) await revealLabel(id, at)
  } else if (route === 'word') {
    if ((await openWordDocument(path)) !== null) setPage('write')
  } else if (route === 'pdf') {
    if ((await openPdf(path)) !== null) setPage('pdf')
  } else if (route === 'package') {
    await importPackageFromPath(path)
  } else {
    notify('warn', `LeafWorks opens TG documents (.md), Word documents (.docx) and PDFs. ${nameOf(path)} isn't one of those.`)
  }
}

/** Opens what a start or a second start asked for, in order. */
export async function openRequests(requests: OpenRequest[]): Promise<void> {
  for (const r of requests) await openPath(r.path, r.at)
}
