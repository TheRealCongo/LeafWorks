/**
 * The release files: the installer config and the workflow. They are never run by the tests, so these checks keep the
 * rules in them from drifting: the program name, which file types LeafWorks registers, no updater, no publishing by hand.
 */
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '../..')
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const builder = read('electron-builder.yml')
const workflow = read('.github/workflows/release.yml')
const pkg = JSON.parse(read('package.json')) as { name: string; productName: string; license: string; version: string; scripts: Record<string, string>; dependencies?: Record<string, string> }

describe('electron-builder.yml', () => {
  it('names the program LeafWorks.exe, the product LeafWorks, and the app io.github.therealcongo.leafworks', () => {
    expect(builder).toMatch(/^productName: LeafWorks$/m)
    expect(builder).toMatch(/^executableName: LeafWorks$/m)
    expect(builder).toMatch(/^appId: io\.github\.therealcongo\.leafworks$/m)
    expect(builder).toMatch(/^copyright: Copyright 2026 TheRealCongo$/m)
    expect([pkg.name, pkg.productName, pkg.license]).toEqual(['leafworks', 'LeafWorks', 'MIT'])
    expect(read('LICENSE')).toMatch(/^MIT License\n\nCopyright \(c\) 2026 TheRealCongo\n/)
  })

  it('makes the installer and the zip with the LeafWorks names', () => {
    expect(builder).toMatch(/^ {2}artifactName: LeafWorks-Setup-\$\{version\}\.\$\{ext\}$/m)
    expect(builder).toMatch(/^ {2}artifactName: LeafWorks-\$\{version\}-win\.\$\{ext\}$/m)
    expect(builder).toMatch(/^ {4}- nsis$/m)
    expect(builder).toMatch(/^ {4}- zip$/m)
  })

  it('installs per user, not one click, with a folder to choose and shortcuts', () => {
    expect(builder).toMatch(/oneClick: false/)
    expect(builder).toMatch(/perMachine: false/)
    expect(builder).toMatch(/allowToChangeInstallationDirectory: true/)
    expect(builder).toMatch(/createDesktopShortcut: true/)
  })

  it('registers the .leafworks file type, and .press so old packages still open, and no other', () => {
    const block = /^fileAssociations:\n((?: {2}.*\n| *\n)+)/m.exec(builder)?.[1] ?? ''
    expect([...block.matchAll(/^ {2}- ext: (\S+)/gm)].map((m) => m[1])).toEqual(['leafworks', 'press'])
  })

  it('adds LeafWorks to Open with for exactly .docx, .pdf and .md, removes it on uninstall, and never takes the default program', () => {
    expect(builder).toMatch(/^nsis:\n(?: {2}.*\n)*? {2}include: build\/installer\.nsh$/m)
    const nsh = read('build/installer.nsh')
    const code = nsh.replace(/^\s*;.*$/gm, '')
    const macro = (name: string): string => new RegExp(`!macro ${name}\\b[^\\n]*\\n([\\s\\S]*?)!macroend`).exec(code)?.[1] ?? ''
    const install = macro('customInstall')
    const uninstall = macro('customUnInstall')
    const exts = (body: string, m: string): string[] => [...body.matchAll(new RegExp(`!insertmacro ${m} "(\\w+)"`, 'g'))].map((x) => x[1])
    expect(exts(install, 'LeafWorksOpenWith')).toEqual(['docx', 'pdf', 'md'])
    expect(exts(uninstall, 'LeafWorksNoOpenWith')).toEqual(['docx', 'pdf', 'md'])
    // Per type: a ProgID that opens the file in LeafWorks, a REG_NONE entry under OpenWithProgids, a supported type.
    const add = macro('LeafWorksOpenWith')
    expect(add).toContain('WriteRegStr HKCU "${LEAFWORKS_CLASSES}\\LeafWorks.${EXT}\\shell\\open\\command" "" \'"$INSTDIR\\LeafWorks.exe" "%1"\'')
    expect(add).toContain('WriteRegNone HKCU "${LEAFWORKS_CLASSES}\\.${EXT}\\OpenWithProgids" "LeafWorks.${EXT}"')
    expect(add).toContain('WriteRegStr HKCU "${LEAFWORKS_APP}\\SupportedTypes" ".${EXT}" ""')
    expect(code).toContain('!define LEAFWORKS_APP "Software\\Classes\\Applications\\LeafWorks.exe"')
    expect(install).toContain('shell32::SHChangeNotify')
    // Uninstall takes back exactly what install wrote.
    const remove = macro('LeafWorksNoOpenWith')
    expect(remove).toContain('DeleteRegValue HKCU "${LEAFWORKS_CLASSES}\\.${EXT}\\OpenWithProgids" "LeafWorks.${EXT}"')
    expect(remove).toContain('DeleteRegKey HKCU "${LEAFWORKS_CLASSES}\\LeafWorks.${EXT}"')
    expect(uninstall).toContain('DeleteRegKey HKCU "${LEAFWORKS_APP}"')
    // Per user only, and never an extension's default value, its whole key or the user's choice.
    expect(code).not.toMatch(/HKLM|SHELL_CONTEXT|UserChoice/)
    for (const line of code.split('\n').filter((l) => /\\\.\$\{EXT\}|\\\.(docx|pdf|md)\b/.test(l))) expect(line).toMatch(/OpenWithProgids" "LeafWorks\.\$\{EXT\}"$/)
  })

  it('has no updater and no publishing', () => {
    expect(builder).toMatch(/^publish: null$/m)
    expect(builder.replace(/^\s*#.*$/gm, '')).not.toMatch(/electron-updater|generic|github:|provider:/i)
    expect(pkg.dependencies?.['electron-updater']).toBeUndefined()
  })

  it('has no update check or download anywhere in the program: only BaseWorks updates LeafWorks', () => {
    const hits: string[] = []
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const file = join(dir, e.name)
        if (e.isDirectory()) walk(file)
        else if (/\.(ts|tsx)$/.test(e.name) && /autoUpdater|electron-updater|checkForUpdates|downloadUpdate|quitAndInstall/.test(readFileSync(file, 'utf8'))) hits.push(file)
      }
    }
    walk(join(ROOT, 'src'))
    expect(hits).toEqual([])
  })

  it('ships the styles, templates, kits, fonts, the connector, the icon and the sample guide beside the program', () => {
    for (const dir of ['styles', 'templates', 'kits', 'fonts', 'mcp']) expect(builder).toContain(`from: resources/${dir}\n    to: resources/${dir}`)
    expect(builder).toContain('from: build/icon.png\n    to: icon.png')
    expect(builder).toContain('from: resources/sample\n    to: resources/sample')
    // All of pdf.js's data (character maps, standard fonts, decoders, colour profiles, note icons), not just the fonts.
    expect(builder).toContain('from: resources/pdfjs\n    to: resources/pdfjs')
    // The text recognition engine, its English model and their notices.
    expect(builder).toContain('from: resources/tesseract\n    to: resources/tesseract')
  })

  it('has a script for the installer and zip and one for the folder alone', () => {
    expect(pkg.scripts['dist:win']).toMatch(/electron-builder --win nsis zip/)
    expect(pkg.scripts['dist:dir']).toMatch(/electron-builder --win dir/)
  })
})

describe('release.yml', () => {
  it('runs on a v tag or by hand with a tag, on Windows', () => {
    expect(workflow).toMatch(/tags: \['v\*'\]/)
    expect(workflow).toMatch(/workflow_dispatch:/)
    expect(workflow).toMatch(/runs-on: windows-latest/)
  })

  it('checks the tag against package.json and the changelog section before it builds', () => {
    expect(workflow).toContain('does not match package.json version')
    expect(workflow).toContain("CHANGELOG.md has no '## $version' section.")
    expect(workflow.indexOf('does not match package.json')).toBeLessThan(workflow.indexOf('npm run build'))
  })

  it('runs the typecheck, the unit tests, the build, electron-builder and the smoke test', () => {
    for (const step of ['npm ci', 'npm run typecheck', 'npm test', 'npm run build', 'electron-builder --win', 'LeafWorks.exe']) expect(workflow).toContain(step)
    expect(workflow).toMatch(/export/)
    expect(workflow).toMatch(/check/)
  })

  it("smoke-tests the program the way the PLAN's headless scenario says, and the pieces only a built program has", () => {
    const smoke = /- name: Smoke test the built program\n([\s\S]*?)\n {6}- name: Package/.exec(workflow)?.[1] ?? ''
    // export the guide to a PDF, then check that PDF with --json (a non-zero exit stops the step)
    expect(smoke).toMatch(/@\('export', .*'-o', .*\)/)
    expect(smoke).toMatch(/@\('check', .*'--json'\)/)
    expect(smoke).toContain('$p.ExitCode -ne 0')
    // package needs fflate inside the program; the connector files must sit beside it
    expect(smoke).toMatch(/@\('package', .*'-o', .*\)/)
    expect(smoke).toContain('leafworks-mcp.cjs')
    expect(smoke).toContain('agent-tools.default.json')
  })

  it('makes LeafWorks.zip with one top folder holding LeafWorks.exe, and no settings file', () => {
    expect(workflow).toContain('LeafWorks.zip')
    expect(workflow).toContain('release/LeafWorks')
    expect(workflow).toContain('LeafWorks.settings.json')
  })

  it('writes LeafWorks.zip.sha256 in sha256sum form and uploads it with the zip and the installer', () => {
    expect(workflow).toContain('ToLowerInvariant()')
    expect(workflow).toContain('"$sha  LeafWorks.zip`n"')
    expect(workflow).toContain("$files = @('release/LeafWorks.zip', 'release/LeafWorks.zip.sha256', \"release/LeafWorks-Setup-$env:VERSION.exe\")")
  })

  it('says in the release notes that the build is not code-signed', () => {
    expect(workflow).toContain('The build is not code-signed, so Windows SmartScreen may warn: choose More info, then Run anyway.')
  })

  it('publishes to GitHub only: no other server, secret or variable', () => {
    expect(workflow).not.toMatch(/secrets\.(?!GITHUB_TOKEN)|vars\.|Invoke-RestMethod|https?:\/\//)
  })
})
