# LeafWorks

A Windows app for writing publications and working with PDFs, for one person on their own PC. Write guides, SOPs,
briefings and minutes in the TG format (numbered paragraphs, chapters and appendixes, captioned tables and figures, a
cover with contents), check them as you type, and export them to PDF. It also opens, edits and saves Word documents
(.docx), with their styles, tables, pictures, comments and tracked changes, and exports them to PDF as their pages
print. The PDF workbench reads, annotates, organizes, fills, signs and redacts PDFs.

LeafWorks is one of the Works apps (with ClipWorks, RoadWorks, VoxWorks and CapWorks). **BaseWorks** installs and
updates them, but LeafWorks also runs on its own: download it, unzip it and start it.

Guided forms build a document by asking questions. LeafWorks ships an **example kit** for a made-up unit, 1st Example
Company: a training guide, qualification guide, SOP, battle drill, memorandum for record, OPORD, WARNO and storyboard,
each with a short made-up example. A kit is a folder of plain files in `resources/kits/` (see
[docs/spec/kits.md](docs/spec/kits.md)); a unit's own kit follows the same layout.

- Changes: [CHANGELOG.md](CHANGELOG.md)
- Licence: MIT ([LICENSE](LICENSE))
- How it works: [TG Markdown](docs/spec/tg-markdown.md), [files, model and styles](docs/spec/files.md),
  [writing kits](docs/spec/kits.md), [agent tools and the command line](docs/spec/agent-tools.md)

## Install

Download `LeafWorks.zip` from the latest GitHub release, unzip it, and run `LeafWorks\LeafWorks.exe`; or run
`LeafWorks-Setup-<version>.exe`; or install it with BaseWorks. `LeafWorks.zip.sha256` beside it holds the zip's
SHA-256 (`Get-FileHash LeafWorks.zip` in PowerShell shows the same value). The build isn't code-signed, so Windows
SmartScreen may say "Windows protected your PC": choose **More info**, then **Run anyway**.

Documents are ordinary Markdown files. Packages (a document with its figures and review notes) are `.leafworks` files;
`.press` packages from before the rename still open. Links that open a document at a paragraph start with
`leafworks://`.

## Develop

Needs Node 24.

```
npm ci
npm run dev          # the app with hot reload
npm test             # unit tests (Vitest)
npm run typecheck
npm run build && npx playwright test   # end-to-end tests; on Linux: xvfb-run -a npx playwright test
npm run dist:win     # Windows installer and zip in dist/
npm run icon         # re-render build/icon.png and build/icon.ico from build/icon.svg
```

| Folder | What |
|---|---|
| `src/main/` | Electron's main process: windows, files, packages, the command line and the agent server |
| `src/preload/` | `window.press`, the window's only way to reach the main process |
| `src/renderer/` | The interface (React): the Library, Write, Review, Proof and PDF pages |
| `src/shared/` | Code both sides use: the TG Markdown model, preflight, styles, kits, PDF tools |
| `src/agent-shim/` | The stdio bridge AI apps run as `LeafWorks.exe mcp` |
| `resources/` | Styles, templates, the example kit, fonts and the sample guide |
| `tests/unit/`, `tests/e2e/` | Vitest and Playwright tests |
