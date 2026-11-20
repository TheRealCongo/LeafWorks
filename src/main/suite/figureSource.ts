// Where a figure came from, in the document's sidecar (`<name>.press.json`, docs/spec/files.md). The sidecar's model
// is src/shared/review/sidecar.ts and its one writer is SidecarStore (src/main/review.ts): a figure is recorded as one
// change to `figures`, queued with every other change, so a thread or suggestion written at the same time stays.
import type { FigureSource } from '@shared/review/sidecar'
import type { SidecarStore } from '../review'

/** Records that the figure at `figurePath` (as written in the .md) came from `source`. Replaces an earlier source of that figure. */
export async function recordFigureSource(sidecars: SidecarStore, docPath: string, figurePath: string, source: FigureSource): Promise<void> {
  await sidecars.update(docPath, (s) => ({ ...s, figures: { ...s.figures, [figurePath]: source } }))
}

/** The figure sources a document's sidecar records, by figure path. A missing or broken file gives none. */
export async function readFigureSources(sidecars: SidecarStore, docPath: string): Promise<Record<string, FigureSource>> {
  return (await sidecars.read(docPath)).figures
}
