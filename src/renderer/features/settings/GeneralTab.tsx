// Settings > General: the profile (the name and color on comments and in history), where Press keeps its files, what
// it opens on start, and, when BaseWorks installed Press, who keeps it up to date. Press has no update settings of
// its own.
import { useEffect, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import type { GeneralInfo } from '@shared/api'
import { PROFILE_COLORS } from '@shared/settings'
import { notify } from '../../store/notices'
import { updateSettings, useSettings } from '../../store/settings'
import { Field, TextInput } from '../../ui/Field'
import { Toggle } from '../../ui/Toggle'

/** The name and the color: used here and by the first run. */
export function ProfileFields({ name, color, onName, onColor }: { name: string; color: string; onName: (name: string) => void; onColor: (color: string) => void }): JSX.Element {
  const [text, setText] = useState(name)
  return (
    <>
      <Field label="Name">
        <TextInput
          value={text}
          aria-label="Your name"
          data-profile-name
          maxLength={60}
          onChange={(e) => {
            setText(e.target.value)
            if (e.target.value.trim()) onName(e.target.value.trim())
          }}
          onBlur={() => setText(name)}
        />
      </Field>
      <div className="swatches" role="radiogroup" aria-label="Your color">
        {PROFILE_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={c.toLowerCase() === color.toLowerCase()}
            className={c.toLowerCase() === color.toLowerCase() ? 'sel' : ''}
            data-profile-color={c}
            aria-label={`Color ${c}`}
            title={c}
            style={{ background: c }}
            onClick={() => onColor(c)}
          />
        ))}
      </div>
    </>
  )
}

export function GeneralTab(): JSX.Element {
  const profile = useSettings((s) => s.settings.profile)
  const reopen = useSettings((s) => s.settings.reopenLastSession)
  const [info, setInfo] = useState<GeneralInfo | null>(null)
  useEffect(() => {
    let live = true
    void window.press.app.general().then((g) => live && setInfo(g)).catch(() => {})
    return () => {
      live = false
    }
  }, [])

  const openFolder = (): void => {
    window.press.app.openWorkFolder().catch((e: unknown) => notify('error', e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)))
  }

  return (
    <div className="stack" data-general>
      <div className="section-head">Profile</div>
      <ProfileFields
        name={profile.name}
        color={profile.color}
        onName={(name) => updateSettings({ profile: { ...useSettings.getState().settings.profile, name } })}
        onColor={(color) => updateSettings({ profile: { ...useSettings.getState().settings.profile, color } })}
      />
      <p className="fine">Your name and color go on your comments and in the history of your documents.</p>

      <div className="section-head">Work folder</div>
      <p className="path num" data-work-folder>
        {info?.workFolder ?? '…'}
      </p>
      <p className="fine">New documents, the sample guide and imported packages go here.{info?.workFolderSource === 'suite' ? ' BaseWorks chose this folder.' : ''}</p>
      <div className="btnrow">
        <button type="button" className="btn sm outline" data-action="open-work-folder" onClick={openFolder}>
          <FolderOpen />
          Open folder
        </button>
      </div>

      <div className="section-head">Start</div>
      <Toggle label="Reopen last session's files" on={reopen} onChange={(on) => updateSettings({ reopenLastSession: on })} />
      <p className="fine">When LeafWorks starts it opens the documents that were open when it was last closed. A file that has gone is skipped. Off by default.</p>

      {info?.suiteManaged && (
        <p className="fine" data-suite-managed>
          BaseWorks keeps LeafWorks up to date.
        </p>
      )}
    </div>
  )
}
