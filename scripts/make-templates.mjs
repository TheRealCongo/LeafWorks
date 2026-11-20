// npm run templates: renders page 1 of each built-in template to resources/templates/<id>.png.
// It bundles scripts/templates-main.ts with esbuild and runs it in Electron, which draws the pages in the hidden
// render window (offscreen: nothing appears on the desktop). Run `npm run build` first: the render page is
// out/renderer/render.html. Commit the PNGs when a template or its style changes.
import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

if (!existsSync(path.join(ROOT, 'out', 'renderer', 'render.html'))) {
  console.error('The built app is missing, and the thumbnails are drawn with its render page. Run npm run build, then npm run templates.')
  process.exit(1)
}

const work = mkdtempSync(path.join(tmpdir(), 'press-templates-'))
let status = 1
try {
  const bundle = path.join(work, 'templates-main.cjs')
  await build({
    entryPoints: [path.join(ROOT, 'scripts', 'templates-main.ts')],
    outfile: bundle,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    alias: { '@shared': path.join(ROOT, 'src', 'shared') },
    logLevel: 'warning'
  })
  const electron = createRequire(import.meta.url)('electron')
  const r = spawnSync(electron, [bundle, `--user-data-dir=${path.join(work, 'user-data')}`], {
    cwd: ROOT,
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, PRESS_TEST: '1', PRESS_ROOT: ROOT }
  })
  status = r.status ?? 1
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e))
} finally {
  rmSync(work, { recursive: true, force: true })
}
process.exit(status)
