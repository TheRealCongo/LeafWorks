/**
 * F6 and Shift+F6 move between the regions of the window in a fixed order: the top bar, the toolbar, every visible pane
 * of the page from left to right, then the status bar, and round again. Each region is entered where a person would
 * expect: the editor puts the caret in the text, the bars land on their first button, any other pane takes the focus
 * itself and Tab goes on into it.
 */

const REGION = '.topbar, .toolbar, .statusbar, [data-pane]'

/** The regions on screen, in order. */
export function regions(): HTMLElement[] {
  const shown = (el: Element): el is HTMLElement => el instanceof HTMLElement && el.getClientRects().length > 0
  const top = document.querySelector('.topbar')
  const tool = document.querySelector('.toolbar')
  const bottom = document.querySelector('.statusbar')
  const panes = [...document.querySelectorAll('#page-root > .page:not([hidden]) [data-pane]')]
  return [top, tool, ...panes, bottom].filter((el): el is HTMLElement => !!el && shown(el))
}

/** The region the focus is in, or null when it is in none (the body, a popup). */
export function regionOf(el: Element | null): HTMLElement | null {
  return (el?.closest(REGION) as HTMLElement | null) ?? null
}

/** The name a region goes by: `top`, `tool`, `bottom` (the status bar), or the pane's id. */
export function regionName(el: HTMLElement): string {
  if (el.classList.contains('topbar')) return 'top'
  if (el.classList.contains('toolbar')) return 'tool'
  if (el.classList.contains('statusbar')) return 'bottom'
  return el.dataset.pane ?? ''
}

function enter(el: HTMLElement): void {
  if (el.dataset.pane === 'editor') {
    const text = el.querySelector<HTMLElement>('.doc-surface[contenteditable="true"]')
    if (text) {
      text.focus({ preventScroll: true })
      return
    }
  }
  if (el.classList.contains('topbar') || el.classList.contains('toolbar') || el.classList.contains('statusbar')) {
    el.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
    return
  }
  el.focus({ preventScroll: true })
}

/** Moves the focus to the next (1) or previous (-1) region. */
export function cycleRegion(dir: 1 | -1): void {
  const all = regions()
  if (!all.length) return
  const here = regionOf(document.activeElement)
  const at = here ? all.indexOf(here) : -1
  const next = at < 0 ? (dir > 0 ? 0 : all.length - 1) : (at + dir + all.length) % all.length
  enter(all[next])
}
