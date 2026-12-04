// Links: the Link tool's question (where the box just drawn goes) and the Edit links list, where each link in the
// file can be shown, sent somewhere else or removed. Every change is a byte change (src/shared/pdf/links.ts), so it
// goes through `transform` and is one undo step.
import { useEffect, useState } from 'react'
import { editLinks, listLinks, parseTarget, targetLabel, type LinkEdit, type LinkInfo, type LinkTarget } from '@shared/pdf/links'
import type { Rect } from '@shared/pdf/types'
import { Modal, promptText } from '../../../ui/dialogs'
import { notify } from '../../../store/notices'
import { pdfDoc, transform, type PdfDoc } from '../../../store/pdfs'
import { setUi } from '../../../store/pdfUi'
import { useBridge } from '../viewerBridge'
import { closeDialog } from './dialogStore'

/** Asks where a link goes. Null when cancelled; asks again after something it can't read. */
async function askTarget(title: string, pages: number, current = ''): Promise<LinkTarget | null> {
  let value = current
  for (;;) {
    const typed = await promptText(title, `A web address (https://...), a mail address, or a page number from 1 to ${pages}.`, value, { confirmLabel: 'OK' })
    if (typed === null) return null
    const t = parseTarget(typed, pages)
    if (t) return t
    notify('warn', `"${typed.trim()}" isn't a web address, a mail address or a page of this file.`)
    value = typed
  }
}

function apply(docId: string, label: string, edits: LinkEdit[]): Promise<boolean> {
  return transform(docId, label, (b) => editLinks(b, edits), { cancellable: false })
}

/** The Link tool: after a box is drawn on a page, asks where it goes and adds the link. */
export async function addLinkAt(docId: string, page: number, rect: Rect): Promise<void> {
  const d = pdfDoc(docId)
  if (!d) return
  const target = await askTarget('Add a link', d.pages)
  if (target && (await apply(docId, 'Adding a link', [{ op: 'add', page, rect, target }]))) notify('ok', `Link added on page ${page}: ${targetLabel(target)}.`)
}

export function LinksDialog({ d }: { d: PdfDoc }): JSX.Element {
  const bridge = useBridge((s) => s.current)
  const [links, setLinks] = useState<LinkInfo[] | null>(null)
  useEffect(() => {
    let live = true
    listLinks(d.bytes)
      .then((l) => live && setLinks(l))
      .catch(() => live && setLinks([]))
    return () => {
      live = false
    }
  }, [d.bytes])

  const show = (page: number): void => {
    if (bridge && bridge.id === d.id) bridge.viewer.currentPageNumber = page
  }
  const change = async (l: LinkInfo): Promise<void> => {
    const t = await askTarget('Change the link', d.pages, l.target.kind === 'other' ? '' : targetLabel(l.target).replace(/^Page /, ''))
    if (t) await apply(d.id, 'Changing a link', [{ op: 'set', page: l.page, index: l.index, target: t }])
  }
  const remove = (l: LinkInfo): void => void apply(d.id, 'Removing a link', [{ op: 'remove', page: l.page, index: l.index }])
  const addNew = (): void => {
    closeDialog()
    setUi({ tool: 'link' })
    notify('info', 'Drag a box over the page where the link goes.')
  }
  const locked = !!d.locked

  return (
    <Modal
      title="Links"
      wide
      onClose={closeDialog}
      actions={
        <>
          <button type="button" className="btn" disabled={locked} data-link-add onClick={addNew}>
            Add a link
          </button>
          <button type="button" className="btn primary" data-dialog-ok onClick={closeDialog}>
            Close
          </button>
        </>
      }
    >
      {!links && <p className="hint">Reading the links...</p>}
      {links && links.length === 0 && <p className="hint">This file has no links.</p>}
      {links && links.length > 0 && (
        <ul className="mark-list link-list" data-links>
          {links.map((l) => (
            <li key={`${l.page}-${l.index}`} data-link={`${l.page}-${l.index}`}>
              <button type="button" className="go" title="Show the page" onClick={() => show(l.page)}>
                <span className="num">p. {l.page}</span>
                <span data-link-target>{targetLabel(l.target)}</span>
              </button>
              <button type="button" className="btn sm" disabled={locked} data-link-change onClick={() => void change(l)}>
                Change
              </button>
              <button type="button" className="btn sm" disabled={locked} data-link-remove onClick={() => remove(l)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}
