/**
 * The bottom bar's Word view toggle, beside the zoom: Print Layout (each page a sheet, the default) or the continuous
 * view. Shown on the Write page while a Word document is in front; the choice holds for every Word document.
 */
import { Files, ScrollText } from 'lucide-react'
import { useWords } from '../../store/words'
import { usePages } from '../../store/pages'
import { useSettings } from '../../store/settings'
import { runCommand } from '../../ui/registry'

export function WordViewToggle(): JSX.Element | null {
  const word = useWords((s) => s.focused !== null)
  const onWrite = usePages((s) => s.page === 'write')
  const continuous = useSettings((s) => s.settings.view.wordLayout === 'continuous')
  if (!word || !onWrite) return null
  return (
    <span className="zoom lw-word-view" role="group" aria-label="Word page view" data-word-view={continuous ? 'continuous' : 'print'}>
      <button type="button" className="iconbtn" data-command="word.printLayout" aria-label="Print layout" aria-pressed={!continuous} onClick={() => runCommand('word.printLayout')}>
        <Files />
      </button>
      <button type="button" className="iconbtn" data-command="word.continuousView" aria-label="Continuous view" aria-pressed={continuous} onClick={() => runCommand('word.continuousView')}>
        <ScrollText />
      </button>
    </span>
  )
}
