import { join } from 'node:path'
import { checkKit } from '@shared/kits'
import type { Kit, KitFiles, KitProblem } from '@shared/kits'
import { readKitFolder } from '../../../src/main/kits'

/** The fixture kit: two types, `guide` (tg paragraphs) and `memo` (list paragraphs). */
export const FIXTURE = join(__dirname, '../../fixtures/kits/test')
export const FILES: KitFiles = await readKitFolder(FIXTURE)

/** What the form passes for the values every template takes. */
export const VALUES = { title: 'Untitled Test guide', date: '19 October 2026', author: 'Alex' }

type Json = Record<string, any>

/** The fixture's files with kit.json (parsed, and written back after `edit`) and any file `edit` sets changed. */
export function edited(edit: (json: Json, files: Record<string, string>) => void): Record<string, string> {
  const files: Record<string, string> = { ...FILES }
  const json = JSON.parse(files['kit.json']) as Json
  edit(json, files)
  files['kit.json'] = JSON.stringify(json, null, 2)
  return files
}

export function problemsOf(files: KitFiles): KitProblem[] {
  return checkKit(files).problems
}

export function fixtureKit(): Kit {
  const { kit, problems } = checkKit(FILES)
  if (!kit) throw new Error(`The fixture kit is broken: ${JSON.stringify(problems)}`)
  return kit
}

/** The kit with one type's template replaced, for tests of the placeholders. */
export function withTemplate(typeId: string, template: string): Kit {
  const kit = fixtureKit()
  const path = kit.types.find((t) => t.id === typeId)!.template
  return { ...kit, files: { ...kit.files, [path]: template } }
}
