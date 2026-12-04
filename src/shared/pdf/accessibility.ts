// Accessibility check (Acrobat's Accessibility Check, the parts a program can judge): is the PDF tagged, does it have
// a title shown in the title bar, a language, text rather than only pictures, bookmarks when it is long, a tab order
// that follows the structure, descriptions on form fields and alternate text on figures. Reading order and colour
// contrast need a person and are listed as such. The simple ones can be fixed here.
import { PDFArray, PDFBool, PDFDict, PDFHexString, PDFName, PDFStream, PDFString, type PDFDocument, type PDFObject } from 'pdf-lib'
import { loadPdf } from './load'
import { extractItems } from './text'

export type CheckStatus = 'passed' | 'failed' | 'manual'

export interface AccessCheck {
  id: 'tagged' | 'title' | 'language' | 'text' | 'bookmarks' | 'tabs' | 'fields' | 'figures' | 'headings' | 'order' | 'contrast'
  label: string
  status: CheckStatus
  detail: string
  /** Set when `fixAccessibility` can fix it. */
  fix?: 'title' | 'language' | 'tabs'
}

const text = (o: PDFObject | undefined): string | null => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : null)
const name = (o: PDFObject | undefined): string | null => (o instanceof PDFName ? o.decodeText() : null)

/** The structure elements, each with its standard type (through /RoleMap). */
function structElements(doc: PDFDocument): { type: string; dict: PDFDict }[] {
  const root = doc.catalog.lookupMaybe(PDFName.of('StructTreeRoot'), PDFDict)
  if (!root) return []
  const roleMap = root.lookupMaybe(PDFName.of('RoleMap'), PDFDict)
  const standard = (t: string): string => {
    let cur = t
    for (let i = 0; i < 8; i++) {
      const next = name(roleMap?.get(PDFName.of(cur)))
      if (!next || next === cur) break
      cur = next
    }
    return cur
  }
  const out: { type: string; dict: PDFDict }[] = []
  const seen = new Set<PDFDict>()
  const walk = (o: PDFObject | undefined, depth: number): void => {
    const v = o ? doc.context.lookup(o) : undefined
    if (depth > 200) return
    if (v instanceof PDFArray) return void v.asArray().forEach((k) => walk(k, depth + 1))
    if (!(v instanceof PDFDict) || seen.has(v)) return
    seen.add(v)
    const s = name(v.get(PDFName.of('S')))
    if (s) out.push({ type: standard(s), dict: v })
    walk(v.get(PDFName.of('K')), depth + 1)
  }
  walk(root.get(PDFName.of('K')), 0)
  return out
}

export async function checkAccessibility(bytes: Uint8Array): Promise<AccessCheck[]> {
  const doc = await loadPdf(bytes)
  const cat = doc.catalog
  const pages = doc.getPages()
  const out: AccessCheck[] = []

  const marked = cat.lookupMaybe(PDFName.of('MarkInfo'), PDFDict)?.get(PDFName.of('Marked'))
  const tagged = marked instanceof PDFBool && marked.asBoolean() && !!cat.get(PDFName.of('StructTreeRoot'))
  out.push({ id: 'tagged', label: 'Tagged PDF', status: tagged ? 'passed' : 'failed', detail: tagged ? 'The file has tags, so screen readers can follow its structure.' : 'The file has no tags. Screen readers have to guess its structure. Make it again from the source with tags turned on (Word: Save as PDF with "Document structure tags").' })

  const title = doc.getTitle()?.trim()
  const show = cat.lookupMaybe(PDFName.of('ViewerPreferences'), PDFDict)?.lookup(PDFName.of('DisplayDocTitle'))
  const titleOk = !!title && show instanceof PDFBool && show.asBoolean()
  out.push({ id: 'title', label: 'Title', status: titleOk ? 'passed' : 'failed', detail: titleOk ? `"${title}", shown in the title bar.` : title ? `"${title}" is set but the title bar shows the file name instead.` : 'The file has no title.', ...(titleOk ? {} : { fix: 'title' as const }) })

  const lang = text(cat.lookup(PDFName.of('Lang')))?.trim()
  out.push({ id: 'language', label: 'Language', status: lang ? 'passed' : 'failed', detail: lang ? `${lang}.` : "No language is set, so a screen reader may read it in the wrong voice.", ...(lang ? {} : { fix: 'language' as const }) })

  const withText = new Set((await extractItems(bytes).catch(() => [])).filter((i) => i.str.trim()).map((i) => i.page))
  const pictureOnly = pages.flatMap((p, i) => {
    if (withText.has(i + 1)) return []
    const xo = p.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict)
    const hasImage = !!xo && xo.keys().some((k) => {
      const x = xo.lookup(k)
      return x instanceof PDFStream && name(x.dict.get(PDFName.of('Subtype'))) === 'Image'
    })
    return hasImage ? [i + 1] : []
  })
  out.push({ id: 'text', label: 'Text, not only pictures', status: pictureOnly.length ? 'failed' : 'passed', detail: pictureOnly.length ? `Page${pictureOnly.length === 1 ? '' : 's'} ${pictureOnly.slice(0, 10).join(', ')}${pictureOnly.length > 10 ? ' and more' : ''} ${pictureOnly.length === 1 ? 'is a picture' : 'are pictures'} with no text. A screen reader can't read ${pictureOnly.length === 1 ? 'it' : 'them'} until the text is recognized.` : 'Every page with content has text.' })

  const outline = cat.lookupMaybe(PDFName.of('Outlines'), PDFDict)
  const hasBookmarks = !!outline?.get(PDFName.of('First'))
  out.push({ id: 'bookmarks', label: 'Bookmarks', status: pages.length <= 20 || hasBookmarks ? 'passed' : 'failed', detail: hasBookmarks ? 'The file has bookmarks.' : pages.length <= 20 ? 'Not needed: 20 pages or fewer.' : `${pages.length} pages and no bookmarks. A long document needs them to move around in.` })

  const untabbed = pages.flatMap((p, i) => (p.node.Annots()?.size() && name(p.node.get(PDFName.of('Tabs'))) !== 'S' ? [i + 1] : []))
  out.push({ id: 'tabs', label: 'Tab order follows the structure', status: untabbed.length ? 'failed' : 'passed', detail: untabbed.length ? `Page${untabbed.length === 1 ? '' : 's'} ${untabbed.slice(0, 10).join(', ')}${untabbed.length > 10 ? ' and more' : ''} with links, notes or fields ${untabbed.length === 1 ? "doesn't" : "don't"} set the tab order to the document structure.` : 'Pages with links, notes or fields use the structure order.', ...(untabbed.length ? { fix: 'tabs' as const } : {}) })

  const fields = doc.getForm().getFields()
  const noTip = fields.filter((f) => !text(f.acroField.dict.lookup(PDFName.of('TU')))?.trim()).map((f) => f.getName())
  out.push({ id: 'fields', label: 'Form fields have descriptions', status: noTip.length ? 'failed' : 'passed', detail: !fields.length ? 'No form fields.' : noTip.length ? `${noTip.length} of ${fields.length} field${fields.length === 1 ? '' : 's'} have no tooltip (${noTip.slice(0, 5).join(', ')}${noTip.length > 5 ? ', ...' : ''}). Add one in the field's Properties.` : 'Every field has a tooltip.' })

  const elements = structElements(doc)
  const figures = elements.filter((e) => e.type === 'Figure')
  const noAlt = figures.filter((f) => !text(f.dict.lookup(PDFName.of('Alt')))?.trim() && !text(f.dict.lookup(PDFName.of('ActualText')))?.trim())
  out.push({ id: 'figures', label: 'Figures have alternate text', status: !tagged ? 'manual' : noAlt.length ? 'failed' : 'passed', detail: !tagged ? 'Without tags, figures cannot carry alternate text.' : !figures.length ? 'No tagged figures.' : noAlt.length ? `${noAlt.length} of ${figures.length} figure${figures.length === 1 ? '' : 's'} have no alternate text.` : 'Every figure has alternate text.' })

  const headings = elements.filter((e) => /^H[1-6]?$/.test(e.type)).length
  out.push({ id: 'headings', label: 'Headings', status: !tagged ? 'manual' : headings ? 'passed' : 'failed', detail: !tagged ? 'Without tags there are no headings to move between.' : headings ? `${headings} heading${headings === 1 ? '' : 's'} tagged.` : 'No headings are tagged, so a screen reader cannot jump between sections.' })

  out.push({ id: 'order', label: 'Reading order', status: 'manual', detail: 'Check by hand that the content reads in the right order.' })
  out.push({ id: 'contrast', label: 'Colour contrast', status: 'manual', detail: 'Check by hand that text stands out from its background.' })
  return out
}

/** Fixes what the check can fix: the title (and showing it), the language, and tab order by structure. */
export async function fixAccessibility(bytes: Uint8Array, fix: { title?: string; language?: string; tabs?: boolean }): Promise<Uint8Array> {
  const doc = await loadPdf(bytes)
  const cat = doc.catalog
  if (fix.title !== undefined) {
    if (fix.title.trim()) doc.setTitle(fix.title.trim(), { showInWindowTitleBar: true })
    else {
      const prefs = cat.lookupMaybe(PDFName.of('ViewerPreferences'), PDFDict) ?? (doc.context.obj({}) as PDFDict)
      prefs.set(PDFName.of('DisplayDocTitle'), PDFBool.True)
      cat.set(PDFName.of('ViewerPreferences'), prefs)
    }
  }
  if (fix.language?.trim()) cat.set(PDFName.of('Lang'), PDFString.of(fix.language.trim()))
  if (fix.tabs) for (const p of doc.getPages()) if (p.node.Annots()?.size()) p.node.set(PDFName.of('Tabs'), PDFName.of('S'))
  return doc.save()
}
