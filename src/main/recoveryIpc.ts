// The handlers for `window.press.recovery`. The logic is in recovery.ts, which tests load without Electron.
import type { RecoveryItem } from '@shared/api'
import { handle } from './ipc'
import type { Recovery } from './recovery'

interface DirtyInfo {
  path: string | null
  name: string
  text: string
  editedAt: number
}

export function registerRecoveryIpc(recovery: Recovery): void {
  handle('press:recovery.dirty', (id: string, info: DirtyInfo) => {
    recovery.dirty(String(id), {
      path: typeof info?.path === 'string' ? info.path : null,
      name: String(info?.name ?? ''),
      text: String(info?.text ?? ''),
      editedAt: Number.isFinite(info?.editedAt) ? info.editedAt : Date.now()
    })
  })
  handle('press:recovery.clean', (id: string) => recovery.clean(String(id)))
  handle('press:recovery.list', (): RecoveryItem[] => recovery.list())
  handle('press:recovery.take', (id: string, newId: string) => recovery.take(String(id), String(newId)))
  handle('press:recovery.discard', (id: string) => recovery.discard(String(id)))
}
