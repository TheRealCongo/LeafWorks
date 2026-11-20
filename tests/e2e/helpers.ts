// Ported from RoadWorks tests/e2e/helpers.ts (2.1.0): launch, tmpDir and closeLikeUser.
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { Settings } from '../../src/shared/api'

export interface Launched {
  app: ElectronApplication
  page: Page
  userData: string
}

const ROOT = join(__dirname, '../..')
const MAIN = join(ROOT, 'out/main/index.js')

export function tmpDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

export interface LaunchOptions {
  /** More command-line switches, such as `--force-device-scale-factor=1.5`, or the files and leafworks:// links a command
   * line would give. They go after the settings folder switch, as files named on a command line do. */
  args?: string[]
  /** More environment variables, such as PRESS_RECOVERY_MS. The first run, the welcome tour and What's new stay out of
   * the way unless this has PRESS_SHOW_WELCOME=1. */
  env?: Record<string, string>
  /** Leaves Chromium's own choice of renderer in place instead of forcing the software one (frame timing needs the
   * real thing); the window is just as hidden. */
  gpu?: boolean
}

/**
 * Launches the built app (PRESS_TEST=1, so window.__press exists) with its own settings folder. Its agent server uses
 * any free port (PRESS_MCP_PORT=0), so a test never meets a real Press on 47841.
 */
export async function launch(userData?: string, opts: LaunchOptions = {}): Promise<Launched> {
  if (!existsSync(MAIN)) throw new Error('out/main/index.js is missing. Run npm run build first.')
  const dir = userData ?? tmpDir('press-e2e-ud-')
  const app = await electron.launch({
    args: [
      // Chromium refuses to run as root with its sandbox on (containers); a normal user keeps the sandbox.
      ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
      ...(opts.gpu ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']),
      // The project folder, not out/main/index.js, so Electron reads package.json (name, version, main) as it does
      // in the installed app.
      ROOT,
      `--user-data-dir=${dir}`,
      ...(opts.args ?? [])
    ],
    env: { ...process.env, PRESS_MCP_PORT: '0', ...opts.env, PRESS_TEST: '1' }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForFunction(() => !!(globalThis as unknown as { __press?: unknown }).__press)
  await page.locator('#app').waitFor()
  return { app, page, userData: dir }
}

/** Closes the app the way a user does (the window's close button), so the save-on-close paths run. */
export async function closeLikeUser(app: ElectronApplication): Promise<void> {
  const exited = new Promise<void>((resolve) => app.once('close', () => resolve()))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.close())).catch(() => {})
  const timeout = new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 10000))
  if ((await Promise.race([exited, timeout])) === 'timeout') await app.close()
}

export interface ShellState {
  page: string
  panes: Record<string, boolean>
  settings: Settings
  /** The theme id on the root element (set when the theme is applied). */
  theme: string | undefined
  /** CSS variables on the root element. */
  vars: { bg: string; accentRgb: string }
}

/** The shell's state, read through window.__press and the root element. */
export function shellState(page: Page): Promise<ShellState> {
  return page.evaluate(() => {
    const g = globalThis as any
    const h = g.__press
    const root = g.document.documentElement
    const css = g.getComputedStyle(root)
    return {
      page: h.pages.getState().page,
      panes: h.pages.getState().panes,
      settings: h.settings.getState().settings,
      theme: root.dataset.theme,
      vars: { bg: css.getPropertyValue('--bg').trim(), accentRgb: css.getPropertyValue('--accent-rgb').trim() }
    }
  })
}

/** Resolves once the renderer's settings changes are written to disk. */
export function settingsSaved(page: Page): Promise<void> {
  return page.evaluate(() => (globalThis as any).__press.settingsSaved())
}

export type Rgb = [number, number, number]

/** WCAG contrast ratio between two colors. */
export function contrast(a: Rgb, b: Rgb): number {
  const lum = ([r, g, b]: Rgb): number => {
    const lin = (c: number): number => {
      const x = c / 255
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
  }
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/**
 * The text color of the first element matching `selector` and the solid color behind it, both from getComputedStyle:
 * background colors are stacked from the element up to the first opaque one. Null when nothing matches.
 */
export async function textColors(page: Page, selector: string): Promise<{ fg: Rgb; bg: Rgb } | null> {
  // The callback runs in the renderer. tsconfig.node has no DOM types, so the DOM is reached through globalThis.
  return page.evaluate((sel) => {
    const g = globalThis as any
    const el = g.document.querySelector(sel)
    if (!el) return null
    const parse = (c: string): number[] | null => {
      const m = c.match(/rgba?\(([^)]+)\)/)
      if (!m) return null
      const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number)
      return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]
    }
    const layers: number[][] = []
    for (let e = el; e; e = e.parentElement) {
      const c = parse(g.getComputedStyle(e).backgroundColor)
      if (c && c[3] > 0) layers.push(c)
      if (c && c[3] >= 1) break
    }
    let bg = [255, 255, 255]
    for (const l of layers.reverse()) bg = bg.map((v, i) => l[i] * l[3] + v * (1 - l[3]))
    const f = parse(g.getComputedStyle(el).color) ?? [0, 0, 0, 1]
    const fg = bg.map((v, i) => f[i] * f[3] + v * (1 - f[3]))
    return { fg: fg as [number, number, number], bg: bg as [number, number, number] }
  }, selector)
}
