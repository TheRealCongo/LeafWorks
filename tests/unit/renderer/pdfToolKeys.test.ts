// The PDF viewer's single-letter tool keys: Settings › PDF names every one of them, Edit text's E included.
import { describe, expect, it } from 'vitest'
import { TOOL_KEYS, toolKeysLabel } from '../../../src/renderer/pages/pdf/PdfSettings'

describe('PDF tool keys', () => {
  it('Settings › PDF lists every tool key the viewer answers to, in order', () => {
    expect(Object.keys(TOOL_KEYS)).toEqual(['H', 'N', 'T', 'E', 'D', 'S', 'R'])
    expect(TOOL_KEYS.E).toBe('edittext')
    expect(toolKeysLabel()).toBe('Single-letter tool keys in the PDF viewer (H, N, T, E, D, S, R)')
  })
})
