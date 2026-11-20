// The Electron side of `npm run templates` (scripts/make-templates.mjs bundles and runs this): renders page 1 of every
// built-in template to resources/templates/<id>.png through the hidden render window, the one the Pages view and the
// PDF export use. No window is shown. Needs the built app (npm run build), which holds the render page.
import { app, protocol } from 'electron'
import { promises as fsp } from 'fs'
import path from 'path'
import { BUILTIN_TEMPLATES, fillTemplate, templateInfo } from '@shared/templates'
import { registerDocScheme } from '../src/main/docProtocol'
import { RES_PRIVILEGES, RES_SCHEME, registerResProtocol } from '../src/main/render/resProtocol'
import { thumbInput } from '../src/main/render/thumbInput'
import { renderThumbnail } from '../src/main/render/thumbnail'
import { THUMB_WIDTH } from '../src/main/templates'

const ROOT = process.env['PRESS_ROOT'] ?? process.cwd()
const RESOURCES = path.join(ROOT, 'resources')
const RENDER_PAGE = path.join(ROOT, 'out', 'renderer', 'render.html')

// What a thumbnail shows in place of the placeholders. Fixed, so the same template always gives the same picture.
const SAMPLE = { date: '18 October 2026', author: 'Your name' }

registerDocScheme(protocol, [{ scheme: RES_SCHEME, privileges: RES_PRIVILEGES }])
// Each render window is destroyed when its page is done; that must not end the run.
app.on('window-all-closed', () => {})

app.whenReady().then(async () => {
  let code = 0
  try {
    await fsp.stat(RENDER_PAGE)
    registerResProtocol(protocol, RESOURCES)
    for (const id of BUILTIN_TEMPLATES) {
      const text = await fsp.readFile(path.join(RESOURCES, 'templates', `${id}.md`), 'utf8')
      const info = templateInfo(text)
      if (!info) throw new Error(`${id}.md has no template: key.`)
      const filled = fillTemplate(text, { title: `Untitled ${info.name}`, ...SAMPLE })
      const input = await thumbInput(filled, null, RESOURCES)
      const png = await renderThumbnail(input.html, input.sheets, THUMB_WIDTH, { file: RENDER_PAGE })
      await fsp.writeFile(path.join(RESOURCES, 'templates', `${id}.png`), png)
      console.log(`resources/templates/${id}.png  ${(png.length / 1024).toFixed(1)} KB`)
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e))
    code = 1
  }
  app.exit(code)
})
