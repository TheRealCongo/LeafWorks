// Saved actions (Acrobat's Action Wizard): make a named list of steps once, then run it on any number of PDFs. The
// results go into a folder picked when it runs, as new files; the originals are not changed. Actions are kept in
// Settings; a password step asks for the password each time and never saves it.
import { useState } from 'react'
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react'
import { newId } from '@shared/ids'
import { runActionFile, STEP_LABEL, newStep, type BatchAction, type BatchStep, type NumberPlace } from '@shared/pdf/batch'
import { claimNote } from '@shared/pdf/pdfaConvert'
import { Modal, confirmDialog, promptText } from '../../../ui/dialogs'
import { notify } from '../../../store/notices'
import { Cancelled, runWithProgress } from '../../../store/progress'
import { updateSettings, useSettings } from '../../../store/settings'
import { reencodeImage } from '../reduceSize'
import { closeDialog } from './dialogStore'
import { reportError, Row } from './common'

const nameOf = (p: string): string => p.split(/[\\/]/).pop() || p
const OPS = Object.keys(STEP_LABEL) as BatchStep['op'][]
/** One empty list, so the settings selector returns the same value each time when there are no actions. */
const NONE: BatchAction[] = []

function saveActions(list: BatchAction[]): void {
  const pdf = useSettings.getState().settings.pdf
  updateSettings({ pdf: { ...pdf, actions: list } })
}

function StepRow({ s, i, count, change }: { s: BatchStep; i: number; count: number; change: (next: BatchStep | null, move?: number) => void }): JSX.Element {
  return (
    <li className="action-step" data-step={s.op}>
      <span className="num">{i + 1}</span>
      <span className="what">{STEP_LABEL[s.op]}</span>
      {s.op === 'rotate' && (
        <select className="field" aria-label="Turn" value={s.degrees} onChange={(e) => change({ op: 'rotate', degrees: Number(e.target.value) as 90 | 180 | 270 })}>
          <option value={90}>Right</option>
          <option value={180}>Half a turn</option>
          <option value={270}>Left</option>
        </select>
      )}
      {s.op === 'pageNumbers' && (
        <>
          <input className="field" aria-label="Page number text" data-step-text value={s.text} onChange={(e) => change({ ...s, text: e.target.value })} title="{page}, {pages}, {date} and {file} are filled in" />
          <select className="field" aria-label="Where" value={s.place} onChange={(e) => change({ ...s, place: e.target.value as NumberPlace })}>
            <option value="footer-center">Bottom middle</option>
            <option value="footer-right">Bottom right</option>
            <option value="header-right">Top right</option>
          </select>
        </>
      )}
      {s.op === 'watermark' && <input className="field" aria-label="Watermark text" data-step-text value={s.text} onChange={(e) => change({ ...s, text: e.target.value })} />}
      <span className="grow" />
      <button type="button" className="iconbtn" aria-label="Earlier" disabled={i === 0} onClick={() => change(s, -1)}>
        <ArrowUp />
      </button>
      <button type="button" className="iconbtn" aria-label="Later" disabled={i === count - 1} onClick={() => change(s, 1)}>
        <ArrowDown />
      </button>
      <button type="button" className="iconbtn" aria-label="Remove the step" data-step-remove onClick={() => change(null)}>
        <Trash2 />
      </button>
    </li>
  )
}

async function runAction(a: BatchAction): Promise<void> {
  const files = await window.press.pdf.pick('pdf')
  if (!files?.length) return
  const dir = await window.press.pdf.pickFolder(`Put the results of "${a.name}" in`)
  if (!dir) return
  let password: string | undefined
  if (a.steps.some((s) => s.op === 'protect')) {
    password = (await promptText(`Run "${a.name}"`, 'The password to protect the files with. It is not saved.', '', { password: true, confirmLabel: 'Run' })) ?? undefined
    if (!password) return
  }
  const done: { name: string; bytes: Uint8Array }[] = []
  const failed: string[] = []
  // What happened to each PDF/A file's claim, one sentence each.
  const archives: string[] = []
  try {
    await runWithProgress(
      `Running ${a.name}`,
      async (signal) => {
        for (const f of files) {
          if (signal.aborted) throw new Cancelled()
          try {
            const file = await window.press.pdf.read(f)
            const out = await runActionFile(file.bytes, a.steps, { fileName: nameOf(f), reencode: reencodeImage, password })
            const name = `${nameOf(f).replace(/\.pdf$/i, '')} (${a.name}).pdf`
            done.push({ name, bytes: out.bytes })
            if (out.pdfa) archives.push(claimNote(out.pdfa, name))
          } catch (e) {
            failed.push(`${nameOf(f)}: ${e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)}`)
          }
        }
      },
      { cancellable: true }
    )
    const written = done.length ? await window.press.pdf.writeFiles(dir, done) : []
    if (written.length) notify(failed.length ? 'warn' : 'ok', `Ran "${a.name}" on ${written.length} file${written.length === 1 ? '' : 's'} into ${dir}.${archives.length ? ` ${archives.join(' ')}` : ''}${failed.length ? ` ${failed.length} failed: ${failed.join('; ')}` : ''}`)
    else notify('error', `"${a.name}" made no files. ${failed.join('; ')}`)
  } catch (e) {
    if (e instanceof Cancelled) notify('info', `"${a.name}" was stopped; no files were written.`)
    else reportError(`Running "${a.name}"`, e)
  }
}

export function ActionsDialog(): JSX.Element {
  const saved = useSettings((s) => s.settings.pdf.actions ?? NONE)
  const [draft, setDraft] = useState<BatchAction | null>(saved[0] ? structuredClone(saved[0]) : null)
  const isSaved = (id: string): boolean => saved.some((a) => a.id === id)
  const dirty = !!draft && JSON.stringify(saved.find((a) => a.id === draft.id) ?? null) !== JSON.stringify(draft)

  const pick = (id: string): void => {
    const a = saved.find((x) => x.id === id)
    if (a) setDraft(structuredClone(a))
  }
  const save = (): BatchAction | null => {
    if (!draft) return null
    const a = { ...draft, name: draft.name.trim() }
    if (!a.name) return notify('warn', 'Give the action a name.'), null
    if (!a.steps.length) return notify('warn', 'Add at least one step.'), null
    if (a.steps.some((s) => (s.op === 'pageNumbers' || s.op === 'watermark') && !s.text.trim())) return notify('warn', 'A page number or watermark step needs its text.'), null
    saveActions(isSaved(a.id) ? saved.map((x) => (x.id === a.id ? a : x)) : [...saved, a])
    setDraft(a)
    return a
  }
  const remove = async (): Promise<void> => {
    if (!draft) return
    if (isSaved(draft.id) && !(await confirmDialog({ title: 'Delete the action', message: `Delete "${draft.name}"? Files it made are kept.`, confirmLabel: 'Delete', danger: true }))) return
    const rest = saved.filter((a) => a.id !== draft.id)
    saveActions(rest)
    setDraft(rest[0] ? structuredClone(rest[0]) : null)
  }
  const change = (i: number, next: BatchStep | null, move = 0): void => {
    if (!draft) return
    const steps = [...draft.steps]
    if (!next) steps.splice(i, 1)
    else if (move) {
      steps.splice(i, 1)
      steps.splice(i + move, 0, next)
    } else steps[i] = next
    setDraft({ ...draft, steps })
  }

  return (
    <Modal
      title="Actions"
      wide
      onClose={closeDialog}
      actions={
        <>
          <button type="button" className="btn" onClick={closeDialog}>
            Close
          </button>
          <button type="button" className="btn" data-action-save disabled={!draft || !dirty} onClick={() => void save()}>
            Save
          </button>
          <button
            type="button"
            className="btn primary"
            data-action-run
            disabled={!draft || !draft.steps.length}
            onClick={() => {
              const a = dirty ? save() : draft
              if (a) {
                closeDialog()
                void runAction(a)
              }
            }}
          >
            Run on files...
          </button>
        </>
      }
    >
      <div className="actions-dialog" data-actions>
        <div className="actions-list">
          {saved.map((a) => (
            <button key={a.id} type="button" className={draft?.id === a.id ? 'row lit' : 'row'} data-action={a.name} onClick={() => pick(a.id)}>
              {a.name}
            </button>
          ))}
          <button type="button" className="btn sm" data-action-new onClick={() => setDraft({ id: newId('a_'), name: 'New action', steps: [] })}>
            New action
          </button>
        </div>
        {draft ? (
          <div className="action-edit">
            <Row label="Name">
              <input className="field" data-action-name value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </Row>
            <ol className="action-steps">
              {draft.steps.map((s, i) => (
                <StepRow key={i} s={s} i={i} count={draft.steps.length} change={(n, m) => change(i, n, m)} />
              ))}
            </ol>
            {!draft.steps.length && <p className="hint">No steps yet. Add the first one.</p>}
            <Row label="Add a step">
              <select className="field" data-step-add value="" onChange={(e) => e.target.value && setDraft({ ...draft, steps: [...draft.steps, newStep(e.target.value as BatchStep['op'])] })}>
                <option value="">Choose a step...</option>
                {OPS.map((op) => (
                  <option key={op} value={op}>
                    {STEP_LABEL[op]}
                  </option>
                ))}
              </select>
            </Row>
            <button type="button" className="btn sm" data-action-delete onClick={() => void remove()}>
              Delete this action
            </button>
          </div>
        ) : (
          <p className="hint">No actions yet. An action is a list of steps, such as Reduce file size then Add page numbers, that runs on many PDFs at once.</p>
        )}
      </div>
    </Modal>
  )
}
