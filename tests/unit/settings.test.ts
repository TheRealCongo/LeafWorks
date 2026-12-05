import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, MAX_RECENT, ZOOM_MAX, ZOOM_MIN, clampZoom, nextZoom, normalizeSettings } from '../../src/shared/settings'

describe('normalizeSettings', () => {
  it('gives the defaults for nothing, junk or the wrong shape', () => {
    for (const raw of [undefined, null, 42, 'x', [], {}]) expect(normalizeSettings(raw)).toEqual(DEFAULT_SETTINGS)
  })

  it('starts on Light with the app colour, agents on Suggest and PDFs in LeafWorks', () => {
    const d = normalizeSettings({})
    expect(d.theme).toEqual({ id: 'light', custom: [], accentHue: null })
    expect(d.agents.mode).toBe('suggest')
    expect(d.pdf.openPdfsIn).toBe('press')
    expect(d.welcomeSeen).toBe('')
    expect(d.window).toBeNull()
  })

  it('keeps valid values', () => {
    const raw = {
      profile: { clientId: 'abc', name: 'Sam', color: '#4ea3f2' },
      theme: { id: 'custom-1', custom: [{ id: 'custom-1', name: 'Mine', dark: true, hue: 1, tokens: {} }], accentHue: 190, accentSwatch: 'white' },
      recent: [
        { path: 'C:\\Docs\\Guide.md', kind: 'doc', openedAt: '2026-10-15T18:00:00.000Z', pinned: true },
        { path: 'C:\\Docs\\Other.pdf', kind: 'pdf', openedAt: '2026-10-14T18:00:00.000Z' }
      ],
      agents: { mode: 'edit', runner: { kind: 'endpoint', endpoint: { api: 'openai', baseUrl: 'http://localhost:1234', model: 'm', name: 'Local' }, customCommand: '' } },
      pdf: { openPdfsIn: 'ask' },
      welcomeSeen: '0.1.0',
      window: { x: -1200, y: 40, width: 1500, height: 950, maximized: true },
      ui: { page: 'write', panes: { 'write.outline': false } },
      view: { zoom: 120 },
      reopenLastSession: true,
      lastSession: ['C:\\Docs\\Guide.md']
    }
    expect(normalizeSettings(raw)).toEqual(raw)
  })

  it('replaces wrong values with defaults and drops unknown fields', () => {
    const s = normalizeSettings({
      profile: { clientId: 7, name: null, color: 'blue' },
      theme: { id: '', custom: [{ name: 'no id' }, 'x', { id: 'ok', name: 'Ok' }], accentHue: 360, accentSwatch: 'grey' },
      agents: { mode: 'auto', runner: { kind: 'robot' } },
      pdf: { openPdfsIn: 'acrobat' },
      window: { width: -5, height: 10 },
      ui: { page: 7, panes: { 'write.outline': 'no', 'write.editor': true } },
      extra: { anything: 1 }
    })
    expect(s.profile).toEqual(DEFAULT_SETTINGS.profile)
    expect(s.theme).toEqual({ id: 'light', custom: [{ id: 'ok', name: 'Ok' }], accentHue: null })
    expect(s.agents).toEqual(DEFAULT_SETTINGS.agents)
    expect(s.pdf.openPdfsIn).toBe('press')
    expect(s.window).toBeNull()
    expect(s.ui).toEqual({ page: 'library', panes: { 'write.editor': true } })
    expect(s).not.toHaveProperty('extra')
  })

  it('accepts only whole hues from 0 to 359', () => {
    expect(normalizeSettings({ theme: { accentHue: 0 } }).theme.accentHue).toBe(0)
    expect(normalizeSettings({ theme: { accentHue: 359 } }).theme.accentHue).toBe(359)
    expect(normalizeSettings({ theme: { accentHue: -1 } }).theme.accentHue).toBeNull()
    expect(normalizeSettings({ theme: { accentHue: 12.5 } }).theme.accentHue).toBeNull()
    expect(normalizeSettings({ theme: { accentHue: '12' } }).theme.accentHue).toBeNull()
  })

  it('keeps at most 30 recent files and skips bad entries', () => {
    const recent = Array.from({ length: 40 }, (_, i) => ({ path: `D:\\Docs\\${i}.md`, kind: 'doc', openedAt: '' }))
    const s = normalizeSettings({ recent: [{ path: '', kind: 'doc' }, { path: 'a.txt', kind: 'txt' }, ...recent] })
    expect(s.recent).toHaveLength(MAX_RECENT)
    expect(s.recent[0].path).toBe('D:\\Docs\\0.md')
  })

  it('keeps the pin only when it is true', () => {
    const s = normalizeSettings({
      recent: [
        { path: 'a.md', kind: 'doc', openedAt: '', pinned: true },
        { path: 'b.md', kind: 'doc', openedAt: '', pinned: false },
        { path: 'c.md', kind: 'doc', openedAt: '', pinned: 'yes' }
      ]
    })
    expect(s.recent.map((r) => r.pinned)).toEqual([true, undefined, undefined])
    expect(s.recent[1]).not.toHaveProperty('pinned')
  })

  it('keeps the document zoom between 50 and 200 percent, and never reopens a session unless asked', () => {
    expect(DEFAULT_SETTINGS.view.zoom).toBe(100)
    expect(DEFAULT_SETTINGS.reopenLastSession).toBe(false)
    expect(normalizeSettings({ view: { zoom: 150 } }).view.zoom).toBe(150)
    expect(normalizeSettings({ view: { zoom: 400 } }).view.zoom).toBe(ZOOM_MAX)
    expect(normalizeSettings({ view: { zoom: 10 } }).view.zoom).toBe(ZOOM_MIN)
    expect(normalizeSettings({ view: { zoom: 133.4 } }).view.zoom).toBe(133)
    for (const bad of ['150', null, NaN, Infinity, {}]) expect(normalizeSettings({ view: { zoom: bad } }).view.zoom).toBe(100)
    expect(clampZoom(undefined)).toBe(100)
    expect(normalizeSettings({ reopenLastSession: 'yes' }).reopenLastSession).toBe(false)
  })

  it('shows Word documents in Print Layout unless the continuous view was chosen', () => {
    expect(DEFAULT_SETTINGS.view.wordLayout).toBeUndefined()
    expect(normalizeSettings({ view: { zoom: 100, wordLayout: 'continuous' } }).view).toEqual({ zoom: 100, wordLayout: 'continuous' })
    for (const bad of ['print', 'Continuous', true, 1, null, {}]) expect(normalizeSettings({ view: { zoom: 100, wordLayout: bad } }).view).toEqual({ zoom: 100 })
  })

  it('keeps the Word layout when the zoom changes, and the zoom when the layout changes', async () => {
    vi.useFakeTimers()
    try {
      const { useSettings } = await import('../../src/renderer/store/settings')
      const { setWordLayout, setZoom, wordLayout } = await import('../../src/renderer/store/view')
      expect(wordLayout()).toBe('print')
      setWordLayout('continuous')
      setZoom(130)
      expect(useSettings.getState().settings.view).toEqual({ zoom: 130, wordLayout: 'continuous' })
      setWordLayout('print')
      expect(useSettings.getState().settings.view).toEqual({ zoom: 130 })
      expect(wordLayout()).toBe('print')
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('steps the zoom by 10 on the grid, and from between two steps goes to the next one that way', () => {
    expect(nextZoom(100, 1)).toBe(110)
    expect(nextZoom(100, -1)).toBe(90)
    expect(nextZoom(133, 1)).toBe(140)
    expect(nextZoom(133, -1)).toBe(130)
    expect(clampZoom(nextZoom(200, 1))).toBe(200)
    expect(clampZoom(nextZoom(50, -1))).toBe(50)
  })

  it('keeps the last session as a list of paths and drops anything else', () => {
    expect(normalizeSettings({ lastSession: ['a.md', 3, '', null, 'b.md'] }).lastSession).toEqual(['a.md', 'b.md'])
    expect(normalizeSettings({ lastSession: 'a.md' }).lastSession).toEqual([])
  })

  it('keeps a window size without a place, and rounds it', () => {
    expect(normalizeSettings({ window: { width: 1200.4, height: 800.6 } }).window).toEqual({ width: 1200, height: 801, maximized: false })
  })

  it('does not share objects with the defaults', () => {
    const s = normalizeSettings({})
    s.theme.custom.push({ id: 'x', name: 'x', dark: true, hue: 0, tokens: {} })
    expect(DEFAULT_SETTINGS.theme.custom).toEqual([])
  })
})


describe('PDF additions', () => {
  it('keeps the page a PDF was closed on, and drops a bad one', () => {
    const s = normalizeSettings({
      recent: [
        { path: 'C:\\a.pdf', kind: 'pdf', openedAt: 'x', page: 7 },
        { path: 'C:\\b.pdf', kind: 'pdf', openedAt: 'x', page: 0 },
        { path: 'C:\\c.pdf', kind: 'pdf', openedAt: 'x', page: 2.5 }
      ]
    })
    expect(s.recent.map((r) => r.page)).toEqual([7, undefined, undefined])
  })

  it('keeps the single-letter tool keys on unless the switch is off', () => {
    expect(normalizeSettings({}).pdf.toolKeys).toBeUndefined()
    expect(normalizeSettings({ pdf: { toolKeys: true } }).pdf.toolKeys).toBeUndefined()
    expect(normalizeSettings({ pdf: { toolKeys: false } }).pdf.toolKeys).toBe(false)
  })
})

describe('saved actions and PDF/A in settings', () => {
  it('keeps valid actions and the PDF/A switch, and drops the rest', () => {
    const s = normalizeSettings({ pdf: { archive: true, actions: [{ id: 'a', name: 'Publish', steps: [{ op: 'flatten' }, { op: 'bogus' }] }, { id: 'b', name: '', steps: [{ op: 'flatten' }] }] } })
    expect(s.pdf.archive).toBe(true)
    expect(s.pdf.actions).toEqual([{ id: 'a', name: 'Publish', steps: [{ op: 'flatten' }] }])
    const plain = normalizeSettings({ pdf: { archive: 'yes', actions: 'junk' } })
    expect(plain.pdf.archive).toBeUndefined()
    expect(plain.pdf.actions).toBeUndefined()
  })
})
