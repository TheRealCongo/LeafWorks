/**
 * How the window shows the document: Focus (F11 hides the Outline, the Inspector and both bars; Esc leaves it) and the
 * zoom (Ctrl+=, Ctrl+-, Ctrl+0 and Ctrl+wheel, 50 to 200 %). Zoom scales the document only, through the --doc-zoom
 * variable that the document surface reads, and is kept in settings as view.zoom. Word documents are shown in Print
 * Layout or one continuous page (view.wordLayout). None of these is ever written to a file.
 */
import { create } from 'zustand'
import { ZOOM_DEFAULT, clampZoom, nextZoom } from '@shared/settings'
import { modalOpen } from '../ui/dialogs'
import { updateSettings, useSettings } from './settings'
import { usePages } from './pages'

export const useView = create<{ focus: boolean }>(() => ({ focus: false }))

export function setFocusMode(on: boolean): void {
  if (useView.getState().focus !== on) useView.setState({ focus: on })
}

export function toggleFocusMode(): void {
  setFocusMode(!useView.getState().focus)
}

export const zoomPercent = (): number => useSettings.getState().settings.view.zoom

export function setZoom(percent: number): void {
  const zoom = clampZoom(percent)
  // The whole view object, so the Word layout choice beside the zoom is kept.
  if (zoom !== zoomPercent()) updateSettings({ view: { ...useSettings.getState().settings.view, zoom } })
}

/** How Word documents are shown: Print Layout (each page a sheet, the default) or one continuous page. */
export type WordLayout = 'print' | 'continuous'

export const wordLayout = (): WordLayout => (useSettings.getState().settings.view.wordLayout === 'continuous' ? 'continuous' : 'print')

/** Switches every Word document to Print Layout or the continuous view; kept in settings, never in a .docx. */
export function setWordLayout(layout: WordLayout): void {
  if (layout === wordLayout()) return
  const { zoom } = useSettings.getState().settings.view
  updateSettings({ view: layout === 'continuous' ? { zoom, wordLayout: 'continuous' } : { zoom } })
}

export function zoomBy(dir: 1 | -1): void {
  setZoom(nextZoom(zoomPercent(), dir))
}

export function resetZoom(): void {
  setZoom(ZOOM_DEFAULT)
}

function applyZoom(percent: number): void {
  document.documentElement.style.setProperty('--doc-zoom', String(percent / 100))
}

/** Applies the saved zoom, keeps it applied, and wires Ctrl+wheel and Esc. Call once, after the settings are loaded. */
export function installView(): void {
  applyZoom(zoomPercent())
  useSettings.subscribe((s, prev) => {
    if (s.settings.view.zoom !== prev.settings.view.zoom) applyZoom(s.settings.view.zoom)
  })
  // Focus belongs to the Write page: leaving the page leaves Focus.
  usePages.subscribe((s, prev) => {
    if (s.page !== prev.page) setFocusMode(false)
  })

  let acc = 0
  window.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey) return
      // Ctrl+wheel never zooms the interface; over the document it zooms the document.
      e.preventDefault()
      if (!(e.target instanceof Element) || !e.target.closest('.doc-scroll')) return
      acc += e.deltaY
      if (Math.abs(acc) < 50) return
      zoomBy(acc < 0 ? 1 : -1)
      acc = 0
    },
    { passive: false }
  )

  // Esc is taken before the editor sees it: in Focus the text has no use for it, and the way out must always work.
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || modalOpen() || !useView.getState().focus) return
      e.preventDefault()
      e.stopPropagation()
      setFocusMode(false)
    },
    true
  )
}
