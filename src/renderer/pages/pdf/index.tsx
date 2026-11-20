import { FileText } from 'lucide-react'
import './pdf.css'
import { registerPage, registerPane, registerReadout, registerSettingsTab } from '../../ui/registry'
import { usePdfs } from '../../store/pdfs'
import { PdfSettingsTab } from './PdfSettings'
import { installPdfCommands } from './toolCommands'
import { ThumbnailsPane } from './Thumbnails'
import { ToolsPane } from './Tools'
import { ViewerPane } from './Viewer'

registerPage({ id: 'pdf', label: 'PDF', order: 50, key: 'Shift+5', icon: FileText })

registerPane({ page: 'pdf', id: 'pages', label: 'Pages', order: 10, width: 220, defaultVisible: true, Component: ThumbnailsPane })
registerPane({ page: 'pdf', id: 'viewer', label: 'Viewer', order: 20, defaultVisible: true, Component: ViewerPane })
registerPane({ page: 'pdf', id: 'tools', label: 'Tools', order: 30, width: 300, defaultVisible: true, Component: ToolsPane })

registerSettingsTab({ id: 'pdf', label: 'PDF', order: 30, Component: PdfSettingsTab })

// The top bar on this page: the file name (the Doc readout), then the page in view and how many there are.
registerReadout({
  id: 'pdf-page',
  label: 'Page',
  order: 30,
  mono: true,
  scope: 'pdf',
  useValue: () => {
    const d = usePdfs((s) => s.docs.find((x) => x.id === s.focused))
    return d ? `${d.page} / ${d.pages}` : '—'
  }
})

installPdfCommands()


