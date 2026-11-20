// The first-run questions: who is using Press (the name and color on comments and history), then how to start. A new
// profile sees this after the welcome tour. Whatever is chosen, the version is recorded as seen.
import { useEffect, useState } from 'react'
import type { GeneralInfo } from '@shared/api'
import { appInfo } from '../../appInfo'
import { openPath } from '../../features/open/openPath'
import { ProfileFields } from '../../features/settings/GeneralTab'
import { notify } from '../../store/notices'
import { updateSettings, useSettings } from '../../store/settings'
import { Modal } from '../../ui/dialogs'
import { pickAndOpen } from '../write/fileCommands'
import { closeIntro } from './Welcome'

const plain = (e: unknown): string => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))

export function FirstRun(): JSX.Element {
  const profile = useSettings((s) => s.settings.profile)
  const [name, setName] = useState(profile.name)
  const [color, setColor] = useState(profile.color)
  const [general, setGeneral] = useState<GeneralInfo | null>(null)
  useEffect(() => {
    let live = true
    void window.press.app.general().then((g) => live && setGeneral(g)).catch(() => {})
    return () => {
      live = false
    }
  }, [])

  const finish = async (next: 'sample' | 'open' | 'none'): Promise<void> => {
    updateSettings({ profile: { ...profile, name: name.trim() || profile.name, color }, welcomeSeen: appInfo().version })
    closeIntro()
    if (next === 'open') {
      await pickAndOpen()
    } else if (next === 'sample') {
      try {
        await openPath(await window.press.app.sampleGuide())
      } catch (e) {
        notify('error', plain(e))
      }
    }
  }

  return (
    <Modal
      title="Set up LeafWorks"
      className="firstrun"
      onClose={() => void finish('none')}
      actions={
        <>
          <button type="button" className="btn" data-firstrun="none" onClick={() => void finish('none')}>
            Not now
          </button>
          <button type="button" className="btn" data-firstrun="open" onClick={() => void finish('open')}>
            Open a document
          </button>
          <button type="button" className="btn primary" data-firstrun="sample" autoFocus onClick={() => void finish('sample')}>
            Open the sample guide
          </button>
        </>
      }
    >
      <div className="stack" data-firstrun-form>
        <p>Your name and color go on your comments and in the history of your documents.</p>
        <ProfileFields name={name} color={color} onName={setName} onColor={setColor} />
        <p className="fine">
          The sample guide is a finished guide to read, change and export. It is copied into {general ? <span className="num">{general.workFolder}</span> : 'your work folder'} so the
          original stays as it is.
        </p>
      </div>
    </Modal>
  )
}
