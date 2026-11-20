import type { AppInfo } from '@shared/api'

let info: AppInfo = { version: '', platform: '', test: false, showIntro: false }

/** What main reported at start: the version, the platform and whether this is a test run. */
export function appInfo(): AppInfo {
  return info
}

export function setAppInfo(i: AppInfo): void {
  info = i
}
