// The welcome tour (WELCOME.md) and What's new (CHANGELOG.md), and the order they come in. A new profile sees the
// tour, then the first-run questions (FirstRun.tsx); after an update the notes show once. Both can be skipped and are
// reopened from the command palette. `Settings.welcomeSeen` is the last version whose tour or notes were seen.
import { useState } from 'react'
import { create } from 'zustand'
import { boldParts, noteBlocks, notesSince, openingScreen, type ChangelogEntry } from '@shared/changelog'
import { appInfo } from '../../appInfo'
import { CHANGELOG, TOUR } from '../../notes'
import { notify } from '../../store/notices'
import { updateSettings, useSettings } from '../../store/settings'
import { Modal } from '../../ui/dialogs'
import { FirstRun } from './FirstRun'
import './intro.css'

type Screen = 'tour' | 'setup' | 'notes'

interface IntroState {
  screen: Screen | null
  /** The tour is part of the first run: when it ends, the first-run questions follow. */
  first: boolean
  notes: ChangelogEntry[]
}

export const useIntro = create<IntroState>(() => ({ screen: null, first: false, notes: [] }))

/** Records that this version's tour and notes were seen. */
export function markSeen(): void {
  updateSettings({ welcomeSeen: appInfo().version })
}

export function closeIntro(): void {
  useIntro.setState({ screen: null, first: false })
}

/** Shows what the window opens with: the tour and first run on a new profile, What's new after an update, else nothing. */
export function startIntro(): void {
  if (!appInfo().showIntro) return
  const version = appInfo().version
  const seen = useSettings.getState().settings.welcomeSeen
  const which = openingScreen(seen, version)
  if (which === 'first-run') {
    useIntro.setState(TOUR.length ? { screen: 'tour', first: true } : { screen: 'setup', first: true })
  } else if (which === 'notes') {
    const notes = notesSince(CHANGELOG, seen, version)
    if (notes.length) useIntro.setState({ screen: 'notes', first: false, notes })
    else markSeen()
  }
}

/** The tour again (the palette). */
export function openTour(): void {
  if (!TOUR.length) {
    notify('info', 'There is no tour in this version.')
    return
  }
  useIntro.setState({ screen: 'tour', first: false })
}

/** This version's notes again (the palette). */
export function openWhatsNew(): void {
  const notes = notesSince(CHANGELOG, null, appInfo().version)
  if (!notes.length) {
    notify('info', 'There are no release notes for this version yet.')
    return
  }
  useIntro.setState({ screen: 'notes', first: false, notes })
}

function Line({ text }: { text: string }): JSX.Element {
  return (
    <>
      {boldParts(text).map((p, i) => (p.bold ? <strong key={i}>{p.text}</strong> : <span key={i}>{p.text}</span>))}
    </>
  )
}

/** Paragraphs and bullet lists of a tour page or a changelog section. */
function Blocks({ body }: { body: string }): JSX.Element {
  return (
    <>
      {noteBlocks(body).map((b, i) =>
        b.kind === 'ul' ? (
          <ul key={i} className="notes">
            {b.items.map((t, k) => (
              <li key={k}>
                <Line text={t} />
              </li>
            ))}
          </ul>
        ) : b.kind === 'h' ? (
          <div key={i} className="note-sub">
            {b.text}
          </div>
        ) : (
          <p key={i}>
            <Line text={b.text} />
          </p>
        )
      )}
    </>
  )
}

function Tour({ first }: { first: boolean }): JSX.Element {
  const [i, setI] = useState(0)
  const last = i === TOUR.length - 1
  const end = (): void => (first ? useIntro.setState({ screen: 'setup' }) : closeIntro())
  return (
    <Modal
      title="Welcome to LeafWorks"
      className="tour"
      onClose={end}
      actions={
        <>
          <button type="button" className="btn" data-tour="skip" onClick={end}>
            Skip tour
          </button>
          {i > 0 && (
            <button type="button" className="btn" data-tour="back" onClick={() => setI(i - 1)}>
              Back
            </button>
          )}
          <button type="button" className="btn primary" data-tour="next" autoFocus onClick={() => (last ? end() : setI(i + 1))}>
            {last ? (first ? 'Get started' : 'Done') : 'Next'}
          </button>
        </>
      }
    >
      <div className="tour-step num" data-tour-step>
        {i + 1} of {TOUR.length}
      </div>
      <div className="stack">
        <div className="section-head" data-tour-heading>
          {TOUR[i].heading}
        </div>
        <Blocks body={TOUR[i].body} />
      </div>
    </Modal>
  )
}

function WhatsNew({ notes }: { notes: ChangelogEntry[] }): JSX.Element {
  const done = (): void => {
    if (openingScreen(useSettings.getState().settings.welcomeSeen, appInfo().version) === 'notes') markSeen()
    closeIntro()
  }
  return (
    <Modal
      title="What's new"
      className="whatsnew"
      onClose={done}
      actions={
        <button type="button" className="btn primary" data-whatsnew="close" autoFocus onClick={done}>
          Close
        </button>
      }
    >
      <div className="stack" data-whatsnew>
        {notes.map((n) => (
          <div key={n.version} className="stack" data-whatsnew-version={n.version}>
            <div className="section-head">LeafWorks {n.version}</div>
            <Blocks body={n.body} />
          </div>
        ))}
      </div>
    </Modal>
  )
}

/** Draws the tour, the first-run questions or What's new, whichever is open. Mounted once by App. */
export function IntroHost(): JSX.Element | null {
  const { screen, first, notes } = useIntro()
  if (screen === 'tour') return <Tour first={first} />
  if (screen === 'setup') return <FirstRun />
  if (screen === 'notes') return <WhatsNew notes={notes} />
  return null
}
