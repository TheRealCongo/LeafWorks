/**
 * Packages in the interface: Export › Package (with "Leave out review threads", #47) and Import. The zip work is main's
 * (src/main/packages.ts); the manifest and the names are src/shared/packages.ts. Import confirms the folder it will
 * unpack into and never uses one that exists; the caller opens the document it returns.
 */
import { create } from 'zustand'
import type { PackageInfo } from '@shared/packages'
import { currentText, info, openDocument } from '../../store/documents'
import { notify } from '../../store/notices'
import { setPage } from '../../store/pages'
import { useSettings } from '../../store/settings'
import { chooseDialog } from '../../ui/dialogs'

interface PackageOptions {
  /** Export › Package: write the package without the sidecar's threads and suggestions. */
  leaveOutReview: boolean
}

export const usePackageOptions = create<PackageOptions>(() => ({ leaveOutReview: false }))

const plain = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (\w+Error: )?/, '')
const nameOf = (p: string): string => p.split(/[\\/]/).pop() || p
const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** `1.4 MB`, `820 KB`: the size of a package in a sentence. */
export function sizeText(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** Export › Package: asks where to save, packs the document and its figures, and says what is in the package. */
export async function exportPackage(docId: string | null): Promise<void> {
  const d = info(docId)
  if (!docId || !d) return
  if (!d.path) {
    notify('warn', 'Save the document first: a package holds the saved document and the figures beside it.')
    return
  }
  // Changes that are not saved are packed too, as the PDF export does: what the window shows is what goes.
  const text = d.dirty ? currentText(docId) : null
  const leaveOutReview = usePackageOptions.getState().leaveOutReview
  const createdBy = (await window.press.suite.member().catch(() => null))?.name ?? useSettings.getState().settings.profile.name
  try {
    const r = await window.press.packages.export({ docPath: d.path, ...(text !== null ? { text } : {}), leaveOutReview, createdBy })
    if (!r) {
      notify('info', 'Package cancelled. Nothing was written.')
      return
    }
    const left = leaveOutReview ? ` ${count(r.leftOut.threads, 'review thread')} and ${count(r.leftOut.suggestions, 'suggestion')} were left out.` : ''
    const base = `${nameOf(r.path)}: ${count(r.figures, 'figure')}, ${sizeText(r.bytes)}.${left}`
    if (r.missing.length) {
      notify('warn', `Packed ${base} ${count(r.missing.length, 'figure')} the document names could not be found and ${r.missing.length === 1 ? 'is' : 'are'} not in it: ${r.missing.join(', ')}.`)
    } else {
      notify('ok', `Packed ${base}`, { label: 'Show file', run: () => void window.press.files.showInFolder(r.path) })
    }
    for (const w of r.warnings) notify('warn', w)
  } catch (e) {
    notify('error', `The package couldn't be made: ${plain(e)}`)
  }
}

/** What the confirmation says about the package: where it is from, what is in it and the folder it will go to. */
function describe(pkg: PackageInfo): string {
  const from = pkg.manifest.createdBy ? ` from ${pkg.manifest.createdBy}` : ''
  const review = pkg.threads || pkg.suggestions ? ` It carries ${count(pkg.threads, 'review thread')} and ${count(pkg.suggestions, 'suggestion')}.` : ''
  return `${pkg.title}${from}: ${count(pkg.files, 'file')}, ${sizeText(pkg.bytes)}.${review} LeafWorks will unpack it into a new folder, ${pkg.folder}. Nothing that is already on the disk is changed.`
}

/**
 * Opens a .leafworks (or .press) file: shows what is in it, asks for the folder, unpacks it and opens its document. The one entry point
 * for a package that was opened from the command line, by drag and drop, from Recent or by a second launch. Resolves
 * true when a document was opened.
 */
export async function importPackageFromPath(file: string): Promise<boolean> {
  const doc = await importPackage(file)
  if (!doc || (await openDocument(doc)) === null) return false
  setPage('write')
  return true
}

/**
 * Import: shows what the package holds and the new folder it goes into (<work folder>\<title> unless another
 * folder is picked), and unpacks it on Import. Returns the unpacked document's path, or null when cancelled or failed.
 */
export async function importPackage(file?: string): Promise<string | null> {
  const path = file ?? (await window.press.packages.pick())
  if (!path) return null
  let parent: string | undefined
  for (;;) {
    let pkg: PackageInfo
    try {
      pkg = await window.press.packages.inspect(path, parent)
    } catch (e) {
      notify('error', `Couldn't import ${nameOf(path)}: ${plain(e)}`)
      return null
    }
    const choice = await chooseDialog({
      title: 'Import package',
      message: describe(pkg),
      choices: [
        { id: 'import', label: 'Import', primary: true },
        { id: 'other', label: 'Choose another folder' },
        { id: 'cancel', label: 'Cancel' }
      ]
    })
    if (choice === 'other') {
      // The package gets a folder of its own inside the folder that is picked.
      parent = (await window.press.pdf.pickFolder('Choose the folder to put the package in')) ?? parent
      continue
    }
    if (choice !== 'import') return null
    try {
      const r = await window.press.packages.import(path, parent)
      notify('ok', `Imported ${nameOf(path)} into ${r.folder}.`, { label: 'Show folder', run: () => void window.press.files.showInFolder(r.document) })
      return r.document
    } catch (e) {
      notify('error', `Couldn't import ${nameOf(path)}: ${plain(e)}`)
      return null
    }
  }
}
