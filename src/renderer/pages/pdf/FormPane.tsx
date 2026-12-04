// The Forms tab: every field of the PDF with its value. Values are written into the file. A PDF without fields can
// still be filled in by placing text, a check mark, a cross mark or the date on the page.
import { useEffect, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { fillForm, listFields, type FormFieldInfo } from '@shared/pdf/forms'
import { transform, patchPdf, type PdfDoc } from '../../store/pdfs'
import { setUi, usePdfUi, type FieldKind, type FillKind } from '../../store/pdfUi'
import { Chip } from '../../ui/Chip'
import { Toggle } from '../../ui/Toggle'
import { openDialog } from './dialogs/dialogStore'

const KIND: Record<string, string> = { text: 'Text', checkbox: 'Check box', radio: 'Choice', dropdown: 'List', optionlist: 'List', button: 'Button', signature: 'Signature' }

function Field({ f, d }: { f: FormFieldInfo; d: PdfDoc }): JSX.Element {
  const locked = !!d.locked || f.readOnly
  const [text, setText] = useState(typeof f.value === 'string' ? f.value : '')
  useEffect(() => setText(typeof f.value === 'string' ? f.value : ''), [f.value])
  const commit = (v: string | boolean | string[] | null): void => void transform(d.id, 'Fill in the form', (b) => fillForm(b, { [f.name]: v }), { cancellable: false })
  let control: JSX.Element
  if (f.type === 'text') {
    control = (
      <input
        className="field"
        value={text}
        disabled={locked}
        aria-label={f.name}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text !== (f.value ?? '') && commit(text)}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
    )
  } else if (f.type === 'checkbox') {
    control = <input type="checkbox" checked={f.value === true} disabled={locked} aria-label={f.name} onChange={(e) => commit(e.target.checked)} />
  } else if (f.type === 'radio' || f.type === 'dropdown') {
    control = (
      <select className="field" value={typeof f.value === 'string' ? f.value : ''} disabled={locked} aria-label={f.name} onChange={(e) => commit(e.target.value)}>
        <option value="">(none)</option>
        {(f.options ?? []).map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    )
  } else if (f.type === 'optionlist') {
    control = (
      <select className="field" multiple value={Array.isArray(f.value) ? f.value : []} disabled={locked} aria-label={f.name} onChange={(e) => commit([...e.target.selectedOptions].map((o) => o.value))}>
        {(f.options ?? []).map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    )
  } else {
    control = <span className="hint">{f.type === 'signature' ? 'Place a signature picture with the Signature tool.' : 'A button; it does nothing here.'}</span>
  }
  return (
    <li data-form-field={f.name}>
      <span className="fname" title={f.name}>
        {f.name}
        {f.required && <abbr title="Required"> *</abbr>}
      </span>
      <span className="cap">{KIND[f.type] ?? f.type}</span>
      <button type="button" className="iconbtn fprops" aria-label={`Properties of ${f.name}`} title={d.locked ?? 'Properties'} disabled={!!d.locked} data-field-props-open onClick={() => openDialog({ kind: 'field', docId: d.id, name: f.name })}>
        <SlidersHorizontal />
      </button>
      {control}
    </li>
  )
}

export function FormPane({ d }: { d: PdfDoc }): JSX.Element {
  const [fields, setFields] = useState<FormFieldInfo[] | null>(null)
  const fill = usePdfUi((s) => s.fill)
  const tool = usePdfUi((s) => s.tool)
  useEffect(() => {
    let live = true
    if (d.locked) {
      setFields([])
      return
    }
    void listFields(d.bytes)
      .then((l) => live && setFields(l))
      .catch(() => live && setFields([]))
    return () => {
      live = false
    }
  }, [d.bytes, d.locked])

  const fieldKind = usePdfUi((s) => s.fieldKind)
  const fieldKinds: [FieldKind, string][] = [
    ['text', 'Text box'],
    ['checkbox', 'Check box'],
    ['dropdown', 'List']
  ]
  const place = (k: FillKind): void => setUi({ fill: k, tool: 'fill' })
  const kinds: [FillKind, string][] = [
    ['text', 'Text'],
    ['check', 'Check mark'],
    ['cross', 'Cross mark'],
    ['date', 'Date']
  ]
  return (
    <div className="tools-tab" data-forms-tab>
      {fields === null ? null : fields.length === 0 ? (
        <p className="hint">This PDF has no form fields. You can still fill it in: pick what to place, then click the page. It is drawn into the page when you save.</p>
      ) : (
        <>
          <p className="hint">Change a value here or on the page. Tab and Shift+Tab move between fields on the page.</p>
          <ul className="form-fields" data-form-list>
            {fields.map((f) => (
              <Field key={f.name} f={f} d={d} />
            ))}
          </ul>
          <button type="button" className="btn sm" disabled={!!d.locked} data-tab-order-open onClick={() => openDialog({ kind: 'taborder', docId: d.id })}>
            Tab order
          </button>
          <Toggle label="Flatten the form on save" on={d.flatten} disabled={!!d.locked} onChange={(on) => patchPdf(d.id, { flatten: on })} />
          <p className="hint">Flattening draws the values into the page and removes the fields in the saved file, so they can't be edited.</p>
        </>
      )}
      <div className="band-title">Add a field</div>
      <div className="chips">
        {fieldKinds.map(([k, label]) => (
          <Chip key={k} lit={tool === 'field' && fieldKind === k} disabled={!!d.locked} data-add-field={k} onClick={() => setUi({ fieldKind: k, tool: 'field' })} title={d.locked ?? 'Pick, then click the page where its top left corner goes'}>
            {label}
          </Chip>
        ))}
      </div>
      <p className="hint">A real form field that any PDF reader can fill in. Pick one, then click the page where it goes.</p>
      <div className="band-title">Place on the page</div>
      <div className="chips">
        {kinds.map(([k, label]) => (
          <Chip key={k} lit={tool === 'fill' && fill === k} disabled={!!d.locked} data-fill={k} onClick={() => place(k)} title={d.locked ?? ''}>
            {label}
          </Chip>
        ))}
      </div>
      {d.formEdits && <p className="hint">Values typed on the page are saved with the file even though this list doesn't show them yet.</p>}
    </div>
  )
}
