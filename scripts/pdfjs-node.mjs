// pdf.js, run in Node, loads @napi-rs/canvas when it starts and warns on stderr, on every command, when that module is
// not there (`Cannot load "@napi-rs/canvas" package`, `Cannot polyfill DOMMatrix`). Press's main process only reads text
// and rectangles from PDFs; pages are drawn in the render window and the viewer, which have a real canvas. The installed
// program therefore does not carry the 37 MB native module, and the block that loads it is left out of the main bundle.
// The build stops when a new pdf.js no longer has the block in this shape, so that the change is looked at again.

/** The block in pdf.js's legacy build: from `if (isNodeJS) {` + `let canvas;` up to the first function after it. */
const BLOCK = /if \(isNodeJS\) \{\r?\n {2}let canvas;[\s\S]*?\r?\n\}\r?\n(?=async function node_utils_fetchData)/

const NAVIGATOR = [
  'if (isNodeJS) {',
  '  if (!globalThis.navigator?.language) {',
  '    globalThis.navigator = {',
  '      language: "en-US",',
  '      platform: "",',
  '      userAgent: ""',
  '    };',
  '  }',
  '}',
  ''
].join('\n')

/** True for the legacy build's entry file, by its path inside node_modules. */
export function isPdfjsLegacyEntry(id) {
  return /\/pdfjs-dist\/legacy\/build\/pdf\.mjs$/.test(id.split('?')[0].split('\\').join('/'))
}

/** pdf.js's source without the block that loads @napi-rs/canvas; the default `navigator` it also sets is kept. */
export function withoutNodeCanvas(code) {
  if (!BLOCK.test(code)) throw new Error('pdfjs-dist no longer has the block that loads @napi-rs/canvas in the shape scripts/pdfjs-node.mjs expects. Look at it again.')
  return code.replace(BLOCK, NAVIGATOR)
}

/** The Vite plugin for the main process build. */
export function pdfjsWithoutNodeCanvas() {
  return {
    name: 'press-pdfjs-without-node-canvas',
    enforce: 'pre',
    transform(code, id) {
      return isPdfjsLegacyEntry(id) ? { code: withoutNodeCanvas(code), map: null } : null
    }
  }
}
