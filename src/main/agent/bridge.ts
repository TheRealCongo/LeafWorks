// Main asks the window to run a tool for a document that is open in it: the window owns open documents, so edits go
// through its store (one undo step per run) and reads see unsaved changes. Follows RoadWorks' agent bridge.
// Calls made while the window's page is still starting (or reloading) wait for it, then go out in order.
import type { IpcMain, IpcMainEvent, BrowserWindow } from 'electron'
import type { AgentCallMeta, AgentToolResult } from '@shared/api'

interface Pending {
  tool: string
  args: Record<string, unknown>
  meta: AgentCallMeta
  resolve(r: AgentToolResult): void
  timer: ReturnType<typeof setTimeout>
  /** Handed to the page that is loaded now (sent again if that page goes away before it answers). */
  sent: boolean
}

const text = (t: string): AgentToolResult => ({ content: [{ type: 'text', text: t }], isError: true })

export class Bridge {
  private waiting = new Map<number, Pending>()
  private seq = 0
  /** The page whose bridge is ready (it said so after starting up), or null while it loads. */
  private readyPage: number | null = null
  private onReady: (() => void)[] = []

  constructor(
    ipc: Pick<IpcMain, 'on'>,
    private readonly getWin: () => Pick<BrowserWindow, 'isDestroyed' | 'webContents'> | null
  ) {
    ipc.on('press:agent.result', (_e: IpcMainEvent, id: number, result: AgentToolResult) => {
      const w = this.waiting.get(id)
      if (!w) return
      clearTimeout(w.timer)
      this.waiting.delete(id)
      w.resolve(result)
    })
    ipc.on('press:agent.ready', (e: IpcMainEvent) => {
      const w = this.getWin()
      if (!w || w.isDestroyed() || e.sender.id !== w.webContents.id) return
      this.readyPage = e.sender.id
      for (const [id, p] of this.waiting) if (!p.sent) this.deliver(id, p)
      for (const f of this.onReady.splice(0)) f()
    })
  }

  /** Whether the main window's page can take tool calls now. */
  ready(): boolean {
    const w = this.getWin()
    return this.readyPage !== null && !!w && !w.isDestroyed() && w.webContents.id === this.readyPage
  }

  /** Resolves true once the page can take calls (at once if it can now), false after `ms`. */
  whenReady(ms: number): Promise<boolean> {
    if (this.ready()) return Promise.resolve(true)
    return new Promise((resolve) => {
      const done = (ok: boolean): void => {
        clearTimeout(timer)
        const i = this.onReady.indexOf(fire)
        if (i >= 0) this.onReady.splice(i, 1)
        resolve(ok)
      }
      const fire = (): void => done(true)
      const timer = setTimeout(() => done(false), ms)
      this.onReady.push(fire)
    })
  }

  private deliver(id: number, p: Pending): void {
    const w = this.getWin()
    if (!this.ready() || !w) return
    p.sent = true
    w.webContents.send('press:agent.call', id, p.tool, p.args, p.meta)
  }

  /** The page is going away (a reload, or its renderer crashed): it takes no calls until it says ready again. */
  pageGone(): void {
    this.readyPage = null
    for (const p of this.waiting.values()) p.sent = false
  }

  /** Watches the window's page: a new document (a reload) or a crashed renderer resets the bridge. */
  watch(win: Pick<BrowserWindow, 'webContents'>): void {
    win.webContents.on('did-navigate', () => this.pageGone())
    win.webContents.on('render-process-gone', () => this.pageGone())
  }

  /** Runs `tool` in the window. The call fails only after `timeoutMs`. */
  call(tool: string, args: Record<string, unknown>, meta: AgentCallMeta, timeoutMs = 60_000): Promise<AgentToolResult> {
    const win = this.getWin()
    if (!win || win.isDestroyed()) return Promise.resolve(text('LeafWorks has no window open to run this in. Open a document in LeafWorks, or give a path to a file.'))
    const id = ++this.seq
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        resolve(text(`LeafWorks did not answer ${tool} within ${Math.round(timeoutMs / 1000)} s. Try again in a moment.`))
      }, timeoutMs)
      const p: Pending = { tool, args, meta, resolve, timer, sent: false }
      this.waiting.set(id, p)
      this.deliver(id, p)
    })
  }
}
