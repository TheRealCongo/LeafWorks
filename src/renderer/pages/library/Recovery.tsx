/**
 * Library › Recovery: what Press kept when it stopped with unsaved changes (a crash, a power cut). Each document
 * shows when its copy was made, with Open recovered (a tab marked as changed; nothing is written to the file until the
 * writer saves) and Discard. The pane is registered only while there is something to recover.
 */
import { LifeBuoy } from 'lucide-react'
import type { RecoveryItem } from '@shared/api'
import { discardRecovered, openRecovered, useRecovery } from '../../store/recovery'
import { confirmDialog } from '../../ui/dialogs'
import { Pane } from '../../ui/Pane'
import { registerPane, type PaneDef } from '../../ui/registry'

function when(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString()
}

async function discard(item: RecoveryItem): Promise<void> {
  const ok = await confirmDialog({
    title: 'Discard recovered text',
    message: `Throw away the unsaved changes LeafWorks kept for ${item.name}? They can't be brought back.`,
    confirmLabel: 'Discard',
    danger: true
  })
  if (ok) await discardRecovered(item)
}

export function RecoveryPane(): JSX.Element {
  const items = useRecovery((s) => s.items)
  return (
    <Pane id="recovery" title="Recovery" badge={items.length ? String(items.length) : undefined}>
      <div className="recovery-note">
        <LifeBuoy />
        <p>LeafWorks stopped before these were saved. Open one to get its text back, or discard it.</p>
      </div>
      <ul className="recovery" data-recovery>
        {items.map((r) => (
          <li key={r.id} className="recovery-item" data-recovery-item={r.id}>
            <div className="what">
              <span className="name">{r.name}</span>
              <span className="when num">{when(r.at)}</span>
              <span className="path">{r.path ?? 'Never saved'}</span>
            </div>
            <div className="acts">
              <button type="button" className="btn sm primary" data-recovery-open={r.id} onClick={() => void openRecovered(r)}>
                Open recovered
              </button>
              <button type="button" className="btn sm" data-recovery-discard={r.id} onClick={() => void discard(r)}>
                Discard
              </button>
            </div>
          </li>
        ))}
      </ul>
    </Pane>
  )
}

export const recoveryPane: PaneDef = { page: 'library', id: 'recovery', label: 'Recovery', order: 5, defaultVisible: true, Component: RecoveryPane }

/** Shows the Recovery pane while the last run left copies, and removes it when none are left. */
export function installRecoveryPane(): void {
  let off: (() => void) | null = null
  const sync = (): void => {
    const any = useRecovery.getState().items.length > 0
    if (any && !off) off = registerPane(recoveryPane)
    else if (!any && off) {
      off()
      off = null
    }
  }
  useRecovery.subscribe(sync)
  sync()
}
