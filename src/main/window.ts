// Parts ported from RoadWorks src/main/window.ts (2.1.0): the window options, the link guard and appIconPath.
import { app, BrowserWindow, screen, shell } from 'electron'
import { join } from 'path'
import type { WindowState } from '@shared/api'
import { MIN_HEIGHT, MIN_WIDTH, initialBounds } from './windowState'

/**
 * Opens the main window where it was last, and reports its size and place whenever they change. With `hidden` it is
 * created and loaded but not shown (focusWindow shows it).
 */
export function createMainWindow(saved: WindowState | null, remember: (s: WindowState) => void, opts: { hidden?: boolean } = {}): BrowserWindow {
  const b = initialBounds(
    saved,
    screen.getAllDisplays().map((d) => d.workArea)
  )
  // Test runs (PRESS_TEST=1) keep the window off the desktop, as Planner's e2e runs do: shown, so it keeps painting
  // for clicks, typing and screenshots, but off every monitor, without a taskbar button, and never activated.
  const test = isTestRun()
  const win = new BrowserWindow({
    width: b.width,
    height: b.height,
    ...(b.x !== undefined && b.y !== undefined ? { x: b.x, y: b.y } : {}),
    ...(test ? { x: -10000, y: -10000, type: 'toolbar', focusable: false, skipTaskbar: true } : {}),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: 'LeafWorks',
    backgroundColor: '#F4F6F8',
    show: false,
    autoHideMenuBar: true,
    icon: appIconPath(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      webviewTag: false,
      backgroundThrottling: !test && !opts.hidden
    }
  })
  win.once('ready-to-show', () => {
    // Started with --background (by an AI app's connector): the window stays hidden until the user opens Press.
    if (opts.hidden) return
    if (test) return win.showInactive()
    if (b.maximized) win.maximize()
    win.show()
  })

  // Links never navigate the app window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    const dev = process.env['ELECTRON_RENDERER_URL']
    if (dev && url.startsWith(dev)) return
    e.preventDefault()
    if (/^https?:/i.test(url)) void shell.openExternal(url)
  })

  const report = (): void => {
    if (win.isDestroyed() || win.isMinimized()) return
    const n = win.getNormalBounds()
    remember({ x: n.x, y: n.y, width: n.width, height: n.height, maximized: win.isMaximized() })
  }
  let timer: ReturnType<typeof setTimeout> | null = null
  const later = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(report, 600)
  }
  win.on('resize', later)
  win.on('move', later)
  win.on('maximize', report)
  win.on('unmaximize', report)
  win.on('close', () => {
    if (timer) clearTimeout(timer)
    report()
  })

  if (process.env['ELECTRON_RENDERER_URL']) void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
  return win
}

/** True in automated test runs (PRESS_TEST=1): windows stay off screen and never take focus. */
export function isTestRun(): boolean {
  return process.env['PRESS_TEST'] === '1'
}

/** Brings the window to the front, restoring it if it was minimised. Test runs never take focus. */
export function focusWindow(win: BrowserWindow): void {
  if (isTestRun()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

export function appIconPath(): string {
  return app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(__dirname, '../../build/icon.png')
}
