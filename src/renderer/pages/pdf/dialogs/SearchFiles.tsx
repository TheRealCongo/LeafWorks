// Search PDFs in a folder (Acrobat's Advanced Search): the words, in every PDF of a folder and its subfolders, listed
// by file and page. A hit opens the file at that page with Find set to the words. Files are read one at a time and
// nothing is written; a password-protected or unreadable file is counted and passed over.
import { useRef, useState } from 'react'
import { openWithPdfJs } from '@shared/pdf/pdfjs'
import { searchPages, type TextHit } from '@shared/pdf/textSearch'
import { Modal } from '../../../ui/dialogs'
import { Toggle } from '../../../ui/Toggle'
import { openPdf } from '../../../store/pdfs'
import { setUi } from '../../../store/pdfUi'
import { useBridge } from '../viewerBridge'
import { closeDialog } from './dialogStore'
import { Row } from './common'

interface FileHits {
  path: string
  hits: TextHit[]
}

const nameOf = (p: string): string => p.split(/[\\/]/).pop() || p

async function pagesOf(bytes: Uint8Array): Promise<string[]> {
  const doc = await openWithPdfJs(bytes)
  try {
    const out: string[] = []
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      const c = await page.getTextContent()
      out.push((c.items as { str?: string; hasEOL?: boolean }[]).map((i) => (i.str ?? '') + (i.hasEOL ? ' ' : '')).join(''))
      page.cleanup()
    }
    return out
  } finally {
    await doc.loadingTask.destroy().catch(() => undefined)
  }
}

export function SearchFilesDialog(): JSX.Element {
  const [dir, setDir] = useState<string | null>(null)
  const [sub, setSub] = useState(true)
  const [query, setQuery] = useState('')
  const [matchCase, setMatchCase] = useState(false)
  const [whole, setWhole] = useState(false)
  const [results, setResults] = useState<FileHits[]>([])
  const [status, setStatus] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = useRef(0)

  const choose = async (): Promise<void> => {
    const d = await window.press.pdf.pickFolder('Search the PDFs in')
    if (d) setDir(d)
  }
  const stop = (): void => {
    run.current++
    setBusy(false)
  }
  const search = async (): Promise<void> => {
    if (!dir || !query.trim()) return
    const id = ++run.current
    setBusy(true)
    setResults([])
    const files = await window.press.pdf.listPdfs(dir, sub)
    let skipped = 0
    let found = 0
    for (let i = 0; i < files.length && id === run.current; i++) {
      setStatus(`Searching ${i + 1} of ${files.length}: ${nameOf(files[i])}`)
      try {
        const file = await window.press.pdf.read(files[i])
        const hits = searchPages(await pagesOf(file.bytes), query, { matchCase, wholeWords: whole })
        if (hits.length && id === run.current) {
          found += hits.length
          setResults((r) => [...r, { path: files[i], hits }])
        }
      } catch {
        skipped++
      }
    }
    if (id !== run.current) return
    setBusy(false)
    const withHits = found ? `${found} match${found === 1 ? '' : 'es'}` : 'No matches'
    setStatus(`${withHits} in ${files.length} PDF${files.length === 1 ? '' : 's'}.${skipped ? ` ${skipped} couldn't be read (a password or damage) and were passed over.` : ''}`)
  }
  const show = async (path: string, page: number): Promise<void> => {
    stop()
    const id = await openPdf(path)
    if (!id) return
    closeDialog()
    // Find starts from the page shown, so go there first.
    for (let i = 0; i < 50; i++) {
      const b = useBridge.getState().current
      if (b && b.id === id) {
        b.viewer.currentPageNumber = page
        break
      }
      await new Promise((r) => setTimeout(r, 100))
    }
    setUi({ findOpen: true, findQuery: query.trim() })
  }

  return (
    <Modal
      title="Search PDFs in a folder"
      wide
      onClose={() => {
        stop()
        closeDialog()
      }}
      actions={
        <>
          {busy && (
            <button type="button" className="btn" data-search-stop onClick={stop}>
              Stop
            </button>
          )}
          <button type="button" className="btn primary" data-search-go disabled={busy || !dir || !query.trim()} onClick={() => void search()}>
            Search
          </button>
        </>
      }
    >
      <div className="search-files" data-search-files>
        <Row label="Folder">
          <span className="folder-pick">
            <span className="name" data-search-dir>{dir ?? 'None chosen'}</span>
            <button type="button" className="btn sm" data-search-pick onClick={() => void choose()}>
              Choose...
            </button>
          </span>
        </Row>
        <Row label="Words">
          <input className="field" data-search-query value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void search()} autoFocus />
        </Row>
        <div className="chips">
          <Toggle label="Subfolders too" on={sub} onChange={setSub} />
          <Toggle label="Match case" on={matchCase} onChange={setMatchCase} />
          <Toggle label="Whole words" on={whole} onChange={setWhole} />
        </div>
        {status && <p className="hint" data-search-status>{status}</p>}
        <ul className="search-results" data-search-results>
          {results.map((f) => (
            <li key={f.path} data-search-file={nameOf(f.path)}>
              <div className="file" title={f.path}>
                {nameOf(f.path)} <span className="num">({f.hits.length})</span>
              </div>
              <ul>
                {f.hits.slice(0, 50).map((h, i) => (
                  <li key={i}>
                    <button type="button" className="go" data-search-hit={h.page} onClick={() => void show(f.path, h.page)}>
                      <span className="num">p. {h.page}</span>
                      <span>
                        {h.snippet.slice(0, h.from)}
                        <mark>{h.snippet.slice(h.from, h.to)}</mark>
                        {h.snippet.slice(h.to)}
                      </span>
                    </button>
                  </li>
                ))}
                {f.hits.length > 50 && <li className="hint">and {f.hits.length - 50} more in this file</li>}
              </ul>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  )
}
