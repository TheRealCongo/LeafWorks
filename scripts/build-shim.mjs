// `npm run shim`: bundles the stdio shim (src/agent-shim/press-mcp.ts) into resources/mcp/leafworks-mcp.cjs, which
// `LeafWorks.exe mcp` runs as Node. One file with no dependencies, as RoadWorks and VoxWorks do it.
import { build } from 'esbuild'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export async function buildShim(rootDir = root, outfile = path.join(rootDir, 'resources', 'mcp', 'leafworks-mcp.cjs')) {
  await build({
    entryPoints: [path.join(rootDir, 'src', 'agent-shim', 'press-mcp.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile,
    logLevel: 'warning'
  })
  return outfile
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildShim()
    .then((out) => console.log(`wrote ${path.relative(root, out)}`))
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e)
      process.exit(1)
    })
}
