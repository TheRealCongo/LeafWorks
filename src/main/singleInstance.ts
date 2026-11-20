// One place for Press's single-instance rule: the first Press to start keeps the lock, and a second start hands its
// command line to it (files to open, leafworks:// links) and quits. Call it once, early in src/main/index.ts, before any
// window is made. The command line (milestone 5) runs its own check before this: a CLI run must not take the lock.
import { app } from 'electron'

/**
 * Takes the single-instance lock. Returns false when another Press has it (the caller quits). While this Press is
 * the one running, `onSecond` is called with the argv and working folder of each later start.
 */
export function claimSingleInstance(onSecond: (argv: string[], cwd: string) => void): boolean {
  if (!app.requestSingleInstanceLock()) return false
  app.on('second-instance', (_event, argv, cwd) => onSecond(argv, cwd))
  return true
}
