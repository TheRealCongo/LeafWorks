import { builtinModules } from 'module'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'
import { describe, expect, it } from 'vitest'

/**
 * src/shared/ is pure: no Electron, React, DOM or Node. Every file under it is checked, whichever milestone wrote it.
 */
const SHARED = join(__dirname, '../../src/shared')

const NODE = new Set(builtinModules.map((m) => m.replace(/^node:/, '')))

function forbiddenModule(spec: string): boolean {
  if (spec.startsWith('node:')) return true
  const root = spec.split('/')[0]
  if (root === 'electron' || root === 'react' || root === 'react-dom') return true
  return NODE.has(root) || NODE.has(spec)
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1')
}

/**
 * The code with the text of string and template literals blanked, so words in messages ("in this document. Labels")
 * aren't read as globals. `${...}` expressions inside templates stay, because they are code. Quotes end at a line
 * break, so a quote inside a regular expression can blank the rest of its line at most.
 */
function blankStrings(code: string): string {
  let out = ''
  let depth = 0
  const open: number[] = [] // brace depth at each `${` still open
  for (let i = 0; i < code.length; i++) {
    const c = code[i]
    if (c === "'" || c === '"') {
      i++
      while (i < code.length && code[i] !== c && code[i] !== '\n') i += code[i] === '\\' ? 2 : 1
      out += c + c
      continue
    }
    if (c === '`' || (c === '}' && open.length > 0 && open[open.length - 1] === depth)) {
      if (c === '}') open.pop()
      out += c
      i++
      while (i < code.length) {
        if (code[i] === '\\') i += 2
        else if (code[i] === '`') {
          out += '`'
          break
        } else if (code[i] === '$' && code[i + 1] === '{') {
          out += '${'
          open.push(depth)
          i++
          break
        } else i++
      }
      continue
    }
    if (c === '{') depth++
    else if (c === '}') depth--
    out += c
  }
  return out
}

/** What a source file does that src/shared/ must not: each entry names the import or global. */
export function purityViolations(src: string): string[] {
  const code = stripComments(src)
  const out: string[] = []
  const specs = [
    ...code.matchAll(/\b(?:import|export)\s[^'"]*?\bfrom\s*['"]([^'"]+)['"]/g),
    ...code.matchAll(/\bimport\s*['"]([^'"]+)['"]/g),
    ...code.matchAll(/\b(?:require|import)\s*\(\s*['"]([^'"]+)['"]\s*\)/g)
  ].map((m) => m[1])
  for (const s of specs) if (forbiddenModule(s)) out.push(`imports ${s}`)
  const bare = blankStrings(code)
  if (/(^|[^.\w$])window\./m.test(bare)) out.push('uses window.')
  if (/(^|[^.\w$])document\./m.test(bare)) out.push('uses document.')
  return out
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return walk(p)
    return /\.(ts|tsx|mts|cts|js|mjs)$/.test(name) ? [p] : []
  })
}

describe('purity of src/shared', () => {
  it('finds forbidden imports and globals', () => {
    expect(purityViolations(`import { app } from 'electron'`)).toEqual(['imports electron'])
    expect(purityViolations(`import { useState } from 'react'`)).toEqual(['imports react'])
    expect(purityViolations(`import { createRoot } from 'react-dom/client'`)).toEqual(['imports react-dom/client'])
    expect(purityViolations(`import fs from 'fs'`)).toEqual(['imports fs'])
    expect(purityViolations(`import { readFile } from 'fs/promises'`)).toEqual(['imports fs/promises'])
    expect(purityViolations(`import { join } from 'path'`)).toEqual(['imports path'])
    expect(purityViolations(`import { createHash } from 'node:crypto'`)).toEqual(['imports node:crypto'])
    expect(purityViolations(`import os from 'os'`)).toEqual(['imports os'])
    expect(purityViolations(`export { x } from 'path'`)).toEqual(['imports path'])
    expect(purityViolations(`import 'electron'`)).toEqual(['imports electron'])
    expect(purityViolations(`const fs = require('fs')`)).toEqual(['imports fs'])
    expect(purityViolations(`const m = await import('electron')`)).toEqual(['imports electron'])
    expect(purityViolations(`const w = window.innerWidth`)).toEqual(['uses window.'])
    expect(purityViolations(`document.title = 'x'`)).toEqual(['uses document.'])
    expect(purityViolations('const t = `Title: ${document.title}`')).toEqual(['uses document.'])
    expect(purityViolations('const t = `${a ? { b: 1 } : 2} ${window.name}`')).toEqual(['uses window.'])
    expect(purityViolations(`const s = "it's" + window.name`)).toEqual(['uses window.'])
  })

  it('ignores the words window and document inside strings', () => {
    expect(purityViolations(`const e = '"3-40" is not a label in this document. Labels look like 3-12.'`)).toEqual([])
    expect(purityViolations(`const e = "Close this window. Then open it again."`)).toEqual([])
    expect(purityViolations('const e = `Not in this document. Closest: ${list(near)}.`')).toEqual([])
    expect(purityViolations(`const e = 'it\\'s in the document. Really'`)).toEqual([])
  })

  it('allows pure code, type-only words and comments', () => {
    expect(purityViolations(`import { nanoid } from 'nanoid'`)).toEqual([])
    expect(purityViolations(`import type { Settings } from './api'`)).toEqual([])
    expect(purityViolations(`// exposed as window.press.app.info\n/* document.body */\nconst a = 1`)).toEqual([])
    expect(purityViolations(`const url = 'https://example.com'; const doc = { document: 1 }; doc.document`)).toEqual([])
    expect(purityViolations(`const pathOf = (x: { path: string }) => x.path`)).toEqual([])
  })

  it('has no Electron, React, DOM or Node in any file', () => {
    const files = walk(SHARED)
    expect(files.length).toBeGreaterThan(0)
    const bad = files.flatMap((f) => purityViolations(readFileSync(f, 'utf8')).map((v) => `${relative(SHARED, f)}: ${v}`))
    expect(bad).toEqual([])
  })
})
