// The user's styles in the window (docs/spec/files.md, Styles). Main reads `%APPDATA%\LeafWorks\styles`; the window
// takes the same list for styleForDoc, puts each user style's screen.css in the page (the Draft view; the built-in
// styles' screen.css files are bundled by the Write page), and Library › Styles lists every style.
import { create } from 'zustand'
import type { StyleListing } from '@shared/api'
import { setUserStyles, type StyleManifest } from '@shared/styles/manifest'
import { restyleOpenDocs } from '../store/documents'
import { notify } from '../store/notices'
import { forgetPrintCss } from '../store/proof'

export const useStyles = create<{ listing: StyleListing | null; error: string | null }>(() => ({ listing: null, error: null }))

async function screenCss(id: string): Promise<string> {
  try {
    const r = await fetch(`press-res://styles/${id}/screen.css`)
    return r.ok ? await r.text() : ''
  } catch {
    return ''
  }
}

/** Each user style's screen.css as a <style data-user-style="<id>">, in place of the ones put there before. */
async function applyScreenCss(ids: string[]): Promise<void> {
  const texts = await Promise.all(ids.map(screenCss))
  document.querySelectorAll('style[data-user-style]').forEach((s) => s.remove())
  ids.forEach((id, k) => {
    if (!texts[k]) return
    const el = document.createElement('style')
    el.dataset.userStyle = id
    el.textContent = texts[k]
    document.head.appendChild(el)
  })
}

/** Asks main to read the user's styles folder again and uses what it lists. Never throws. */
export async function refreshStyles(): Promise<void> {
  try {
    const listing = await window.press.styles.list()
    setUserStyles(listing.user.map((e) => e.style))
    forgetPrintCss()
    await applyScreenCss(listing.user.map((e) => e.style.id))
    useStyles.setState({ listing, error: null })
    restyleOpenDocs()
  } catch (e) {
    useStyles.setState({ error: e instanceof Error ? e.message : String(e) })
  }
}

/** Duplicate: a copy of `style` in the user's styles folder, which the list then shows. */
export async function duplicateStyle(style: StyleManifest): Promise<void> {
  try {
    const copy = await window.press.styles.duplicate(style.id)
    await refreshStyles()
    notify('ok', `${copy.name} is a copy of ${style.name}, under Yours. Change its files in your styles folder, and give a document its look with Use for this document.`)
  } catch (e) {
    notify('error', `Couldn't duplicate ${style.name}: ${e instanceof Error ? e.message : String(e)}`)
  }
}
