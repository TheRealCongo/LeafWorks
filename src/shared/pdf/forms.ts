// Form fields: list them, fill them, and flatten them into the page.

import {
  PDFButton,
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFField,
  PDFForm,
  PDFOptionList,
  PDFRadioGroup,
  PDFRef,
  PDFSignature,
  PDFTextField
} from 'pdf-lib'
import { PdfError } from './errors'
import { loadPdf } from './load'

export type FieldType = 'text' | 'checkbox' | 'radio' | 'dropdown' | 'optionlist' | 'button' | 'signature'

/**
 * text: the text; checkbox: checked or not; radio and dropdown: the chosen option (null for none); optionlist: the
 * chosen options.
 */
export type FieldValue = string | boolean | string[] | null

export interface FormFieldInfo {
  /** The full name, with dots for fields inside groups ("Address.Street"). */
  name: string
  type: FieldType
  value: FieldValue
  /** The choices of a radio group, dropdown or option list. */
  options?: string[]
  readOnly: boolean
  required: boolean
}

/** What fillForm takes for each field. A checkbox takes true/false (or "yes"/"no"); a list takes one option or several. */
export type FillValue = string | number | boolean | string[] | null

export interface FillOptions {
  /** Draw the fields into the page and remove them, so the values can't be edited. */
  flatten?: boolean
}

function typeOf(field: PDFField): FieldType | null {
  if (field instanceof PDFTextField) return 'text'
  if (field instanceof PDFCheckBox) return 'checkbox'
  if (field instanceof PDFRadioGroup) return 'radio'
  if (field instanceof PDFDropdown) return 'dropdown'
  if (field instanceof PDFOptionList) return 'optionlist'
  if (field instanceof PDFButton) return 'button'
  if (field instanceof PDFSignature) return 'signature'
  return null
}

function describe(field: PDFField, type: FieldType): FormFieldInfo {
  const info: FormFieldInfo = {
    name: field.getName(),
    type,
    value: null,
    readOnly: field.isReadOnly(),
    required: field.isRequired()
  }
  if (field instanceof PDFTextField) {
    try {
      info.value = field.getText() ?? ''
    } catch {
      info.value = ''
    }
  } else if (field instanceof PDFCheckBox) {
    info.value = field.isChecked()
  } else if (field instanceof PDFRadioGroup) {
    info.value = field.getSelected() ?? null
    info.options = field.getOptions()
  } else if (field instanceof PDFDropdown) {
    info.value = field.getSelected()[0] ?? null
    info.options = field.getOptions()
  } else if (field instanceof PDFOptionList) {
    info.value = field.getSelected()
    info.options = field.getOptions()
  }
  return info
}

/** The fields of an open document (fields of a kind pdf-lib doesn't know are left out). */
export function fieldsOf(doc: PDFDocument): FormFieldInfo[] {
  const out: FormFieldInfo[] = []
  for (const field of doc.getForm().getFields()) {
    const type = typeOf(field)
    if (type) out.push(describe(field, type))
  }
  return out
}

/** Every form field in the PDF, in the order the file lists them. A PDF with no form gives an empty list. */
export async function listFields(bytes: Uint8Array): Promise<FormFieldInfo[]> {
  return fieldsOf(await loadPdf(bytes))
}

const YES = new Set(['true', 'yes', 'y', 'on', '1', 'checked', 'x'])
const NO = new Set(['false', 'no', 'n', 'off', '0', 'unchecked', ''])

function toBoolean(name: string, value: FillValue): boolean {
  if (typeof value === 'boolean') return value
  if (value === null) return false
  const s = String(value).trim().toLowerCase()
  if (YES.has(s)) return true
  if (NO.has(s)) return false
  throw new PdfError('field', `Field "${name}" is a checkbox; give it true or false.`)
}

function pick(name: string, option: string, options: string[]): string {
  if (options.includes(option)) return option
  const list = options.length ? options.join(', ') : 'none'
  throw new PdfError('field', `"${option}" isn't an option for field "${name}"; choose one of: ${list}.`)
}

function plainValue(name: string, value: FillValue): string {
  if (Array.isArray(value) || typeof value === 'boolean') {
    throw new PdfError('field', `Field "${name}" takes text; give it a string.`)
  }
  return value === null ? '' : String(value)
}

function setValue(field: PDFField, type: FieldType, value: FillValue): void {
  const name = field.getName()
  if (field.isReadOnly()) throw new PdfError('field', `Field "${name}" is read-only, so it can't be filled.`)
  if (type === 'button' || type === 'signature') {
    const what = type === 'button' ? 'button' : 'signature field'
    throw new PdfError('field', `Field "${name}" is a ${what}; leave it out of the values.`)
  }
  if (field instanceof PDFTextField) {
    const text = plainValue(name, value)
    const max = field.getMaxLength()
    if (max !== undefined && text.length > max) {
      throw new PdfError('field', `Field "${name}" takes at most ${max} characters; shorten the value.`)
    }
    if (text) field.setText(text)
    else field.setText(undefined)
  } else if (field instanceof PDFCheckBox) {
    if (toBoolean(name, value)) field.check()
    else field.uncheck()
  } else if (field instanceof PDFRadioGroup) {
    const option = plainValue(name, value)
    if (option) field.select(pick(name, option, field.getOptions()))
    else field.clear()
  } else if (field instanceof PDFDropdown) {
    const option = plainValue(name, value)
    if (!option) field.clear()
    else field.select(field.isEditable() ? option : pick(name, option, field.getOptions()))
  } else if (field instanceof PDFOptionList) {
    const chosen = value === null || value === '' ? [] : Array.isArray(value) ? value : [plainValue(name, value)]
    if (chosen.length > 1 && !field.isMultiselect()) {
      throw new PdfError('field', `Field "${name}" lets you choose only one option; give it one.`)
    }
    const options = field.getOptions()
    for (const c of chosen) pick(name, c, options)
    if (chosen.length) field.select(chosen)
    else field.clear()
  }
}

/**
 * Flattening needs every widget to have a look to draw. An unsigned signature field, or a button some program saved
 * without one, has none and would stop pdf-lib. It has nothing to show, so it gets an empty look and flattens to
 * nothing.
 */
function giveEmptyLook(doc: PDFDocument, form: PDFForm): void {
  let empty: PDFRef | null = null
  for (const field of form.getFields()) {
    for (const widget of field.acroField.getWidgets()) {
      if (widget.getAppearances()?.normal) continue
      empty ??= doc.context.register(doc.context.stream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1] }))
      widget.setNormalAppearance(empty)
    }
  }
}

/** pdf-lib's wording for a character its form font can't draw, turned into advice. */
function drawError(e: unknown): PdfError {
  const text = e instanceof Error ? e.message : String(e)
  if (/cannot encode|WinAnsi/i.test(text)) {
    return new PdfError('field', "A value has characters the form font can't show; use plain letters and digits.")
  }
  return new PdfError('broken', "LeafWorks couldn't draw the form fields; the form may be damaged, so try another copy.")
}

/**
 * Sets field values by name. A name that isn't a field is an error that lists the real names, and nothing is
 * written. With `flatten`, the filled fields are drawn into the pages and the form is removed.
 */
export async function fillForm(
  bytes: Uint8Array,
  values: Record<string, FillValue>,
  opts: FillOptions = {}
): Promise<Uint8Array> {
  const doc = await loadPdf(bytes)
  const form = doc.getForm()
  const byName = new Map<string, { field: PDFField; type: FieldType }>()
  for (const field of form.getFields()) {
    const type = typeOf(field)
    if (type) byName.set(field.getName(), { field, type })
  }
  const unknown = Object.keys(values).filter((k) => !byName.has(k))
  if (unknown.length > 0) {
    const names = [...byName.keys()]
    const shown = names.length > 60 ? `${names.slice(0, 60).join(', ')} and ${names.length - 60} more` : names.join(', ')
    const said = unknown.map((k) => `"${k}"`).join(', ')
    throw new PdfError(
      'field',
      names.length === 0
        ? `This PDF has no form fields, so ${said} can't be filled.`
        : `${unknown.length === 1 ? 'There is no field' : 'There are no fields'} named ${said}; ` +
          `the fields in this PDF are: ${shown}.`
    )
  }
  for (const [name, value] of Object.entries(values)) {
    const hit = byName.get(name)!
    setValue(hit.field, hit.type, value)
  }
  try {
    form.updateFieldAppearances()
    if (opts.flatten) {
      giveEmptyLook(doc, form)
      form.flatten()
    }
    return await doc.save({ updateFieldAppearances: false })
  } catch (e) {
    throw drawError(e)
  }
}

/** Draws every field into its page and removes the form, keeping the values as they are. */
export async function flattenForm(bytes: Uint8Array): Promise<Uint8Array> {
  return fillForm(bytes, {}, { flatten: true })
}
