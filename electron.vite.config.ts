// Ported from RoadWorks electron.vite.config.ts (2.1.0).
import { cpSync, existsSync } from 'fs'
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
    plugins: [react(), pdfjsData(), noticesPlugin('renderer')],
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
