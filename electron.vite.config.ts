// Ported from RoadWorks electron.vite.config.ts (2.1.0).
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'fs'
import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { pdfjsWithoutNodeCanvas } from './scripts/pdfjs-node.mjs'
import { noticesPlugin } from './scripts/third-party-notices.mjs'

const shared = resolve(__dirname, 'src/shared')

/**
 * pdf.js reads its character maps, standard fonts and decoders from files. The renderer fetches them from
 * `press-res://pdfjs/...`, which main serves from `resources/pdfjs/`. This copies them there from the package at
 * the start of every build and dev run. The copy is generated and not committed.
 */
function pdfjsData(): Plugin {
  return {
    name: 'press-pdfjs-data',
    buildStart() {
      const from = resolve(__dirname, 'node_modules/pdfjs-dist')
      for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
        if (existsSync(resolve(from, dir))) cpSync(resolve(from, dir), resolve(__dirname, 'resources/pdfjs', dir), { recursive: true })
      }
      // The note icons the viewer draws for a note that has no look of its own (annotation-note.svg and the rest).
      const images = resolve(from, 'web/images')
      if (existsSync(images)) cpSync(images, resolve(__dirname, 'resources/pdfjs/images'), { recursive: true, filter: (f) => !/\.\w+$/.test(f) || /annotation-[\w-]+\.svg$/i.test(f) })
    }
  }
}

/**
 * Text recognition (src/renderer/pages/pdf/ocr.ts) runs tesseract.js in a worker that reads its engine and the
 * English model from `press-res://tesseract/...`, never from the network. This copies the one engine build the worker
 * loads (the wasm is embedded in the .js), the model, and the notices for what those files contain into
 * `resources/tesseract/` at every build, and records the packages they come from for the third-party notices. The
 * worker script itself (tesseract.js/dist/worker.min.js) is a `?url` asset, so its bundled packages are recorded too.
 */
function ocrData(): Plugin {
  const nm = resolve(__dirname, 'node_modules')
  const files: [string, string][] = [
    ['tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js'],
    ['@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'eng.traineddata.gz']
  ]
  const packages = ['tesseract.js-core', '@tesseract.js-data/eng', 'bmp-js', 'is-url', 'idb-keyval', 'wasm-feature-detect', 'zlibjs', 'regenerator-runtime']
  return {
    name: 'press-ocr-data',
    buildStart() {
      const to = resolve(__dirname, 'resources/tesseract')
      mkdirSync(to, { recursive: true })
      for (const [from, name] of files) cpSync(resolve(nm, from), resolve(to, name))
      cpSync(resolve(__dirname, 'licenses/tesseract-third-party.txt'), resolve(to, 'THIRD-PARTY.txt'))
      const notices = resolve(__dirname, 'out/notices')
      mkdirSync(notices, { recursive: true })
      const dirs = packages.map((p) => resolve(nm, p).replace(/\\/g, '/')).filter((d) => existsSync(d))
      writeFileSync(resolve(notices, 'ocr.json'), JSON.stringify(dirs, null, 1))
    }
  }
}

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': shared } },
    // pdf.js in the main process must not go looking for @napi-rs/canvas (scripts/pdfjs-node.mjs).
    plugins: [pdfjsWithoutNodeCanvas(), noticesPlugin('main')],
    build: { externalizeDeps: true }
  },
  preload: {
    resolve: { alias: { '@shared': shared } },
    plugins: [noticesPlugin('preload')],
    build: { externalizeDeps: true }
  },
  renderer: {
    resolve: {
      alias: {
        '@shared': shared,
        '@renderer': resolve(__dirname, 'src/renderer')
      }
    },
    plugins: [react(), pdfjsData(), ocrData(), noticesPlugin('renderer')],
    // Two pages: the app, and the hidden window that lays out pages for printing (src/main/render/renderWindow.ts).
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          render: resolve(__dirname, 'src/renderer/render.html')
        }
      }
    }
  }
})
