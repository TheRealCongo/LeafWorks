import { useMemo } from 'react'
import { AgentPanel, useAgentDock } from './features/agent/AgentPanel'
import { usePages } from './store/pages'
import { useView } from './store/view'
import { PdfDialogs } from './pages/pdf/dialogs/host'
import { SignaturePadHost } from './pages/pdf/SignaturePad'
import { DialogHost } from './ui/dialogs'
import { Notices } from './ui/Notices'
import { IntroHost } from './pages/library/Welcome'
import { PageView } from './ui/PageView'
import { Palette } from './ui/Palette'
import { ordered, useRegistry } from './ui/registry'
import { SettingsPopup } from './ui/SettingsPopup'
import { ShortcutsDialog } from './ui/ShortcutsDialog'
import { Spine, StatusBar, Toolbar, TopBar } from './ui/Spine'
import { Tooltips } from './ui/Tooltips'

/** The shell: the Spine frame (spine, top bar, toolbar, status bar) around the registered pages, and the popups over them. */
export function App(): JSX.Element {
  const current = usePages((s) => s.page)
  const rec = useRegistry((s) => s.pages)
  const pages = useMemo(() => ordered(rec), [rec])
  const focus = useView((s) => s.focus)
  const agentOpen = useAgentDock((s) => s.open)
  return (
    <>
      <div id="app" data-focus={focus ? '' : undefined}>
        <Spine />
        <TopBar />
        <Toolbar />
        <div id="stage">
          <main id="page-root">
            {pages.map((p) => (
              <PageView key={p.id} page={p} active={p.id === current} />
            ))}
          </main>
          {agentOpen && (
            <aside className="agent-dock" aria-label="Agent">
              <AgentPanel />
            </aside>
          )}
        </div>
        <StatusBar />
      </div>
      <SettingsPopup />
      <Palette />
      <ShortcutsDialog />
      <PdfDialogs />
      <SignaturePadHost />
      {/* After the dialogs above: a question asked from inside one of them (a prompt, a confirm) shows over it. */}
      <DialogHost />
      <IntroHost />
      <Notices />
      <Tooltips />
    </>
  )
}
