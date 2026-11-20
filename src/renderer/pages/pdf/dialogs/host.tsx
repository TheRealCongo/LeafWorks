// Draws whichever Tools dialog is open.
import { usePdfs } from '../../../store/pdfs'
import { CropDialog, ExtractDialog, MergeDialog, ReplaceDialog, SplitDialog } from './Organize'
import { ExportDialog, PrintDialog } from './Output'
import { PageMarksDialog, PropertiesDialog, RedactDialog, SanitizeDialog } from './Protect'
import { useDialog } from './dialogStore'

export { openDialog, closeDialog } from './dialogStore'

export function PdfDialogs(): JSX.Element | null {
  const open = useDialog((s) => s.open)
  const docs = usePdfs((s) => s.docs)
  if (!open) return null
  if (open.kind === 'merge') return <MergeDialog docId={open.docId} />
  const d = docs.find((x) => x.id === open.docId)
  if (!d) return null
  switch (open.kind) {
    case 'extract':
      return <ExtractDialog d={d} />
    case 'crop':
      return <CropDialog d={d} />
    case 'replace':
      return <ReplaceDialog d={d} />
    case 'split':
      return <SplitDialog d={d} />
    case 'marks':
      return <PageMarksDialog d={d} />
    case 'sanitize':
      return <SanitizeDialog d={d} />
    case 'properties':
      return <PropertiesDialog d={d} />
    case 'export':
      return <ExportDialog d={d} />
    case 'print':
      return <PrintDialog d={d} />
    case 'redact':
      return <RedactDialog d={d} />
  }
}
