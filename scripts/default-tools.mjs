// `npm run tools`: writes resources/mcp/agent-tools.default.json, the tool list BaseWorks' connector answers from
// before Press has ever run. It has the same content as the agent-tools.json the running app keeps (name, version,
// instructions, tools), made from src/shared/agent/tools.ts and the version in package.json.
//
// Usage: node scripts/default-tools.mjs [output file]
import { build } from 'esbuild'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** The shipped file's name; the live one is agent-tools.json in userData. */
export const DEFAULT_TOOLS_FILE = 'agent-tools.default.json'

/** The tool file for `version`, from the current src/shared/agent/tools.ts (bundled and loaded in this process). */
export async function toolFileFromSource(version, rootDir = root) {
  const { outputFiles } = await build({
    entryPoints: [path.join(rootDir, 'src', 'shared', 'agent', 'tools.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    logLevel: 'silent'
  })
  const tools = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)
  return tools.toolFile(version)
}

/** Writes the tool file to `out` (2-space JSON and a final newline) and returns what it wrote. */
export async function writeDefaultTools(out, rootDir = root) {
  const { version } = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8'))
  const file = await toolFileFromSource(version, rootDir)
  mkdirSync(path.dirname(out), { recursive: true })
  writeFileSync(out, JSON.stringify(file, null, 2) + '\n')
  return file
}

async function main() {
  const out = path.resolve(process.argv[2] ?? path.join(root, 'resources', 'mcp', DEFAULT_TOOLS_FILE))
  const file = await writeDefaultTools(out)
  console.log(`Wrote ${out} (${file.tools.length} tools, version ${file.version}).`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`Couldn't write the default tool list: ${e instanceof Error ? e.message : e}`)
    process.exit(1)
  })
}
