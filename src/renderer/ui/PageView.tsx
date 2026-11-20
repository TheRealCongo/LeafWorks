import { useMemo } from 'react'
import { paneVisible, usePages } from '../store/pages'
import { panesOf, useRegistry, type PageDef, type PageProps } from './registry'

/** The default page layout: the panes side by side, fixed-width ones at their width, the rest sharing the room. */
export function PaneRow({ panes }: PageProps): JSX.Element {
  return (
    <>
      {panes.map(({ def, visible }) => (
        <div
          key={def.id}
          className={def.width ? 'pane-slot' : 'pane-slot grow'}
          style={def.width ? { width: def.width, flex: 'none' } : undefined}
          data-pane-slot={def.id}
          hidden={!visible}
        >
          <def.Component />
        </div>
      ))}
    </>
  )
}

/** One page. Pages that aren't on screen stay mounted but hidden, so they keep their state. */
export function PageView({ page, active }: { page: PageDef; active: boolean }): JSX.Element {
  const rec = useRegistry((s) => s.panes)
  const shown = usePages((s) => s.panes)
  const panes = useMemo(() => panesOf(page.id, rec).map((def) => ({ def, visible: paneVisible(def, shown) })), [page.id, rec, shown])
  const Layout = page.Component ?? PaneRow
  return (
    <section className="page" data-page={page.id} hidden={!active} aria-label={page.label}>
      <Layout page={page} panes={panes} />
    </section>
  )
}
