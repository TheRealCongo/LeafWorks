import { FileOutput, ScanEye } from 'lucide-react'
import './proof.css'
import { getMeta } from '@shared/tg/model'
import { releaseOf } from '@shared/styles/manifest'
import { registerBottomItem, registerCommand, registerPage, registerPane, registerReadout } from '../../ui/registry'
import { exportPackage } from '../../features/packages'
import { currentDoc, useDocs } from '../../store/documents'
import { exportWordPdf, useWords } from '../../store/words'
import { setPage } from '../../store/pages'
import { ProgressChip } from '../../ui/ProgressChip'
import { useProofOf } from '../../store/proof'
import { PagesPane } from './PagesPane'
import { ExportPane, PreflightPane, exportDocument } from './Preflight'

registerPage({ id: 'proof', label: 'Proof', order: 40, key: 'Shift+4', icon: ScanEye })

registerPane({ page: 'proof', id: 'pages', label: 'Pages', order: 10, defaultVisible: true, Component: PagesPane })
registerPane({ page: 'proof', id: 'preflight', label: 'Preflight', order: 20, width: 320, defaultVisible: true, Component: PreflightPane })
registerPane({ page: 'proof', id: 'export', label: 'Export', order: 30, width: 300, defaultVisible: true, Component: ExportPane })

const hasDoc = (): boolean => !!useDocs.getState().focused
/** Export PDF works for a Word document in front too (printed as its page shows it). */
const canExport = (): boolean => hasDoc() || !!useWords.getState().focused
const exportFront = (): Promise<unknown> => (useWords.getState().focused ? exportWordPdf() : exportDocument())

registerCommand({ id: 'proof.export', label: 'Export PDF', keys: 'Ctrl+E', when: canExport, run: () => void exportFront() })
registerCommand({ id: 'proof.package', label: 'Export package', group: 'File', when: hasDoc, why: 'Open a document first.', run: () => exportPackage(useDocs.getState().focused) })
registerCommand({ id: 'proof.open', label: 'Proof: the pages as they print', when: canExport, run: () => setPage('proof') })

function ExportButton(): JSX.Element | null {
  const has = useDocs((s) => !!s.focused)
  const word = useWords((s) => !!s.focused)
  if (!has && !word) return null
  return (
    <button type="button" className="btn" data-file-action="export" title="Export PDF (Ctrl+E)" onClick={() => void exportFront()}>
      <FileOutput />
      <span className="lbl">Export</span>
    </button>
  )
}

registerBottomItem({ id: 'export', side: 'left', order: 30, Component: ExportButton })
registerBottomItem({ id: 'progress', side: 'right', order: 5, Component: ProgressChip })

registerReadout({
  id: 'pages',
  label: 'Pages',
  order: 30,
  mono: true,
  useValue: () => {
    const tg = useDocs((s) => s.focused)
    const word = useWords((s) => s.focused)
    const id = tg ?? word
    const p = useProofOf(id)
    return id && p.pages ? String(p.pages) : '—'
  }
})
registerReadout({
  id: 'release',
  label: 'Release',
  order: 25,
  useValue: () => {
    const id = useDocs((s) => s.focused)
    useDocs((s) => s.docs.find((d) => d.id === s.focused)?.issues)
    const doc = id ? currentDoc(id) : null
    if (!doc) return '—'
    return getMeta(doc, 'release') ? releaseOf(doc).toUpperCase() : 'PUBLIC'
  }
})
