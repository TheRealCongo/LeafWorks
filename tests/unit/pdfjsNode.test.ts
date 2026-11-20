// The main process loads pdf.js's Node build to read text and rectangles. That build warns on stderr, on every command,
// when @napi-rs/canvas is not installed; the installed program does not carry it, so the block is left out of the bundle.
import { readFileSync } from 'fs'
import { join } from 'path'
import { transformSync } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { isPdfjsLegacyEntry, pdfjsWithoutNodeCanvas, withoutNodeCanvas } from '../../scripts/pdfjs-node.mjs'

const ENTRY = join(__dirname, '../../node_modules/pdfjs-dist/legacy/build/pdf.mjs')
const source = readFileSync(ENTRY, 'utf8')

describe('pdf.js in the main process', () => {
  it('has the block that loads @napi-rs/canvas, which the build takes out', () => {
    expect(source).toContain('Cannot load "@napi-rs/canvas" package')
    const out = withoutNodeCanvas(source)
    expect(out).not.toContain('Cannot load "@napi-rs/canvas" package')
    expect(out).not.toContain('Cannot polyfill')
    expect(out).not.toMatch(/require\("@napi-rs\/canvas"\)\s*;\s*\n\s*\} catch/)
    expect(out.length).toBeLessThan(source.length)
  })

  it('keeps the default navigator and the code after the block, and still parses', () => {
    const out = withoutNodeCanvas(source)
    expect(out).toContain('globalThis.navigator = {')
    expect(out).toContain('async function node_utils_fetchData')
    expect(() => transformSync(out, { loader: 'js', format: 'esm' })).not.toThrow()
  }, 30_000)

  it('stops the build when the block is not in the shape it knows', () => {
    expect(() => withoutNodeCanvas('const a = 1\n')).toThrow(/Look at it again/)
  })

  it('only changes the legacy build, on either kind of path', () => {
    expect(isPdfjsLegacyEntry('C:/p/node_modules/pdfjs-dist/legacy/build/pdf.mjs')).toBe(true)
    expect(isPdfjsLegacyEntry('C:\\p\\node_modules\\pdfjs-dist\\legacy\\build\\pdf.mjs?v=1')).toBe(true)
    expect(isPdfjsLegacyEntry('C:/p/node_modules/pdfjs-dist/build/pdf.mjs')).toBe(false)
    expect(isPdfjsLegacyEntry('C:/p/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs')).toBe(false)
    const plugin = pdfjsWithoutNodeCanvas() as unknown as { transform: (code: string, id: string) => unknown }
    expect(plugin.transform('const a = 1', 'C:/p/src/main/index.ts')).toBeNull()
  })
})
