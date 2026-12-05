/**
 * Proof › Preflight and Export, and the export itself (Ctrl+E). Preflight lists every issue: the source checks, the
 * checks on the laid-out pages, and the checks on the last exported PDF. Click one, or press F8, to go to it. With a
 * Word document in front, Preflight says its checks are for TG documents and Export offers the Word document's own
 * Export PDF and the PDF/A choice.
 */
import { useMemo } from 'react'
import { FileOutput, FolderOpen, ListChecks } from 'lucide-react'
import type { ExportRequest } from '@shared/api'
import { getMeta } from '@shared/tg/model'
import { buildExportRequest } from '@shared/exportRequest'
import { newId } from '@shared/ids'
import { styleForDoc } from '@shared/styles/manifest'
import { readabilityIssues } from '@shared/preflight/readability'
import { Pane } from '../../ui/Pane'
import { Placeholder } from '../../ui/Placeholder'
import { appInfo } from '../../appInfo'
import { PackageSection } from '../../features/packages/PackageSection'
import { COVER, currentDoc, info, revealBlock, useDocs } from '../../store/documents'
import { coverLayout, coverName, fieldDef } from '@shared/tg/cover'
import { goToField } from '../write/Cover'
import { notify } from '../../store/notices'
import { setPage } from '../../store/pages'
import { Cancelled, runWithProgress } from '../../store/progress'
import { buildFor, exportBlocked, patchProof, printCss, proofOf, useProofOf } from '../../store/proof'
import { runCommand } from '../../ui/registry'
import { useSettings } from '../../store/settings'
import { exportWordPdf, useWords } from '../../store/words'
import { setArchive } from '../pdf/PdfSettings'

export interface ListedIssue {
  key: string
  source: 'source' | 'pages' | 'pdf'
  severity: 'error' | 'warning' | 'info'
  message: string
  /** The block it is on, COVER for a field of the cover, null for nowhere to go. */
  id: string | null
  /** The cover's field (a front-matter key), for an issue on the cover. */
  field?: string
  where: string
}

/** Where on the cover an issue is, in the words the Write page uses: the field's name, or Cover (First page...). */
function coverWhere(docId: string, field: string | undefined): string {
  const doc = currentDoc(docId)
  const style = doc ? styleForDoc(doc) : null
  if (!style) return 'Cover'
  if (field === 'style') return 'Style'
  return field ? fieldDef(field, style).label : coverName(coverLayout(style).kind)
}

/** Every issue for a document, errors first within each source, in document order. */
export function issuesFor(docId: string | null): ListedIssue[] {
  if (!docId) return []
  const d = info(docId)
  const p = proofOf(docId)
  const out: ListedIssue[] = []
  for (const [k, i] of (d?.issues?.issues ?? []).entries()) {
    const onCover = i.at.id === COVER
    out.push({ key: `s${k}`, source: 'source', severity: i.severity, message: i.message, id: i.at.id, ...(onCover ? { field: i.at.label } : {}), where: onCover ? coverWhere(docId, i.at.label) : (i.at.label ?? '') })
  }
  const doc = currentDoc(docId)
  if (doc) {
    // Reading ease per part: information only, never counted as an issue.
    for (const [k, i] of readabilityIssues(doc).entries()) out.push({ key: `r${k}`, source: 'source', severity: 'info', message: i.message, id: i.at.id === 'meta' ? null : i.at.id, where: i.at.label ?? '' })
  }
  for (const [k, i] of p.layout.entries()) out.push({ key: `l${k}`, source: 'pages', severity: i.severity, message: i.message, id: i.id, where: `Page ${i.page}` })
  for (const [k, i] of (p.exported?.issues ?? []).entries()) {
    out.push({ key: `p${k}`, source: 'pdf', severity: i.severity, message: i.message, id: i.id ?? null, where: i.page ? `PDF page ${i.page}` : 'PDF' })
  }
  // Errors, then warnings, then information; document order within each.
  const rank = { error: 0, warning: 1, info: 2 }
  return out.map((i, n) => ({ i, n })).sort((a, b) => rank[a.i.severity] - rank[b.i.severity] || a.n - b.n).map((e) => e.i)
}

const SOURCE: Record<ListedIssue['source'], string> = { source: 'Source', pages: 'Pages', pdf: 'PDF' }

export function PreflightPane(): JSX.Element {
  const focused = useDocs((s) => s.focused)
  const word = useWords((s) => !!s.focused)
  useDocs((s) => s.docs.find((d) => d.id === s.focused)?.issues)
  const proof = useProofOf(focused)
  const issues = useDocs((s) => s.docs.find((d) => d.id === s.focused)?.issues)
  const list = useMemo(() => issuesFor(focused), [focused, proof, issues]) // eslint-disable-line react-hooks/exhaustive-deps
  const counted = list.filter((i) => i.severity !== 'info')
  return (
    <Pane id="preflight" title="Preflight" badge={focused ? String(counted.length) : undefined} actions={
      <button type="button" className="iconbtn" aria-label="Next issue" title="Next issue (F8)" disabled={!counted.length} onClick={() => runCommand('issues.next')}>
        <ListChecks />
      </button>
    }>
      {!focused && word && (
        <div data-preflight-word>
          <Placeholder icon={ListChecks} text="Preflight's checks are for TG documents, so a Word document has none here. Pages shows how its pages print." />
        </div>
      )}
      {!focused && !word && <Placeholder icon={ListChecks} text="Open a document to check it. Every issue shows here; click one to go to it." />}
      {focused && list.length === 0 && <Placeholder icon={ListChecks} text="No issues found." />}
      <ul className="issue-list" data-preflight>
        {list.map((i) => (
          <li key={i.key}>
            <button
              type="button"
              className={`issue ${i.severity}`}
              data-issue={i.source}
              data-issue-field={i.field}
              disabled={!i.id}
              onClick={() => {
                if (!i.id || !focused) return
                if (i.id === COVER) goToField(focused, i.field ?? '', i.message)
                else (setPage('write'), revealBlock(i.id))
              }}
            >
              <span className="sev" aria-label={i.severity} />
              <span className="msg">{i.message}</span>
              <span className="where num">{`${SOURCE[i.source]}${i.where ? `, ${i.where}` : ''}`}</span>
            </button>
          </li>
        ))}
      </ul>
    </Pane>
  )
}

function linksIn(html: string): number {
  return (html.match(/<a\s/g) ?? []).length
}

/** Exports the focused document to PDF beside it. Says what happened in a notice. */
export async function exportDocument(docId: string | null = useDocs.getState().focused): Promise<void> {
  const d = info(docId)
  const doc = docId ? currentDoc(docId) : null
  if (!docId || !d || !doc) return
  if (!d.path) {
    notify('warn', 'Save the document first: the PDF is written beside it.')
    return
  }
  const blocked = exportBlocked(doc)
  if (blocked) {
    notify('warn', blocked)
    return
  }
  const style = styleForDoc(doc)
  const p = proofOf(docId)
  const jobId = newId('x_')
  try {
    const req: ExportRequest = buildExportRequest(doc, style, await printCss(style), {
      jobId,
      docPath: d.path,
      fileStem: d.name.replace(/\.md$/i, ''),
      bookmarks: p.bookmarks,
      tagged: p.tagged,
      pdfa: useSettings.getState().settings.pdf.archive === true
    })
    const r = await runWithProgress(
      'Exporting PDF',
      (signal) => {
        signal.addEventListener('abort', () => void window.press.export.cancel(jobId), { once: true })
        return window.press.export.pdf(req).then((res) => {
          if (signal.aborted) throw new Cancelled()
          return res
        })
      },
      { cancellable: true }
    )
    patchProof(docId, { exported: r, pages: r.pages })
    const errors = r.issues.filter((i) => i.severity === 'error').length
    const name = r.path.split(/[\\/]/).pop()
    if (errors) notify('warn', `Exported ${name} (${r.pages} pages), but the PDF check found ${errors} error${errors === 1 ? '' : 's'}. They are in Proof › Preflight.`)
    else notify('ok', `Exported ${name} (${r.pages} pages).`, { label: 'Show file', run: () => void window.press.files.showInFolder(r.path) })
  } catch (e) {
    const msg = e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)
    if (e instanceof Cancelled || /cancel/i.test(msg)) notify('info', 'Export cancelled. Nothing was written.')
    else notify('error', `The PDF couldn't be exported: ${msg}`)
  }
}

export function ExportPane(): JSX.Element {
  const focused = useDocs((s) => s.focused)
  const d = useDocs((s) => s.docs.find((x) => x.id === s.focused))
  const proof = useProofOf(focused)
  const doc = focused ? currentDoc(focused) : null
  const style = doc ? styleForDoc(doc) : null
  const blocked = doc ? exportBlocked(doc) : null
  const archive = useSettings((s) => s.settings.pdf.archive === true)
  const word = useWords((s) => s.focused)
  const pdfaChip = (
    <button type="button" className={archive ? 'chip lit' : 'chip'} aria-pressed={archive} data-export-opt="pdfa" title="PDF/A-2u: the archive standard. Applies to every Export PDF, Word documents too." onClick={() => setArchive(!archive)}>
      PDF/A
    </button>
  )
  const facts: [string, string][] = doc
    ? [
        ['Title', getMeta(doc, 'title') ?? ''],
        ['Subject', getMeta(doc, 'pdf_subject') ?? ''],
        ['Author', getMeta(doc, 'author') ?? ''],
        ['Creator', `LeafWorks ${appInfo().version}`],
        ['Pages', proof.pages ? String(proof.pages) : 'After layout'],
        ['Links', proof.exported ? String(proof.exported.links) : 'After export']
      ]
    : []
  return (
    <Pane id="export" title="Export" badge={style?.name}>
      {!doc && word && (
        <div className="export-pane" data-export-word>
          <div className="chip-group" role="group" aria-label="PDF options">
            {pdfaChip}
          </div>
          <p className="hint">The PDF shows the Word document's pages as Pages does. You choose where to save it.</p>
          <button type="button" className="btn primary" data-export title="Export PDF (Ctrl+E)" onClick={() => void exportWordPdf(word)}>
            <FileOutput />
            Export PDF
          </button>
        </div>
      )}
      {!doc && !word && <Placeholder icon={FileOutput} text="Open a document to export it as a PDF." />}
      {doc && (
        <div className="export-pane">
          <div className="chip-group" role="group" aria-label="PDF options">
            <button type="button" className={proof.bookmarks ? 'chip lit' : 'chip'} aria-pressed={proof.bookmarks} data-export-opt="bookmarks" onClick={() => patchProof(focused!, { bookmarks: !proof.bookmarks })}>
              Bookmarks
            </button>
            <button type="button" className={proof.tagged ? 'chip lit' : 'chip'} aria-pressed={proof.tagged} data-export-opt="tagged" onClick={() => patchProof(focused!, { tagged: !proof.tagged })}>
              Tagged PDF
            </button>
            {pdfaChip}
          </div>
          <div className="section-head">What leaves with this PDF</div>
          <dl className="kv" data-export-facts>
            {facts.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v || '—'}</dd>
              </div>
            ))}
          </dl>
          {blocked && <p className="banner warn">{blocked}</p>}
          {!d?.path && <p className="hint">Save the document first: the PDF is written beside it.</p>}
          <button type="button" className="btn primary" data-export disabled={!!blocked || !d?.path} title="Export PDF (Ctrl+E)" onClick={() => void exportDocument(focused)}>
            <FileOutput />
            Export PDF
          </button>
          {proof.exported && (
            <div className="export-last" data-export-last>
              <div className="section-head">Last export</div>
              <p className="num path">{proof.exported.path}</p>
              <p>{`${proof.exported.pages} pages, ${(proof.exported.bytes / 1024).toFixed(0)} KB, ${(proof.exported.ms / 1000).toFixed(1)} s. ${proof.exported.issues.filter((i) => i.severity === 'error').length} errors in the PDF check.`}</p>
              <button type="button" className="btn sm" onClick={() => void window.press.files.showInFolder(proof.exported!.path)}>
                <FolderOpen />
                Show file
              </button>
            </div>
          )}
          <PackageSection docId={focused!} saved={!!d?.path} />
        </div>
      )}
    </Pane>
  )
}
