// leafworks:// links. Windows is told to hand them to Press only by the installed program: a development run or a test
// run (PRESS_TEST=1) never writes the registry. The links themselves are read in src/shared/openRequest.ts and
// reach the window as open requests (openFiles.ts). The .leafworks and .press file types are the installer's job (electron-builder.yml).
import { app } from 'electron'
import { PRESS_SCHEME } from '@shared/openRequest'

/** True only for the installed program outside test runs. */
export function shouldRegisterProtocol(packaged: boolean, env: NodeJS.ProcessEnv): boolean {
  return packaged && env['PRESS_TEST'] !== '1'
}

/** Registers leafworks:// for the current user. Returns whether it was registered. */
export function registerPressProtocol(): boolean {
  if (!shouldRegisterProtocol(app.isPackaged, process.env)) return false
  try {
    return app.setAsDefaultProtocolClient(PRESS_SCHEME)
  } catch {
    return false
  }
}
