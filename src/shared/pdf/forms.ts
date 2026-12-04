// Form fields: list them, fill them, and flatten them into the page.

import {
  PDFButton,
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFArray,
  PDFDict,
  PDFField,
  PDFForm,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFString,
  PDFOptionList,
  PDFRadioGroup,
  PDFRef,
  PDFSignature,
  PDFTextField,
  rgb
} from 'pdf-lib'
import type { PDFFont } from 'pdf-lib'
import { PdfError } from './errors'
import { canDraw, drawingFont, useInForm } from './fontEmbed'
import type { FontUse } from './fonts'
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

const AUTO_SIZE = /(^|\s)0(\.0+)?\s+Tf/

/** The fields whose /DA fits the text to the box (size 0), by name. */
const autoSized = (form: PDFForm): Set<string> =>
  new Set(form.getFields().filter((f) => AUTO_SIZE.test(f.acroField.getDefaultAppearance() ?? '')).map((f) => f.getName()))

/** Puts size 0 back into the /DA of fields that had it (pdf-lib writes the size it worked out when it draws). */
function restoreAutoSize(form: PDFForm, auto: Set<string>): void {
  for (const f of form.getFields()) {
    const da = f.acroField.getDefaultAppearance()
    if (auto.has(f.getName()) && da) f.acroField.setDefaultAppearance(da.replace(/(\d+(?:\.\d+)?)(\s+Tf)/, '0$2'))
  }
}

/**
 * Saves after a change to fields. pdf-lib writes the font size it worked out into a field's /DA when it draws the
 * field, so one set to fit its text to the box (size 0) would get a fixed size on every save. The fields that had
 * size 0 get it back, without being drawn again. `auto` is the list taken before anything was drawn.
 */
async function saveForm(doc: PDFDocument, auto = autoSized(doc.getForm())): Promise<Uint8Array> {
  const out = await doc.save()
  if (!auto.size) return out
  const again = await loadPdf(out)
  restoreAutoSize(again.getForm(), auto)
  return again.save({ updateFieldAppearances: false })
}

/** pdf-lib's wording for a character its form font can't draw, turned into advice. */
function drawError(e: unknown): PdfError {
  if (e instanceof PdfError) return e
  const text = e instanceof Error ? e.message : String(e)
  if (/cannot encode|WinAnsi/i.test(text)) {
    return new PdfError('field', "A value has characters the form font can't show; use plain letters and digits.")
  }
  return new PdfError('broken', "LeafWorks couldn't draw the form fields; the form may be damaged, so try another copy.")
}

/** Hebrew, Arabic, Syriac, Thaana, N'Ko and their presentation forms: written right to left and (most) joined. */
const RIGHT_TO_LEFT = /[\u{0590}-\u{08FF}\u{FB1D}-\u{FDFF}\u{FE70}-\u{FEFE}\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u

/** The text the fields about to be drawn will show: new or changed values, and fields that have no look yet. */
function textsToDraw(form: PDFForm): string {
  const parts: string[] = []
  for (const field of form.getFields()) {
    let needs = false
    try {
      needs = field.needsAppearancesUpdate()
    } catch {
      needs = false
    }
    if (!needs) continue
    if (field instanceof PDFTextField) parts.push(field.getText() ?? '')
    else if (field instanceof PDFDropdown) parts.push(...field.getSelected())
    else if (field instanceof PDFOptionList) parts.push(...field.getOptions())
  }
  return parts.join('\n')
}

/**
 * The font to draw the fields with. The form's own standard font (Helvetica) when it has every character, as
 * before; otherwise one the font layer embeds: for editing when the fields stay fillable, for output when they are
 * flattened. A character no font on this PC has is refused by name, and so is right-to-left text, which the field
 * drawing can't yet put in order.
 */
async function fieldFont(doc: PDFDocument, form: PDFForm, use: FontUse): Promise<PDFFont | undefined> {
  const texts = textsToDraw(form)
  if (canDraw(form.getDefaultFont(), texts)) return undefined
  if (RIGHT_TO_LEFT.test(texts)) throw new PdfError('field', "Right-to-left text can't go into a form field yet.")
  return drawingFont(doc, texts, { use })
}

/** Draws every field that needs it with `font` (or the form's own font) and lists that font in the form's resources. */
function drawFields(doc: PDFDocument, form: PDFForm, font: PDFFont | undefined, listInForm: boolean): void {
  form.updateFieldAppearances(font)
  if (font && listInForm) useInForm(doc, font)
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
  const auto = autoSized(form)
  for (const [name, value] of Object.entries(values)) {
    const hit = byName.get(name)!
    setValue(hit.field, hit.type, value)
  }
  // The standard form font has only WinAnsi's characters (pdf-lib would draw "?" for any other without a word), so
  // other text gets an embedded font that has them.
  const font = await fieldFont(doc, form, opts.flatten ? 'output' : 'edit')
  try {
    drawFields(doc, form, font, !opts.flatten)
    if (opts.flatten) {
      giveEmptyLook(doc, form)
      form.flatten()
      return await doc.save({ updateFieldAppearances: false })
    }
    restoreAutoSize(form, auto)
    return await doc.save({ updateFieldAppearances: false })
  } catch (e) {
    throw drawError(e)
  }
}

/** Finds `/NeedAppearances true` in the bytes without parsing them: a reader is asked to draw some field itself. */
function asksForAppearances(b: Uint8Array): boolean {
  const word = [...'NeedAppearances'].map((c) => c.charCodeAt(0))
  for (let i = b.indexOf(word[0]); i >= 0; i = b.indexOf(word[0], i + 1)) {
    if (!word.every((c, k) => b[i + k] === c)) continue
    let j = i + word.length
    while (b[j] === 0x20 || b[j] === 0x0a || b[j] === 0x0d || b[j] === 0x09) j++
    if (b[j] === 0x74 && b[j + 1] === 0x72 && b[j + 2] === 0x75 && b[j + 3] === 0x65) return true
  }
  return false
}

/**
 * Gives a look to form values the PDF viewer saved without one. pdf.js saves a value typed on the page without an
 * appearance when the field's font can't show it, and sets NeedAppearances; a later pdf-lib pass (flattening,
 * filling) would draw it with Helvetica as "?". Here each such field is drawn with a font that has its characters,
 * as an incremental update after the viewer's own (a signature stays valid). Bytes that don't ask for appearances
 * come back as they are, unread; so do bytes this can't fix (the reader still draws them).
 */
export async function refreshAppearances(bytes: Uint8Array): Promise<Uint8Array> {
  if (!asksForAppearances(bytes)) return bytes
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false, forIncrementalUpdate: true })
    const form = doc.getForm()
    const needed = form.getFields().some((f) => {
      try {
        return f.needsAppearancesUpdate()
      } catch {
        return false
      }
    })
    if (!needed) return bytes
    const auto = autoSized(form)
    const font = (await fieldFont(doc, form, 'edit')) ?? form.getDefaultFont()
    form.updateFieldAppearances(font)
    useInForm(doc, font)
    restoreAutoSize(form, auto)
    return await doc.commit()
  } catch {
    return bytes
  }
}

/** Draws every field into its page and removes the form, keeping the values as they are. */
export async function flattenForm(bytes: Uint8Array): Promise<Uint8Array> {
  return fillForm(bytes, {}, { flatten: true })
}

/** A field to add: its kind, a name no other field has, where it goes (page from 1, a box in PDF points) and its choices. */
export interface NewField {
  kind: 'text' | 'checkbox' | 'dropdown'
  name: string
  page: number
  rect: { x: number; y: number; w: number; h: number }
  /** A list's choices. */
  options?: string[]
  /** A text box that takes several lines. */
  multiline?: boolean
}

/** A name for the next field of a kind ("Text 1", "Check box 2"), not used yet in the PDF. */
export function freeFieldName(fields: { name: string }[], kind: NewField['kind']): string {
  const base = kind === 'text' ? 'Text' : kind === 'checkbox' ? 'Check box' : 'List'
  const taken = new Set(fields.map((f) => f.name))
  let n = 1
  while (taken.has(`${base} ${n}`)) n++
  return `${base} ${n}`
}

/**
 * Adds a form field to a page (Acrobat's Prepare form): a text box, a check box or a list, with a thin grey border
 * and a white background so it shows on the page. Nothing is written when the name is taken or the page isn't there.
 */
export async function addField(bytes: Uint8Array, f: NewField): Promise<Uint8Array> {
  const doc = await loadPdf(bytes)
  const form = doc.getForm()
  const name = f.name.trim()
  if (!name) throw new PdfError('field', 'A form field needs a name. Type one and try again.')
  if (/[.]/.test(name)) throw new PdfError('field', 'A field name can\'t have a dot in it (a dot puts a field inside a group). Use a space or a dash.')
  if (form.getFields().some((x) => x.getName() === name)) throw new PdfError('field', `There is already a field called "${name}". Pick another name.`)
  const pages = doc.getPages()
  if (!Number.isInteger(f.page) || f.page < 1 || f.page > pages.length) throw new PdfError('field', `Page ${f.page} isn't in this PDF; it has ${pages.length} page${pages.length === 1 ? '' : 's'}.`)
  const page = pages[f.page - 1]
  const box = { x: f.rect.x, y: f.rect.y, width: Math.max(8, f.rect.w), height: Math.max(8, f.rect.h), borderWidth: 1, borderColor: rgb(0.55, 0.58, 0.62), backgroundColor: rgb(1, 1, 1) }
  if (f.kind === 'text') {
    const t = form.createTextField(name)
    if (f.multiline) t.enableMultiline()
    t.addToPage(page, box)
    t.setFontSize(f.multiline ? 10 : 0)
  } else if (f.kind === 'checkbox') {
    form.createCheckBox(name).addToPage(page, box)
  } else {
    const options = (f.options ?? []).map((o) => o.trim()).filter(Boolean)
    if (!options.length) throw new PdfError('field', 'A list needs at least one choice. Type the choices with commas between them.')
    const d = form.createDropdown(name)
    d.addOptions([...new Set(options)])
    d.addToPage(page, box)
  }
  const auto = autoSized(form)
  try {
    drawFields(doc, form, await fieldFont(doc, form, 'edit'), true)
    return await saveForm(doc, auto)
  } catch (e) {
    throw drawError(e)
  }
}

// ---------------------------------------------------------------- properties and tab order

/** What a field's Properties dialog shows and changes (Acrobat's General and Options tabs). */
export interface FieldProps {
  name: string
  type: FieldType
  /** Shown when the pointer rests on the field (/TU). */
  tooltip: string
  required: boolean
  readOnly: boolean
  /** Text boxes: several lines, and the most characters it takes (null for no limit). */
  multiline?: boolean
  maxLength?: number | null
  /** Text boxes and lists: the font size; 0 fits the text to the box. Null when the file doesn't say. */
  fontSize?: number | null
  /** Lists: the choices. */
  options?: string[]
}

function fieldNamed(form: PDFForm, name: string): PDFField {
  const field = form.getFields().find((f) => f.getName() === name)
  if (!field) throw new PdfError('field', `There is no field called "${name}".`)
  return field
}

function propsOf(field: PDFField): FieldProps {
  const type = typeOf(field) ?? 'button'
  const tu = field.acroField.dict.lookup(PDFName.of('TU'))
  const p: FieldProps = {
    name: field.getName(),
    type,
    tooltip: tu instanceof PDFString || tu instanceof PDFHexString ? tu.decodeText() : '',
    required: field.isRequired(),
    readOnly: field.isReadOnly()
  }
  const size = /(\d+(?:\.\d+)?)\s+Tf/.exec(field.acroField.getDefaultAppearance() ?? '')
  if (field instanceof PDFTextField) {
    p.multiline = field.isMultiline()
    p.maxLength = field.getMaxLength() ?? null
    p.fontSize = size ? Number(size[1]) : null
  } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
    p.options = field.getOptions()
    p.fontSize = size ? Number(size[1]) : null
  }
  return p
}

export async function readFieldProps(bytes: Uint8Array, name: string): Promise<FieldProps> {
  return propsOf(fieldNamed((await loadPdf(bytes)).getForm(), name))
}

/**
 * Changes a field's properties. A new name replaces the last part of the name (the part after the last dot) and
 * must not be taken. Lists keep their chosen value when it is still a choice.
 */
export async function setFieldProps(bytes: Uint8Array, name: string, change: Partial<Omit<FieldProps, 'type'>>): Promise<Uint8Array> {
  const doc = await loadPdf(bytes)
  const form = doc.getForm()
  const field = fieldNamed(form, name)
  const dict = field.acroField.dict
  if (change.name !== undefined && change.name.trim() !== field.getName()) {
    const part = change.name.trim()
    if (!part) throw new PdfError('field', 'A form field needs a name. Type one and try again.')
    if (part.includes('.')) throw new PdfError('field', "A field name can't have a dot in it (a dot puts a field inside a group). Use a space or a dash.")
    const prefix = name.includes('.') ? name.slice(0, name.lastIndexOf('.') + 1) : ''
    if (form.getFields().some((f) => f !== field && f.getName() === prefix + part)) throw new PdfError('field', `There is already a field called "${prefix + part}". Pick another name.`)
    field.acroField.setPartialName(part)
  }
  if (change.tooltip !== undefined) {
    // On the field for Acrobat, and on its widgets too: pdf.js reads it only from the widget.
    for (const d of new Set([dict, ...field.acroField.getWidgets().map((w) => w.dict)])) {
      if (change.tooltip.trim()) d.set(PDFName.of('TU'), PDFHexString.fromText(change.tooltip.trim()))
      else d.delete(PDFName.of('TU'))
    }
  }
  if (change.required !== undefined) (change.required ? field.enableRequired() : field.disableRequired())
  if (change.readOnly !== undefined) (change.readOnly ? field.enableReadOnly() : field.disableReadOnly())
  if (field instanceof PDFTextField) {
    if (change.multiline !== undefined) (change.multiline ? field.enableMultiline() : field.disableMultiline())
    if (change.maxLength !== undefined) {
      const max = change.maxLength
      if (max === null || max === 0) field.removeMaxLength()
      else {
        if (!Number.isInteger(max) || max < 0) throw new PdfError('field', 'The most characters must be a whole number.')
        if ((field.getText() ?? '').length > max) throw new PdfError('field', `"${field.getName()}" already holds more than ${max} characters; shorten it first.`)
        field.setMaxLength(max)
      }
    }
  }
  if ((field instanceof PDFTextField || field instanceof PDFDropdown || field instanceof PDFOptionList) && change.fontSize !== undefined && change.fontSize !== null) {
    if (!(change.fontSize >= 0 && change.fontSize <= 72)) throw new PdfError('field', 'The font size must be from 0 (fit to the box) to 72.')
    field.setFontSize(change.fontSize)
  }
  if ((field instanceof PDFDropdown || field instanceof PDFOptionList) && change.options !== undefined) {
    const options = [...new Set(change.options.map((o) => o.trim()).filter(Boolean))]
    if (!options.length) throw new PdfError('field', 'A list needs at least one choice.')
    const chosen = field.getSelected().filter((c) => options.includes(c))
    field.setOptions(options)
    if (chosen.length) field.select(field instanceof PDFDropdown ? chosen[0] : chosen)
    else field.clear()
  }
  const auto = autoSized(form)
  try {
    drawFields(doc, form, await fieldFont(doc, form, 'edit'), true)
    return await saveForm(doc, auto)
  } catch (e) {
    throw drawError(e)
  }
}

/** How Tab moves between the fields of a page: by rows, by columns, by the document structure, or as listed. */
export type TabOrder = 'row' | 'column' | 'structure' | 'listed'

export interface PageTabs {
  /** From 1. */
  page: number
  order: TabOrder
  /** The page's fields in the order Tab visits them when the order is `listed` (the page's annotation order). */
  fields: string[]
}

const TABS: Record<string, TabOrder> = { R: 'row', C: 'column', S: 'structure' }

/** Each page's widgets with the field they belong to, in the page's annotation order. */
function widgetsByPage(doc: PDFDocument): { slots: number[]; refs: PDFRef[]; names: string[]; boxes: { x: number; top: number }[] }[] {
  const owner = new Map<PDFRef, string>()
  for (const field of doc.getForm().getFields()) {
    for (const w of field.acroField.getWidgets()) {
      const ref = doc.context.getObjectRef(w.dict)
      if (ref) owner.set(ref, field.getName())
    }
  }
  return doc.getPages().map((p) => {
    const annots = p.node.Annots()
    const out = { slots: [] as number[], refs: [] as PDFRef[], names: [] as string[], boxes: [] as { x: number; top: number }[] }
    for (let i = 0; annots && i < annots.size(); i++) {
      const ref = annots.get(i)
      const name = ref instanceof PDFRef ? owner.get(ref) : undefined
      if (!(ref instanceof PDFRef) || name === undefined) continue
      const r = annots.lookupMaybe(i, PDFDict)?.lookupMaybe(PDFName.of('Rect'), PDFArray)
      const n = r ? r.asArray().map((x) => (x instanceof PDFNumber ? x.asNumber() : 0)) : [0, 0, 0, 0]
      out.slots.push(i)
      out.refs.push(ref)
      out.names.push(name)
      out.boxes.push({ x: Math.min(n[0], n[2]), top: Math.max(n[1], n[3]) })
    }
    return out
  })
}

export async function readTabOrder(bytes: Uint8Array): Promise<PageTabs[]> {
  const doc = await loadPdf(bytes)
  const pages = doc.getPages()
  return widgetsByPage(doc).flatMap((w, i) => {
    if (!w.refs.length) return []
    const tabs = pages[i].node.lookup(PDFName.of('Tabs'))
    return [{ page: i + 1, order: (tabs instanceof PDFName ? TABS[tabs.decodeText()] : undefined) ?? 'listed', fields: [...new Set(w.names)] }]
  })
}

/** Groups along one axis with a little give (fields a few points out of line are one row), then sorts within. */
function lineUp(idx: number[], key: (i: number) => number, within: (i: number) => number, down: boolean): number[] {
  const sorted = [...idx].sort((a, b) => (down ? key(b) - key(a) : key(a) - key(b)))
  const lines: number[][] = []
  for (const i of sorted) {
    const line = lines[lines.length - 1]
    if (line && Math.abs(key(line[0]) - key(i)) <= 6) line.push(i)
    else lines.push([i])
  }
  return lines.flatMap((l) => l.sort((a, b) => within(a) - within(b)))
}

/**
 * Sets how Tab moves between a page's fields: by rows or by columns (the page's widgets are also put in that order,
 * for readers that only follow the list), or in the order of `fields` given by name.
 */
export async function setTabOrder(bytes: Uint8Array, page: number, set: { order: 'row' | 'column' } | { fields: string[] }): Promise<Uint8Array> {
  const doc = await loadPdf(bytes)
  const pages = doc.getPages()
  const p = pages[page - 1]
  if (!p) throw new PdfError('field', `Page ${page} isn't in this PDF; it has ${pages.length} page${pages.length === 1 ? '' : 's'}.`)
  const w = widgetsByPage(doc)[page - 1]
  if (!w.refs.length) throw new PdfError('field', `Page ${page} has no form fields.`)
  const idx = w.refs.map((_, i) => i)
  let order: number[]
  if ('order' in set) {
    order = set.order === 'row' ? lineUp(idx, (i) => w.boxes[i].top, (i) => w.boxes[i].x, true) : lineUp(idx, (i) => w.boxes[i].x, (i) => -w.boxes[i].top, false)
    p.node.set(PDFName.of('Tabs'), PDFName.of(set.order === 'row' ? 'R' : 'C'))
  } else {
    const rank = (i: number): number => {
      const r = set.fields.indexOf(w.names[i])
      return r < 0 ? set.fields.length : r
    }
    order = [...idx].sort((a, b) => rank(a) - rank(b) || a - b)
    p.node.delete(PDFName.of('Tabs'))
  }
  const annots = p.node.Annots()!
  order.forEach((from, k) => annots.set(w.slots[k], w.refs[from]))
  return doc.save()
}
