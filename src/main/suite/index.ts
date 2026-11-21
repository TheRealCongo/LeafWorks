// The Electron side of the suite link: creates the StandaloneLink on `%APPDATA%\LeafWorks\inbox\`, hands what
// reaches it to the window, and answers the `window.press.suite` calls. The rest of the app only sees SuiteLink;
// a link through BaseWorks would be chosen here, if BaseWorks ever offers one.
import { app, BrowserWindow, Notification } from 'electron'
import { join } from 'path'
import type { RefusedPayload, SuiteNotice } from '@shared/api'
import type { FigureSource } from '@shared/review/sidecar'
import type { Payload, SuiteLink } from '@shared/suite/link'
import { validatePayload } from '@shared/suite/payloads'
import { importFigure, requirePath } from '../files'
import { handle } from '../ipc'
import type { SidecarStore } from '../review'
import type { SettingsStore } from '../settings'
import { readFigureSources, recordFigureSource } from './figureSource'
import { StandaloneLink, type Notice } from './standalone'

/** True in automated test runs: nothing may be shown on the desktop, so notifications are only recorded. */
const isTest = (): boolean => process.env['PRESS_TEST'] === '1'

export interface SuiteHandle {
  link: SuiteLink
  /** Stops watching the inbox. */
  close(): void
}

function describe(p: Payload): Notice | null {
  if (p.kind === 'transcript') return { title: 'Minutes from VoxWorks', body: p.title }
  if (p.kind === 'figure') return { title: `Figure from ${p.from === 'planner' ? 'RoadWorks' : 'ClipWorks'}`, body: p.caption || 'A picture was added to your document.' }
  return null
}

/** Starts the suite link. Call once, after the app is ready; `getWin` is the main window. */
export function registerSuite(settings: SettingsStore, getWin: () => BrowserWindow | null, sidecars: SidecarStore): SuiteHandle {
  let ready = false
  const queue: Payload[] = []
  const refusals: RefusedPayload[] = []

  const send = (channel: string, ...args: unknown[]): boolean => {
    const win = getWin()
    if (!ready || !win || win.isDestroyed() || win.webContents.isDestroyed()) return false
    win.webContents.send(channel, ...args)
    return true
  }

  const link = new StandaloneLink({
    inbox: join(app.getPath('userData'), 'inbox'),
    appData: app.getPath('appData'),
    member: async () => (await settings.load()).profile.name,
    // Test runs never show a notification: the link records the call and nothing else happens.
    show: isTest()
      ? undefined
      : (n) => {
          if (!Notification.isSupported()) return
          const note = new Notification({ title: n.title, body: n.body, silent: true })
          note.on('click', () => {
            const win = getWin()
            if (win && !win.isDestroyed()) {
              if (win.isMinimized()) win.restore()
              win.show()
              win.focus()
              if (n.open) send('press:suite.payload', n.open)
            }
          })
          note.show()
        },
    onRefused: (file, reason) => {
      const r = { file, reason }
      if (!send('press:suite.refused', r)) refusals.push(r)
    }
  })

  link.onPayload((p) => {
    // A notification only when Press isn't the window in front: it would tell you what you are looking at.
    const win = getWin()
    const note = describe(p)
    if (note && !(win && !win.isDestroyed() && win.isFocused())) link.notify(note)
    if (!send('press:suite.payload', p)) queue.push(p)
  })

  handle('press:suite.ready', (): Payload[] => {
    ready = true
    for (const r of refusals.splice(0)) send('press:suite.refused', r)
    return queue.splice(0)
  })
  handle('press:suite.member', () => link.member())
  handle('press:suite.addFigure', async (docPath: string, payload: unknown): Promise<{ path: string; warning?: string }> => {
    const checked = validatePayload(payload)
    if (!checked.ok || checked.payload.kind !== 'figure') throw new Error("Couldn't add the figure: the payload isn't a figure. Send it again from the app it came from.")
    const rel = await importFigure(requirePath(docPath), checked.payload.png)
    try {
      await recordFigureSource(sidecars, docPath, rel, checked.payload.source)
      return { path: rel }
    } catch (e) {
      return { path: rel, warning: e instanceof Error ? e.message : String(e) }
    }
  })
  handle('press:suite.figureSources', (docPath: string) => readFigureSources(sidecars, requirePath(docPath)))
  handle('press:suite.requestRender', (source: FigureSource) => link.requestRender(source))
  handle('press:suite.notified', (): SuiteNotice[] => (isTest() ? link.notices.map(({ title, body }) => ({ title, body })) : []))

  return { link, close: () => link.close() }
}
