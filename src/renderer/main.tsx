import { createRoot } from 'react-dom/client'
import '@fontsource/schibsted-grotesk/400.css'
import '@fontsource/schibsted-grotesk/500.css'
import '@fontsource/schibsted-grotesk/600.css'
import '@fontsource/schibsted-grotesk/700.css'
import '@fontsource/schibsted-grotesk/800.css'
import '@fontsource/spline-sans-mono/400.css'
import '@fontsource/spline-sans-mono/500.css'
import './styles/tokens.css'
import './styles/console.css'
import './styles/app.css'
import './pages'
import { App } from './App'
import { registerAgents } from './features/agent'
import { appInfo, setAppInfo } from './appInfo'
import { applyAppearance } from './features/theme/apply'
import { installRecoveryPane } from './pages/library/Recovery'
import { installFileCommands } from './pages/write/fileCommands'
import { openedLog, openPath } from './features/open/openPath'
import { installRelease } from './features/release'
import { installComments } from './features/comments'
import { installSuite } from './features/suite'
import { useGuided } from './features/guided'
import { installTemplates } from './features/templates'
import { refreshStyles } from './features/styles'
import { installShell } from './shell'
import { documentsForTests, useDocs } from './store/documents'
import { wordForTests } from './store/words'
import { installLastSession, reopenLastSession } from './store/lastSession'
import { flushReviewWrites, useReview } from './store/review'
import * as pdfStore from './store/pdfs'
import { usePdfUi } from './store/pdfUi'
import { useBridge } from './pages/pdf/viewerBridge'
import { notify } from './store/notices'
import { proofOf } from './store/proof'
import { exportDocument } from './pages/proof/Preflight'
import { restorePages, setPage, usePages } from './store/pages'
import { installRecovery, refreshRecovery } from './store/recovery'
import { installSelection } from './store/selection'
import { loadSettings, settingsSaved, useSettings } from './store/settings'
import { installNoSpellcheck } from './store/spellcheck'
import { installView, useView } from './store/view'
import { exposeForTests } from './testHook'
import { chooseDialog, confirmDialog, promptText } from './ui/dialogs'
import { commandAvailable, runCommand, useRegistry } from './ui/registry'

async function boot(): Promise<void> {
  setAppInfo(await window.press.app.info())
  let failed: string | null = null
  try {
    await loadSettings()
  } catch (e) {
    failed = e instanceof Error ? e.message : String(e)
  }

  // The user's styles (%APPDATA%\LeafWorks\styles) before any document opens, so each gets the style it names.
  await refreshStyles()

  applyAppearance(useSettings.getState().settings.theme)
  useSettings.subscribe((s, prev) => {
    if (s.settings.theme !== prev.settings.theme) applyAppearance(s.settings.theme)
  })
  restorePages()
  installShell()
  installFileCommands()
  installView()
  installSelection()
  installRecovery()
  installNoSpellcheck()
  installRecoveryPane()
  installTemplates()
  installSuite()
  registerAgents()
  installRelease()
  installComments()
  window.addEventListener('beforeunload', () => void settingsSaved())

  exposeForTests({
    settings: useSettings,
    settingsSaved,
    pages: usePages,
    registry: useRegistry,
    runCommand,
    available: (id: string) => {
      const c = useRegistry.getState().commands[id]
      return !!c && commandAvailable(c)
    },
    view: useView,
    dialogs: { promptText, confirmDialog, chooseDialog },
    page: setPage,
    store: documentsForTests,
    open: async (path: string) => {
      await openPath(path)
    },
    opened: openedLog,
    exportPdf: () => exportDocument(),
    review: { store: useReview, flush: flushReviewWrites },
    guided: useGuided,
    pdf: { store: pdfStore.usePdfs, actions: pdfStore, ui: usePdfUi, bridge: useBridge, speech: () => import('./pages/pdf/readAloud').then((m) => ({ spoken: m.spoken, reading: m.isReading() })) },
    lastExport: () => proofOf(useDocs.getState().focused).exported,
    word: wordForTests
  })
  if (appInfo().test) window.__pressTest = true

  createRoot(document.getElementById('root')!).render(<App />)
  void startSession()
  if (failed) notify('error', `Your settings couldn't be read (${failed}), so LeafWorks started with the defaults. Restart LeafWorks to try again.`)
}

/** What the last run left, and the files to reopen. The Library shows the Recovery pane first when there is something to recover. */
async function startSession(): Promise<void> {
  const left = await refreshRecovery()
  if (left.length) setPage('library')
  await reopenLastSession()
  installLastSession()
}

void boot()
