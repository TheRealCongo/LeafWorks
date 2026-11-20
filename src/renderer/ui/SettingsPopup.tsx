import { useMemo } from 'react'
import { create } from 'zustand'
import { Modal } from './dialogs'
import { ordered, useRegistry } from './registry'

const useSettingsPopup = create<{ open: boolean; tab: string | null }>(() => ({ open: false, tab: null }))

/** Opens Settings (the gear), on `tab` if given, else on the tab shown last. */
export function openSettings(tab?: string): void {
  useSettingsPopup.setState((s) => ({ open: true, tab: tab ?? s.tab }))
}

export function closeSettings(): void {
  useSettingsPopup.setState({ open: false })
}

/** The Settings popup: one tab per registerSettingsTab. */
export function SettingsPopup(): JSX.Element | null {
  const { open, tab } = useSettingsPopup()
  const rec = useRegistry((s) => s.settingsTabs)
  const tabs = useMemo(() => ordered(rec), [rec])
  if (!open) return null
  const current = tabs.find((t) => t.id === tab) ?? tabs[0]
  const Body = current?.Component
  return (
    <Modal
      title="Settings"
      wide
      onClose={closeSettings}
      className="settings-popup"
      head={
        <nav className="ptabs" aria-label="Settings sections">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              className={t.id === current?.id ? 'tab lit' : 'tab'}
              data-settings-tab={t.id}
              onClick={() => useSettingsPopup.setState({ tab: t.id })}
            >
              {t.label}
            </button>
          ))}
        </nav>
      }
    >
      {Body ? <Body /> : <p className="hint">Nothing to set yet.</p>}
    </Modal>
  )
}
