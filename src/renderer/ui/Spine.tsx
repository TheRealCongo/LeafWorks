/**
 * The Spine frame around every page: the spine (app name, app switcher, utilities) on the left, then the top bar (page
 * tabs, readouts, Ctrl K), the toolbar (file actions, page tools, panel toggles) and the status bar. App.tsx lays them
 * out; nothing here knows what a page shows.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { CircleHelp, Search, Settings as Gear } from 'lucide-react'
import { NO_SWITCH_TEXT, SELF_APP_ID, WORKS_APPS, type AppsAvailable } from '@shared/works'
import iconUrl from '../../../build/icon.png?url'
import { onAccent } from '../features/theme/accent'
import { notify } from '../store/notices'
import { paneVisible, setPage, togglePane, usePages } from '../store/pages'
import { openPalette } from './Palette'
import { Readout } from './Readout'
import { ordered, panesOf, readoutShown, runCommand, useRegistry } from './registry'
import { openSettings } from './SettingsPopup'

/** Registered "left" items with an order below this are file actions (New, Open, Export); the rest are page tools (Zoom). */
const FILE_ACTIONS_BELOW = 40
/** Registered "right" items with an order from this on sit at the far right of the status bar (the version). */
const STATUS_END_FROM = 100

/** The switcher: opens another Works app or brings its window forward; a toast says when it can't. */
export async function openWorksApp(id: string): Promise<void> {
  const text = await window.press.works.openApp(id)
  if (text) notify(text === NO_SWITCH_TEXT ? 'ok' : 'error', text)
}

const hexRgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]

/** The left column: the app's name, the switcher between Works apps, and the utilities (Settings, Help). */
export function Spine(): JSX.Element {
  const [avail, setAvail] = useState<AppsAvailable>({})
  useEffect(() => {
    void window.press.works.apps().then(setAvail).catch(() => {})
  }, [])
  return (
    <aside className="spine" aria-label="LeafWorks">
      <div className="brand">
        {/* The icon keeps its own colors whatever the theme. */}
        <img className="logo" src={iconUrl} alt="" draggable={false} />
      </div>
      <div className="brand-name">LeafWorks</div>
      <nav className="switcher" aria-label="Works apps">
        {WORKS_APPS.map((a) => {
          const current = a.id === SELF_APP_ID
          return (
            <button
              key={a.id}
              type="button"
              className={`sw${current ? ' current' : ''}${!current && avail[a.id] === false ? ' dim' : ''}`}
              style={{ background: a.colour, color: onAccent(hexRgb(a.colour)) }}
              title={a.name}
              aria-label={a.name}
              aria-current={current ? 'true' : undefined}
              data-app={a.id}
              onClick={() => !current && void openWorksApp(a.id)}
            >
              {a.code}
            </button>
          )
        })}
      </nav>
      <div className="utils">
        <button type="button" className="ub" title="Settings" aria-label="Settings" data-gear onClick={() => openSettings()}>
          <Gear />
        </button>
        <HelpMenu />
      </div>
    </aside>
  )
}

/** Help: the Welcome tour, What's new and the shortcuts list (the same commands the palette lists). */
function HelpMenu(): JSX.Element {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent): void => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', esc)
    }
  }, [open])
  const pick = (id: string) => (): void => {
    setOpen(false)
    runCommand(id)
  }
  return (
    <div className="help" ref={box}>
      <button type="button" className="ub" title="Help" aria-label="Help" aria-expanded={open} aria-haspopup="menu" data-help onClick={() => setOpen(!open)}>
        <CircleHelp />
      </button>
      {open && (
        <div className="menu" role="menu">
          <button type="button" role="menuitem" data-help-item="welcome" onClick={pick('help.welcome')}>
            Welcome tour
          </button>
          <button type="button" role="menuitem" data-help-item="whatsnew" onClick={pick('help.whatsnew')}>
            What's new
          </button>
          <button type="button" role="menuitem" data-help-item="shortcuts" onClick={pick('help.shortcuts')}>
            All shortcuts
            <span className="k">?</span>
          </button>
        </div>
      )}
    </div>
  )
}

/** Page tabs, the page's readouts and the Ctrl K button (which opens the command palette). */
export function TopBar(): JSX.Element {
  const current = usePages((s) => s.page)
  const pageRec = useRegistry((s) => s.pages)
  const readoutRec = useRegistry((s) => s.readouts)
  const pages = useMemo(() => ordered(pageRec), [pageRec])
  const readouts = useMemo(() => ordered(readoutRec).filter((r) => readoutShown(r, current)), [current, readoutRec])
  return (
    <header className="topbar">
      <nav className="pagetabs" aria-label="Pages">
        {pages.map((p) => {
          const Icon = p.icon
          return (
            <button
              key={p.id}
              type="button"
              className={p.id === current ? 'tab lit' : 'tab'}
              aria-current={p.id === current ? 'page' : undefined}
              data-page-tab={p.id}
              title={p.key ? `${p.label} (${p.key})` : p.label}
              onClick={() => setPage(p.id)}
            >
              {Icon && <Icon />}
              {p.label}
            </button>
          )
        })}
      </nav>
      <div className="spacer" />
      {readouts.map((r) => (
        <Readout key={r.id} def={r} />
      ))}
      <button type="button" className="search-cmd" data-search-commands title="Search commands (Ctrl K)" onClick={openPalette}>
        <Search />
        <span className="grow">Search commands</span>
        <kbd>Ctrl K</kbd>
      </button>
    </header>
  )
}

/** File actions on the left, the page's own tools in the middle, the panel toggles on the right. */
export function Toolbar(): JSX.Element {
  const page = usePages((s) => s.page)
  const shown = usePages((s) => s.panes)
  const paneRec = useRegistry((s) => s.panes)
  const itemRec = useRegistry((s) => s.bottomItems)
  const panes = useMemo(() => panesOf(page, paneRec), [page, paneRec])
  const items = useMemo(() => ordered(itemRec).filter((i) => i.side === 'left'), [itemRec])
  return (
    <div className="toolbar" role="toolbar" aria-label="Actions">
      <div className="tb-group tb-file">
        {items
          .filter((i) => i.order < FILE_ACTIONS_BELOW)
          .map((i) => (
            <i.Component key={i.id} />
          ))}
      </div>
      <div className="tb-group tb-page">
        {items
          .filter((i) => i.order >= FILE_ACTIONS_BELOW)
          .map((i) => (
            <i.Component key={i.id} />
          ))}
      </div>
      <div className="tb-group panels" role="group" aria-label="Panels">
        <span className="tb-label">Panels</span>
        {panes.map((p) => {
          const on = paneVisible(p, shown)
          return (
            <button
              key={p.id}
              type="button"
              className={on ? 'tab lit' : 'tab'}
              aria-pressed={on}
              data-pane-tab={p.id}
              title={on ? `Hide ${p.label}` : `Show ${p.label}`}
              onClick={() => togglePane(page, p.id)}
            >
              {p.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** Jobs and the Agents switch on the left, the version on the far right. */
export function StatusBar(): JSX.Element {
  const itemRec = useRegistry((s) => s.bottomItems)
  const items = useMemo(() => ordered(itemRec).filter((i) => i.side === 'right'), [itemRec])
  return (
    <footer className="statusbar">
      {items
        .filter((i) => i.order < STATUS_END_FROM)
        .map((i) => (
          <i.Component key={i.id} />
        ))}
      <span className="spacer" />
      {items
        .filter((i) => i.order >= STATUS_END_FROM)
        .map((i) => (
          <i.Component key={i.id} />
        ))}
    </footer>
  )
}
