// IPC for templates: the list for the Library, a template's text, Save as template, and the figures of a user
// template copied beside the document made from it. The logic is in templates.ts, which tests load without Electron.
import { app } from 'electron'
import type { SaveTemplateRequest, TemplateEntry } from '@shared/api'
import { requirePath } from './files'
import { resourcesDir } from './fileIpc'
import { handle } from './ipc'
import { listKits, testKitsDir } from './kits'
import { renderThumbnail } from './render/thumbnail'
import { thumbInput } from './render/thumbInput'
import { copyTemplateFiles, listTemplates, readTemplate, saveUserTemplate } from './templates'

export function registerTemplatesIpc(): void {
  const userData = (): string => app.getPath('userData')
  handle('press:templates.list', () => listTemplates(resourcesDir(), userData()))
  handle('press:templates.read', (kind: TemplateEntry['kind'], id: string) => readTemplate(resourcesDir(), userData(), kind === 'user' ? 'user' : 'builtin', String(id)))
  handle('press:templates.save', (req: SaveTemplateRequest) =>
    saveUserTemplate(userData(), req, async (filled, docPath) => {
      const input = await thumbInput(filled, docPath, resourcesDir())
      return renderThumbnail(input.html, input.sheets)
    })
  )
  handle('press:kits.list', () => listKits(resourcesDir(), testKitsDir()))
  handle('press:templates.copyFiles', (id: string, docPath: string) => copyTemplateFiles(userData(), String(id), requirePath(docPath)))
}
