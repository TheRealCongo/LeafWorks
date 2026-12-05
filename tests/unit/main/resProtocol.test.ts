import path from 'path'
import { describe, expect, it } from 'vitest'
import { resolveResRequest } from '../../../src/main/render/resProtocol'

const RES = path.join('C:', 'App', 'resources')
const USER = path.join('C:', 'Users', 'Me', 'AppData', 'Roaming', 'LeafWorks', 'styles')

describe('press-res', () => {
  it('serves the built-in styles and the fonts from resources', () => {
    expect(resolveResRequest('press-res://styles/paper/print.css', RES, path, USER)).toEqual({ file: path.join(RES, 'styles', 'paper', 'print.css'), mime: 'text/css' })
    expect(resolveResRequest('press-res://fonts/LiberationSans-Regular.ttf', RES, path, USER)).toEqual({ file: path.join(RES, 'fonts', 'LiberationSans-Regular.ttf'), mime: 'font/ttf' })
  })

  it('serves a user style\'s files, fonts included, from the user styles folder', () => {
    expect(resolveResRequest('press-res://styles/act-paper/print.css', RES, path, USER)).toEqual({ file: path.join(USER, 'act-paper', 'print.css'), mime: 'text/css' })
    expect(resolveResRequest('press-res://styles/act-paper/screen.css', RES, path, USER)).toEqual({ file: path.join(USER, 'act-paper', 'screen.css'), mime: 'text/css' })
    expect(resolveResRequest('press-res://styles/act-paper/fonts/A.ttf', RES, path, USER)).toEqual({ file: path.join(USER, 'act-paper', 'fonts', 'A.ttf'), mime: 'font/ttf' })
  })

  it('without a user styles folder, looks only in resources', () => {
    expect(resolveResRequest('press-res://styles/act-paper/print.css', RES)).toEqual({ file: path.join(RES, 'styles', 'act-paper', 'print.css'), mime: 'text/css' })
  })

  it('serves the text recognition engine and model from resources/tesseract', () => {
    expect(resolveResRequest('press-res://tesseract/eng.traineddata.gz', RES, path, USER)).toEqual({ file: path.join(RES, 'tesseract', 'eng.traineddata.gz'), mime: 'application/gzip' })
    expect(resolveResRequest('press-res://tesseract/tesseract-core-simd-lstm.wasm.js', RES, path, USER)).toEqual({ file: path.join(RES, 'tesseract', 'tesseract-core-simd-lstm.wasm.js'), mime: 'text/javascript' })
    expect(resolveResRequest('press-res://tesseract/..%2Fpdfjs%2Fx.js', RES, path, USER)).toEqual({ status: 403 })
    expect(resolveResRequest('press-res://tesseract/run.exe', RES, path, USER)).toEqual({ status: 403 })
  })

  it('serves scripts only from the folders LeafWorks ships, never from a style or font folder', () => {
    expect(resolveResRequest('press-res://pdfjs/wasm/openjpeg_nowasm_fallback.js', RES, path, USER)).toEqual({ file: path.join(RES, 'pdfjs', 'wasm', 'openjpeg_nowasm_fallback.js'), mime: 'text/javascript' })
    expect(resolveResRequest('press-res://styles/act-paper/run.js', RES, path, USER)).toEqual({ status: 403 })
    expect(resolveResRequest('press-res://styles/paper/run.JS', RES, path, USER)).toEqual({ status: 403 })
    expect(resolveResRequest('press-res://fonts/run.js', RES, path, USER)).toEqual({ status: 403 })
  })

  it('still refuses climbing out, other folders and other file types', () => {
    expect(resolveResRequest('press-res://styles/act-paper/..%2F..%2Fsecrets.json', RES, path, USER)).toEqual({ status: 403 })
    expect(resolveResRequest('press-res://styles/act-paper/run.exe', RES, path, USER)).toEqual({ status: 403 })
    expect(resolveResRequest('press-res://history/x.css', RES, path, USER)).toEqual({ status: 404 })
    expect(resolveResRequest('press-res://styles/act-paper/a%5Cb.css', RES, path, USER)).toEqual({ status: 403 })
  })
})
