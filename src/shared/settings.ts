import type { AgentMode, RunnerConfig, Settings, ThemeDef, WindowState } from './api'
import { cleanActions } from './pdf/batchSteps'

/** Colors offered for the profile in comments and presence (the same as Planner's). */
export const PROFILE_COLORS = ['#f2c14e', '#4ea3f2', '#6fcf6f', '#f27e4e', '#c58af2', '#4ed6c8', '#f26d8f', '#b8c45a']

export const MAX_RECENT = 30

/** The document zoom, in percent: 50 to 200 in steps of 10. */
export const ZOOM_MIN = 50
export const ZOOM_MAX = 200
export const ZOOM_STEP = 10
export const ZOOM_DEFAULT = 100

/** The next zoom up (+1) or down (-1) on the 10 % grid. A zoom between two steps goes to the next one in that direction. */
export function nextZoom(cur: number, dir: 1 | -1): number {
  return dir > 0 ? (Math.floor(cur / ZOOM_STEP) + 1) * ZOOM_STEP : (Math.ceil(cur / ZOOM_STEP) - 1) * ZOOM_STEP
}

/** A zoom value brought into range and rounded to a whole percent; anything that isn't a number gives 100. */
export function clampZoom(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return ZOOM_DEFAULT
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(v)))
}

export const DEFAULT_RUNNER: RunnerConfig = {
  kind: 'claude',
  endpoint: { api: 'anthropic', baseUrl: '', model: '', name: '' },
  customCommand: ''
}

export const DEFAULT_SETTINGS: Settings = {
  profile: { clientId: '', name: '', color: PROFILE_COLORS[0] },
  theme: { id: 'light', custom: [], accentHue: null },
  recent: [],
  agents: { mode: 'suggest', runner: DEFAULT_RUNNER },
  pdf: { openPdfsIn: 'press' },
  welcomeSeen: '',
  window: null,
  ui: { page: 'library', panes: {} },
  view: { zoom: ZOOM_DEFAULT },
  reopenLastSession: false,
  lastSession: []
}

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {})
const str = (v: unknown, fallback: string): string => (typeof v === 'string' ? v : fallback)
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(v as T) ? (v as T) : fallback
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function normalizeHue(v: unknown): number | null {
  return finite(v) && Number.isInteger(v) && v >= 0 && v <= 359 ? v : null
}

function normalizeWindow(v: unknown): WindowState | null {
  const w = obj(v)
  if (!finite(w.width) || !finite(w.height) || w.width <= 0 || w.height <= 0) return null
  const out: WindowState = { width: Math.round(w.width), height: Math.round(w.height), maximized: w.maximized === true }
  if (finite(w.x) && finite(w.y)) {
    out.x = Math.round(w.x)
    out.y = Math.round(w.y)
  }
  return out
}

function normalizeRunner(v: unknown): RunnerConfig {
  const r = obj(v)
  const e = obj(r.endpoint)
  const d = DEFAULT_RUNNER
  return {
    kind: oneOf(r.kind, ['claude', 'codex', 'endpoint', 'custom'] as const, d.kind),
    endpoint: {
      api: oneOf(e.api, ['openai', 'anthropic'] as const, d.endpoint.api),
      baseUrl: str(e.baseUrl, d.endpoint.baseUrl),
      model: str(e.model, d.endpoint.model),
      name: str(e.name, d.endpoint.name)
    },
    customCommand: str(r.customCommand, d.customCommand)
  }
}

/**
 * Turns whatever settings.json holds into a whole `Settings`. Missing or wrong fields take their defaults and
 * unknown fields are dropped. Never throws. Custom themes are only checked for an id and a name here; the
 * renderer runs `validateTheme` on each.
 */
export function normalizeSettings(raw: unknown): Settings {
  const r = obj(raw)
  const d = DEFAULT_SETTINGS
  const profile = obj(r.profile)
  const theme = obj(r.theme)
  const agents = obj(r.agents)
  const pdf = obj(r.pdf)
  const ui = obj(r.ui)
  const view = obj(r.view)

  const custom = (Array.isArray(theme.custom) ? theme.custom : []).filter(
    (t): t is ThemeDef => typeof obj(t).id === 'string' && typeof obj(t).name === 'string'
  )
  const swatch = theme.accentSwatch === 'white' || theme.accentSwatch === 'black' ? theme.accentSwatch : undefined

  const recent: Settings['recent'] = []
  for (const item of Array.isArray(r.recent) ? r.recent : []) {
    const it = obj(item)
    if (typeof it.path !== 'string' || !it.path) continue
    if (it.kind !== 'doc' && it.kind !== 'pdf') continue
    const page = typeof it.page === 'number' && Number.isInteger(it.page) && it.page >= 1 ? it.page : undefined
    recent.push({ path: it.path, kind: it.kind, openedAt: str(it.openedAt, ''), ...(it.pinned === true ? { pinned: true } : {}), ...(page ? { page } : {}) })
    if (recent.length === MAX_RECENT) break
  }

  const panes: Record<string, boolean> = {}
  for (const [k, v] of Object.entries(obj(ui.panes))) if (typeof v === 'boolean') panes[k] = v

  return {
    profile: {
      clientId: str(profile.clientId, d.profile.clientId),
      name: str(profile.name, d.profile.name),
      color: typeof profile.color === 'string' && HEX.test(profile.color) ? profile.color : d.profile.color
    },
    theme: {
      id: typeof theme.id === 'string' && theme.id ? theme.id : d.theme.id,
      custom,
      accentHue: normalizeHue(theme.accentHue),
      ...(swatch ? { accentSwatch: swatch } : {})
    },
    recent,
    agents: {
      mode: oneOf<AgentMode>(agents.mode, ['off', 'suggest', 'edit'], d.agents.mode),
      runner: normalizeRunner(agents.runner)
    },
    pdf: { openPdfsIn: oneOf(pdf.openPdfsIn, ['press', 'ask'] as const, d.pdf.openPdfsIn), ...(pdf.toolKeys === false ? { toolKeys: false } : {}), ...(cleanActions(pdf.actions).length ? { actions: cleanActions(pdf.actions) } : {}), ...(pdf.archive === true ? { archive: true } : {}) },
    welcomeSeen: str(r.welcomeSeen, d.welcomeSeen),
    window: normalizeWindow(r.window),
    ui: { page: typeof ui.page === 'string' && ui.page ? ui.page : d.ui.page, panes },
    view: { zoom: clampZoom(view.zoom), ...(view.wordLayout === 'continuous' ? { wordLayout: 'continuous' as const } : {}) },
    reopenLastSession: r.reopenLastSession === true,
    lastSession: (Array.isArray(r.lastSession) ? r.lastSession : []).filter((p): p is string => typeof p === 'string' && p !== '').slice(0, MAX_RECENT)
  }
}
