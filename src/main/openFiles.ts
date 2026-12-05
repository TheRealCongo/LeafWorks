// What Press is asked to open when it starts or when a second start hands over its command line: files (.md, .pdf,
// .docx, .leafworks, .press; "Open with" in Explorer starts it this way, build/installer.nsh) and leafworks:// links. No Electron here, so tests load it; the IPC call that gives the window what it was asked
// for is in general.ts.
import path from 'path'
import { parsePressLink, type OpenRequest } from '@shared/openRequest'
import { fileArgs } from './args'

/**
 * Everything a command line asks to open, in order: files named by their extension and leafworks:// links. argv[0] is the
 * program. `p` is the path flavour; tests pass path.win32 to check Windows paths on any OS.
 */
export function launchRequests(argv: string[], cwd: string, p: Pick<typeof path, 'resolve'> = path): OpenRequest[] {
  const out: OpenRequest[] = []
  for (const a of argv.slice(1)) {
    if (/^leafworks:/i.test(a)) {
      const link = parsePressLink(a)
      if (link) out.push(link)
      continue
    }
    const [file] = fileArgs(['', a], cwd, p)
    if (file) out.push({ path: file })
  }
  return out
}

/**
 * Holds what Press was asked to open until the window can take it. Requests that arrive before the interface asked
 * (`take`) wait; later ones go straight to the window through `send`, which says whether it could deliver them.
 */
export class OpenInbox {
  private held: OpenRequest[] = []
  private live = false

  constructor(private readonly send: (requests: OpenRequest[]) => boolean) {}

  push(requests: OpenRequest[]): void {
    if (requests.length === 0) return
    if (this.live && this.send(requests)) return
    this.held.push(...requests)
  }

  /** The interface is listening: hands over everything held, and delivers later requests as they come. */
  take(): OpenRequest[] {
    this.live = true
    return this.held.splice(0)
  }
}
