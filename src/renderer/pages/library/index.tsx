import { FileText, Library, Palette } from 'lucide-react'
import { useGuided } from '../../features/guided'
import { PaneRow } from '../../ui/PageView'
import { placeholderPane } from '../../ui/Placeholder'
import { registerPage, registerPane, type PageProps } from '../../ui/registry'
import './templates.css'
import { RecentPane } from './Recent'
import { TemplatesPane } from './Templates'

/** The Library's layout is the default row of panes, except that Recovery (when there is something to recover) sits above Recent in its column. */
function LibraryLayout(props: PageProps): JSX.Element {
  const { panes } = props
  // A guided form takes the whole Library: its questions, the examples and the preview need the room.
  const guided = useGuided((s) => !!s.open)
  const recovery = panes.find((p) => p.def.id === 'recovery')
  const recent = panes.find((p) => p.def.id === 'recent')
  if (guided) return <PaneRow {...props} panes={panes.map((p) => ({ ...p, visible: p.visible && p.def.id === 'templates' }))} />
  if (!recovery) return <PaneRow {...props} />
  const stacked = !!recovery.visible && !!recent?.visible
  return (
    <>
      {panes
        .filter((p) => p.def.id !== 'recovery')
        .map(({ def, visible }) => (
          <div key={def.id} className={def.width ? 'pane-slot' : 'pane-slot grow'} style={def.width ? { width: def.width, flex: 'none' } : undefined} data-pane-slot={def.id} hidden={!visible}>
            {def.id === 'recent' && stacked ? (
              <div className="stack-col">
                <recovery.def.Component />
                <def.Component />
              </div>
            ) : (
              <def.Component />
            )}
          </div>
        ))}
      {recovery.visible && !stacked && (
        <div className="pane-slot" style={{ width: 320, flex: 'none' }} data-pane-slot="recovery">
          <recovery.def.Component />
        </div>
      )}
    </>
  )
}

registerPage({ id: 'library', label: 'Library', order: 10, key: 'Shift+1', icon: Library, Component: LibraryLayout })

registerPane({ page: 'library', id: 'recent', label: 'Recent', order: 10, width: 320, defaultVisible: true, Component: RecentPane })
registerPane({ page: 'library', id: 'templates', label: 'Templates', order: 20, defaultVisible: true, Component: TemplatesPane })
registerPane(placeholderPane({ page: 'library', id: 'styles', label: 'Styles', order: 30, width: 260, icon: Palette, text: 'The styles that turn a document into pages: Guide, Paper and OPORD.' }))
registerPane(placeholderPane({ page: 'library', id: 'details', label: 'Details', order: 40, width: 280, icon: FileText, text: 'Select a document, template or style to see its details: open it, show it in its folder or export a package.' }))
