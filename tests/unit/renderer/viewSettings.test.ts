// @vitest-environment jsdom
// The view settings in the renderer (store/view.ts): the zoom and the Word layout share settings.view, so changing
// one keeps the other (main merges settings by their top-level keys only).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSettings } from '@renderer/store/settings'
import { setWordLayout, setZoom, wordLayout } from '@renderer/store/view'

describe('view settings', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('keeps the Word layout when the zoom changes, and the zoom when the layout changes', () => {
    expect(wordLayout()).toBe('print')
    setWordLayout('continuous')
    setZoom(130)
    expect(useSettings.getState().settings.view).toEqual({ zoom: 130, wordLayout: 'continuous' })
    expect(wordLayout()).toBe('continuous')
    setWordLayout('print')
    expect(useSettings.getState().settings.view).toEqual({ zoom: 130 })
    expect(wordLayout()).toBe('print')
  })
})
