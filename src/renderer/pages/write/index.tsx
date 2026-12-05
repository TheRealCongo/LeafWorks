import { PenLine } from 'lucide-react'
import '../../../../resources/styles/guide/screen.css'
import '../../../../resources/styles/paper/screen.css'
import '../../../../resources/styles/opord/screen.css'
import '../../../../resources/styles/training-guide/screen.css'
import '../../../../resources/styles/memo/screen.css'
import './write.css'
import './cover.css'
import { registerPage, registerPane } from '../../ui/registry'
import { EditorPane } from './EditorPane'
import { InspectorPane } from './Inspector'
import { OutlinePane } from './Outline'
import './termCommands'

registerPage({ id: 'write', label: 'Write', order: 20, key: 'Shift+2', icon: PenLine })

registerPane({ page: 'write', id: 'outline', label: 'Outline', order: 10, width: 230, defaultVisible: true, Component: OutlinePane })
registerPane({ page: 'write', id: 'editor', label: 'Editor', order: 20, defaultVisible: true, Component: EditorPane })
registerPane({ page: 'write', id: 'inspector', label: 'Inspector', order: 30, width: 250, defaultVisible: true, Component: InspectorPane })
