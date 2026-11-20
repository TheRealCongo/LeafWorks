import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '../../../src/shared/api'
import { useNotices } from '../../../src/renderer/store/notices'
import { installPageCommands, paneVisible, restorePages, setPage, togglePane, usePages } from '../../../src/renderer/store/pages'
import { settingsSaved, updateSettings, useSettings } from '../../../src/renderer/store/settings'
import {
  ordered,
  panesOf,
  readoutShown,
  registerCommand,
  registerPage,
  registerPane,
  runCommand,
  useRegistry,
  type PaneDef
} from '../../../src/renderer/ui/registry'
import { DEFAULT_SETTINGS } from '../../../src/shared/settings'

const saved: Partial<Settings>[] = []
vi.stubGlobal('window', {
  press: {
    settings: {
      set: async (patch: Partial<Settings>) => {
        saved.push(patch)
        return { ...DEFAULT_SETTINGS, ...patch }
      }
    }
  }
})

const Empty = (): null => null
const pane = (page: string, id: string, order: number, defaultVisible = true): PaneDef => ({ page, id, label: id, order, defaultVisible, Component: Empty })

// A test that changed settings without waiting must not leave a save behind for the next one.
afterEach(() => settingsSaved())

beforeEach(() => {
  useRegistry.setState({ pages: {}, panes: {}, commands: {}, settingsTabs: {}, readouts: {}, bottomItems: {} })
  useSettings.setState({ settings: structuredClone(DEFAULT_SETTINGS), loaded: true })
  usePages.setState({ page: '', panes: {} })
  useNotices.setState({ list: [] })
  saved.length = 0
})

describe('registry', () => {
  it('registers, replaces by id and removes', () => {
    const off = registerCommand({ id: 'a', label: 'First', run: () => {} })
    expect(useRegistry.getState().commands.a.label).toBe('First')
    const off2 = registerCommand({ id: 'a', label: 'Second', run: () => {} })
    expect(useRegistry.getState().commands.a.label).toBe('Second')
    off() // the first registration was replaced, so removing it leaves the second
    expect(useRegistry.getState().commands.a.label).toBe('Second')
    off2()
    expect(useRegistry.getState().commands.a).toBeUndefined()
  })

  it('orders by order, then id, and keeps panes per page', () => {
    registerPane(pane('write', 'b', 20))
    registerPane(pane('write', 'a', 20))
    registerPane(pane('write', 'z', 10))
    registerPane(pane('proof', 'pages', 10))
    expect(panesOf('write').map((p) => p.id)).toEqual(['z', 'a', 'b'])
    expect(ordered(useRegistry.getState().panes).map((p) => p.id)).toEqual(['pages', 'z', 'a', 'b'])
  })

  it('shows Write readouts on every page but the PDF page, PDF readouts only there, and the rest everywhere', () => {
    const pages = ['library', 'write', 'review', 'proof', 'pdf']
    const on = (scope?: 'write' | 'pdf' | 'any'): string[] => pages.filter((p) => readoutShown({ scope }, p))
    expect(on()).toEqual(['library', 'write', 'review', 'proof'])
    expect(on('write')).toEqual(['library', 'write', 'review', 'proof'])
    expect(on('pdf')).toEqual(['pdf'])
    expect(on('any')).toEqual(pages)
  })

  it('runs a command only when it is available, and reports a failure', async () => {
    const run = vi.fn()
    let on = false
    registerCommand({ id: 'x', label: 'X', run, when: () => on })
    expect(runCommand('x')).toBe(false)
    on = true
    expect(runCommand('x')).toBe(true)
    expect(runCommand('missing')).toBe(false)
    registerCommand({ id: 'bad', label: 'Break things', run: () => Promise.reject(new Error('disk full')) })
    expect(runCommand('bad')).toBe(true)
    await vi.waitFor(() => expect(useNotices.getState().list[0]?.text).toBe("Break things didn't finish: disk full"))
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('pages', () => {
  beforeEach(() => {
    registerPage({ id: 'library', label: 'Library', order: 10, key: 'Shift+1' })
    registerPage({ id: 'write', label: 'Write', order: 20, key: 'Shift+2' })
    registerPane(pane('write', 'outline', 10))
    registerPane(pane('write', 'editor', 20))
    registerPane(pane('write', 'inspector', 30, false))
  })

  it('gives every page a "Go to" command with its shortcut, and keeps them in step', () => {
    const stop = installPageCommands()
    expect(useRegistry.getState().commands['page.write']).toMatchObject({ label: 'Go to Write', keys: 'Shift+2' })
    registerPage({ id: 'pdf', label: 'PDF', order: 50, key: 'Shift+5' })
    expect(useRegistry.getState().commands['page.pdf']).toMatchObject({ label: 'Go to PDF', keys: 'Shift+5' })
    expect(runCommand('page.pdf')).toBe(true)
    stop()
  })

  it('restores the remembered page, or starts on the first', () => {
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS, ui: { page: 'write', panes: { 'write.outline': false } } } })
    restorePages()
    expect(usePages.getState()).toEqual({ page: 'write', panes: { 'write.outline': false } })
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS, ui: { page: 'gone', panes: {} } } })
    restorePages()
    expect(usePages.getState().page).toBe('library')
  })

  it('switches pages and remembers the choice in settings', async () => {
    setPage('write')
    setPage('nowhere')
    expect(usePages.getState().page).toBe('write')
    await settingsSaved()
    expect(saved.at(-1)?.ui?.page).toBe('write')
  })

  it('shows and hides panes, but never the last one shown', async () => {
    const [outline, editor, inspector] = panesOf('write')
    expect(paneVisible(inspector, {})).toBe(false)
    togglePane('write', 'inspector')
    expect(paneVisible(inspector, usePages.getState().panes)).toBe(true)
    togglePane('write', 'inspector')
    togglePane('write', 'outline')
    togglePane('write', 'editor')
    const panes = usePages.getState().panes
    expect([outline, editor, inspector].map((p) => paneVisible(p, panes))).toEqual([false, true, false])
    await settingsSaved()
    expect(saved.at(-1)?.ui?.panes).toEqual(panes)
  })
})

describe('settings', () => {
  it('collects quick changes into one save', async () => {
    updateSettings({ welcomeSeen: '0.0.1' })
    updateSettings({ welcomeSeen: '0.0.2' })
    updateSettings({ pdf: { openPdfsIn: 'ask' } })
    expect(useSettings.getState().settings.welcomeSeen).toBe('0.0.2')
    await settingsSaved()
    expect(saved).toEqual([{ welcomeSeen: '0.0.2', pdf: { openPdfsIn: 'ask' } }])
  })
})
