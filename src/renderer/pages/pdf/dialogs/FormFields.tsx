// Form field Properties (name, tooltip, required, read-only, lines, length, font size, choices) and Tab order (how
// Tab moves between a page's fields). Both change the file through src/shared/pdf/forms.ts, as one undo step each.
import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { readFieldProps, readTabOrder, setFieldProps, setTabOrder, type FieldProps, type PageTabs } from '@shared/pdf/forms'
import { Modal } from '../../../ui/dialogs'
import { Toggle } from '../../../ui/Toggle'
import { transform, type PdfDoc } from '../../../store/pdfs'
import { closeDialog } from './dialogStore'
import { reportError, Row } from './common'

const SIZES = [0, 8, 9, 10, 11, 12, 14, 16, 18, 24]

export function FieldPropsDialog({ d, name }: { d: PdfDoc; name: string }): JSX.Element {
  const [p, setP] = useState<FieldProps | null>(null)
  const [choices, setChoices] = useState('')
  const [maxLen, setMaxLen] = useState('')
  useEffect(() => {
    let live = true
    readFieldProps(d.bytes, name)
      .then((r) => {
        if (!live) return
        setP(r)
        setChoices((r.options ?? []).join('\n'))
        setMaxLen(r.maxLength ? String(r.maxLength) : '')
      })
      .catch((e: unknown) => {
        reportError('Reading the field', e)
        closeDialog()
      })
    return () => {
      live = false
    }
    // Read once: a save closes the dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const isText = p?.type === 'text'
  const isList = p?.type === 'dropdown' || p?.type === 'optionlist'
  const save = async (): Promise<void> => {
    if (!p) return
    const change: Partial<FieldProps> = { name: p.name, tooltip: p.tooltip, required: p.required, readOnly: p.readOnly }
    if (isText) {
      change.multiline = p.multiline
      change.maxLength = maxLen.trim() ? Number(maxLen) : null
    }
    if (isText || isList) change.fontSize = p.fontSize
    if (isList) change.options = choices.split(/\r?\n/)
    const ok = await transform(d.id, 'Changing the field', (b) => setFieldProps(b, name, change), { cancellable: false })
    if (ok) closeDialog()
  }
  const locked = !!d.locked
  const size = p?.fontSize ?? null

  return (
    <Modal
      title={`Field properties: ${name}`}
      onClose={closeDialog}
      actions={
        <>
          <button type="button" className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-dialog-ok disabled={!p || locked} onClick={() => void save()}>
            Save
          </button>
        </>
      }
    >
      {!p ? (
        <p className="hint">Reading the field...</p>
      ) : (
        <div className="dlg-grid" data-field-props={name}>
          <Row label="Name" hint={name.includes('.') ? `Inside the group "${name.slice(0, name.lastIndexOf('.'))}"; this changes the last part.` : undefined}>
            <input className="field" data-prop="name" value={p.name.slice(p.name.lastIndexOf('.') + 1)} disabled={locked} onChange={(e) => setP({ ...p, name: e.target.value })} />
          </Row>
          <Row label="Tooltip" hint="Shown when the pointer rests on the field, and read out by screen readers.">
            <input className="field" data-prop="tooltip" value={p.tooltip} disabled={locked} onChange={(e) => setP({ ...p, tooltip: e.target.value })} />
          </Row>
          <Toggle label="Required" on={p.required} disabled={locked} onChange={(on) => setP({ ...p, required: on })} />
          <Toggle label="Read-only" on={p.readOnly} disabled={locked} onChange={(on) => setP({ ...p, readOnly: on })} />
          {isText && (
            <>
              <Toggle label="Several lines" on={!!p.multiline} disabled={locked} onChange={(on) => setP({ ...p, multiline: on })} />
              <Row label="Most characters" hint="Leave empty for no limit.">
                <input className="field num" data-prop="maxLength" inputMode="numeric" value={maxLen} disabled={locked} onChange={(e) => setMaxLen(e.target.value.replace(/\D/g, ''))} />
              </Row>
            </>
          )}
          {(isText || isList) && (
            <Row label="Font size">
              <select className="field" data-prop="fontSize" value={size === null ? '' : String(size)} disabled={locked} onChange={(e) => setP({ ...p, fontSize: e.target.value === '' ? null : Number(e.target.value) })}>
                {size === null && <option value="">As the file has it</option>}
                {size !== null && !SIZES.includes(size) && <option value={String(size)}>{size} pt</option>}
                {SIZES.map((s) => (
                  <option key={s} value={String(s)}>
                    {s === 0 ? 'Fit the text to the box' : `${s} pt`}
                  </option>
                ))}
              </select>
            </Row>
          )}
          {isList && (
            <Row label="Choices" hint="One per line.">
              <textarea className="field" data-prop="options" rows={5} value={choices} disabled={locked} onChange={(e) => setChoices(e.target.value)} />
            </Row>
          )}
        </div>
      )}
    </Modal>
  )
}

const ORDER_LABEL: Record<string, string> = { row: 'By rows (left to right, then down)', column: 'By columns (down, then left to right)', listed: 'As listed below', structure: "By the document's structure" }

export function TabOrderDialog({ d }: { d: PdfDoc }): JSX.Element {
  const [pages, setPages] = useState<PageTabs[] | null>(null)
  useEffect(() => {
    let live = true
    readTabOrder(d.bytes)
      .then((l) => live && setPages(l))
      .catch((e: unknown) => {
        if (live) setPages([])
        reportError('Reading the tab order', e)
      })
    return () => {
      live = false
    }
  }, [d.bytes])

  const apply = (page: number, set: Parameters<typeof setTabOrder>[2]): void => void transform(d.id, 'Changing the tab order', (b) => setTabOrder(b, page, set), { cancellable: false })
  const move = (t: PageTabs, i: number, by: number): void => {
    const list = [...t.fields]
    const [f] = list.splice(i, 1)
    list.splice(i + by, 0, f)
    apply(t.page, { fields: list })
  }
  const locked = !!d.locked

  return (
    <Modal
      title="Tab order"
      wide
      onClose={closeDialog}
      actions={
        <button type="button" className="btn primary" data-dialog-ok onClick={closeDialog}>
          Close
        </button>
      }
    >
      <p className="hint">The order Tab moves between the fields of a page, in LeafWorks and other PDF readers.</p>
      {pages?.length === 0 && <p className="hint">This file has no form fields.</p>}
      <div className="tab-pages" data-tab-order>
        {pages?.map((t) => (
          <section key={t.page} data-tab-page={t.page}>
            <Row label={`Page ${t.page}`}>
              <select
                className="field"
                data-tab-select
                value={t.order}
                disabled={locked}
                onChange={(e) => {
                  const v = e.target.value
                  if (v === 'row' || v === 'column') apply(t.page, { order: v })
                  else if (v === 'listed') apply(t.page, { fields: t.fields })
                }}
              >
                {(['row', 'column', 'listed'] as const).map((o) => (
                  <option key={o} value={o}>
                    {ORDER_LABEL[o]}
                  </option>
                ))}
                {t.order === 'structure' && <option value="structure">{ORDER_LABEL.structure}</option>}
              </select>
            </Row>
            <ol className="tab-list">
              {t.fields.map((f, i) => (
                <li key={f} data-tab-field={f}>
                  <span>{f}</span>
                  <button type="button" className="iconbtn" aria-label={`Move ${f} up`} title="Earlier" disabled={locked || i === 0} data-tab-up onClick={() => move(t, i, -1)}>
                    <ArrowUp />
                  </button>
                  <button type="button" className="iconbtn" aria-label={`Move ${f} down`} title="Later" disabled={locked || i === t.fields.length - 1} data-tab-down onClick={() => move(t, i, 1)}>
                    <ArrowDown />
                  </button>
                </li>
              ))}
            </ol>
          </section>
        ))}
      </div>
    </Modal>
  )
}
