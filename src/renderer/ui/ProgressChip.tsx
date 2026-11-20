// The bottom bar's progress chip (brief 04): the oldest job still running after 400 ms, with Cancel after 2 s.
import { useProgress } from '../store/progress'

export function ProgressChip(): JSX.Element | null {
  const job = useProgress((s) => s.jobs.find((j) => j.shown))
  if (!job) return null
  return (
    <span className="progress-chip" role="status" aria-live="polite" data-progress={job.label}>
      <span className="spinner" aria-hidden="true" />
      <span className="lbl">{job.label}</span>
      {job.offerCancel && job.cancel && (
        <button type="button" className="btn sm" data-progress-cancel onClick={() => job.cancel?.()}>
          Cancel
        </button>
      )}
    </span>
  )
}
