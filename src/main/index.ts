// The start-up sequence follows RoadWorks src/main/index.ts (2.1.0): one instance, settings, window.
// A command-line start (`LeafWorks.exe check doc.md`) is handled first and never creates a window.
import { app, BrowserWindow, ipcMain, Menu, session } from 'electron'
import { existsSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { cliArgs, EXIT_FAILED, isCliInvocation } from '@shared/cli/args'
import { launchCommand, setupAgents, type AgentRuntime } from './agent'
import { runCli } from './cli'
import { guardClose, registerDocScheme, registerFileIpc, registerRenderProtocols, resourcesDir } from './fileIpc'
import { registerGeneralIpc } from './general'
import { appHistory } from './history'
import { launchRequests, OpenInbox } from './openFiles'
import { registerPdfIpc } from './pdfIpc'
import { registerFontIpc } from './fontIpc'
import { nodeFontSource } from './systemFonts'
import { setFontSource } from '@shared/pdf/fonts'
import { registerPressProtocol } from './protocol'
import { writeOpenWith } from './openWith'
import { registerExportIpc, standardFonts } from './render/exportPdf'
import { registerReviewIpc } from './reviewIpc'
import { registerIpc } from './ipc'
import { registerPackagesIpc } from './packagesIpc'
import { Recovery, recoveryDelay } from './recovery'
import { registerRecoveryIpc } from './recoveryIpc'
import { createSettingsStore } from './settings'
import { claimSingleInstance } from './singleInstance'
import { attachSpelling, configureSpelling, registerSpellingIpc } from './spelling'
import { registerSuite, type SuiteHandle } from './suite'
import { registerSwitcher } from './switcher'
import { readSuiteSettings } from './suite/suiteSettings'
import { registerTemplatesIpc } from './templatesIpc'
import { loadUserStyles } from './userStyles'
import { createMainWindow, focusWindow, isTestRun } from './window'

// Settings, history and secrets live in %APPDATA%\LeafWorks\. Never over an explicit --user-data-dir (tests).
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', join(app.getPath('appData'), 'LeafWorks'))

// press-doc:// (figures beside an open document) must be declared before the app is ready.
registerDocScheme()

/** Waits until what was written to stdout and stderr has left this process, so the exit does not cut it off. */
function drain(): Promise<void> {
  // An AI app that closed its end of the pipe first (`mcp`): the write fails with EPIPE, which is no error for the run.
  const flush = (s: NodeJS.WriteStream): Promise<void> => new Promise((resolve) => (s.destroyed || !s.writable ? resolve() : s.write('', () => resolve())))
  return Promise.all([flush(process.stdout), flush(process.stderr)]).then(() => undefined)
}

/** Runs a command and exits with its code. No window is created: rendering uses the hidden render window. */
function runCommandLine(): void {
  // A pipe the other end closed (an AI app quitting while `mcp` runs) must not raise Electron's "A JavaScript error
  // occurred in the main process" box on the user's screen: what can't be written has no one left to read it.
  for (const s of [process.stdout, process.stderr]) s.on('error', () => {})
  // A running Press keeps its cache open; the command gets a folder of its own for Chromium's.
  const session = mkdtempSync(join(tmpdir(), 'press-cli-'))
  app.setPath('sessionData', session)
  // Nothing worth caching is made, and the folder is removed when the command ends.
  app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
  // The hidden render window closing must not end the run before the command is done.
  app.on('window-all-closed', () => {})
  void app.whenReady().then(async () => {
    let code = EXIT_FAILED
    try {
      registerRenderProtocols()
      // A document may name one of the user's styles (%APPDATA%\LeafWorks\styles).
      await loadUserStyles(app.getPath('userData'))
      // The installed fonts and the shipped ones, for PDF text the standard fonts can't show.
      setFontSource(nodeFontSource(resourcesDir()))
      code = await runCli(cliArgs(process.argv, process.defaultApp), {
        cwd: process.cwd(),
        out: (s) => void process.stdout.write(s),
        err: (s) => void process.stderr.write(s),
        exe: process.execPath,
        launch: launchCommand(),
        version: app.getVersion(),
        resources: resourcesDir(),
        userData: app.getPath('userData'),
        standardFonts: standardFonts(),
        hasDisplay: process.platform !== 'linux' || !!(process.env['DISPLAY'] || process.env['WAYLAND_DISPLAY']),
        history: appHistory(app.getPath('userData'))
      })
    } catch (e) {
      process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`)
    }
    await drain()
    try {
      rmSync(session, { recursive: true, force: true })
    } catch {
      /* Chromium may still hold a file; the system temp folder is cleaned up later */
    }
    app.exit(code)
  })
}

/** A background start (an AI app's connector launches `LeafWorks.exe --background`) closes itself when nothing uses it. */
const IDLE_MS = 10 * 60 * 1000

let win: BrowserWindow | null = null
const background = process.argv.includes('--background')

// Files and leafworks:// links Press is asked to open, at start and by a second start (src/main/openFiles.ts).
const inbox = new OpenInbox((requests) => {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return false
  win.webContents.send('press:app.openFiles', requests)
  return true
})

// A command (`LeafWorks.exe check doc.md`) is decided first: it never takes the single-instance lock and never
// opens a window. Otherwise one Press at a time (src/main/singleInstance.ts): a second start brings this window
// forward and hands over what it was asked to open, and a second --background start shows nothing.
if (isCliInvocation(process.argv, process.defaultApp)) {
  runCommandLine()
} else if (
  !claimSingleInstance((argv, cwd) => {
    if (!win || win.isDestroyed() || argv.includes('--background')) return
    focusWindow(win)
    inbox.push(launchRequests(argv, cwd))
  })
) {
  app.quit()
} else {
  inbox.push(launchRequests(process.argv, process.cwd()))
  const settings = createSettingsStore(join(app.getPath('userData'), 'settings.json'))
  const recovery = new Recovery(app.getPath('userData'), { delayMs: recoveryDelay(process.env) })
  let suite: SuiteHandle | null = null
  let agents: AgentRuntime | null = null

  app.whenReady().then(async () => {
    app.setAppUserModelId('io.github.therealcongo.leafworks')
    if (app.isPackaged) Menu.setApplicationMenu(null)
    // Only the installed program tells Windows to open leafworks:// links with Press; development and test runs never do.
    registerPressProtocol()
    registerIpc(settings)
    registerFileIpc(settings, () => win)
    registerGeneralIpc(inbox)
    registerPdfIpc(settings, () => win)
    registerFontIpc()
    registerExportIpc()
    await recovery.load()
    // The user's styles, before anything lays out, exports or lists a document (the window asks again at start).
    await loadUserStyles(app.getPath('userData'))
    registerRecoveryIpc(recovery)
    // Spelling must be set up before the first window exists, so that no dictionary download is ever started.
    configureSpelling(session.defaultSession, isTestRun())
    registerTemplatesIpc()
    // The sidecar has one writer, the agents' SidecarStore: the window's threads, the figure recorder and the package import go through it too.
    const runtime = setupAgents(settings, () => win)
    agents = runtime
    registerReviewIpc(() => win, runtime.sidecars)
    registerPackagesIpc(() => win, runtime.sidecars)
    suite = registerSuite(settings, () => win, runtime.sidecars)
    registerSwitcher(ipcMain, async () => {
      const exe = (await readSuiteSettings()).SuitePath
      return exe && existsSync(exe) ? exe : null
    })
    const s = await settings.load()
    win = createMainWindow(s.window, (window) => void settings.save({ window }).catch(() => {}), { hidden: background })
    attachSpelling(win, { Menu, test: isTestRun() })
    registerSpellingIpc(ipcMain)
    runtime.attach(win)
    guardClose(win)
    win.on('closed', () => (win = null))
    // Open with for .docx, .pdf and .md: on the first open, and again if this program has moved (installed program only; after the start).
    // writeOpenWith logs its own failures and never rejects; the catch keeps any surprise from becoming an error box.
    setTimeout(() => void writeOpenWith({ platform: process.platform, packaged: app.isPackaged, env: process.env, exe: process.execPath }, app.getPath('userData')).catch(() => {}), 5000).unref()
    if (background) {
      setInterval(() => {
        if (win && !win.isDestroyed() && !win.isVisible() && Date.now() - runtime.lastCall() > IDLE_MS) app.quit()
      }, 30_000).unref()
    }
  })

  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', () => suite?.close())

  // Let the last settings write (the window's place) finish, and take agent.json away, before the process ends.
  let flushed = false
  app.on('before-quit', (e) => {
    if (flushed) return
    e.preventDefault()
    void Promise.allSettled([settings.flush(), recovery.flush(), agents?.stop()]).finally(() => {
      flushed = true
      app.quit()
    })
  })
}
