// Finds a command on PATH the way a shell would (PATHEXT on Windows), without starting it. For the Agent panel's
// Claude Code and Codex runners.
import { existsSync, statSync } from 'fs'
import path from 'path'

export function which(cmd: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const win = platform === 'win32'
  const sep = win ? ';' : ':'
  const dirs = (env[win ? 'Path' : 'PATH'] ?? env['PATH'] ?? env['Path'] ?? '').split(sep).filter(Boolean)
  const exts = win ? ['', ...(env['PATHEXT'] ?? '.EXE;.CMD;.BAT;.COM').toLowerCase().split(';').filter(Boolean)] : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir.replace(/^"|"$/g, ''), cmd + ext)
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
      } catch {
        /* unreadable entry */
      }
    }
  }
  return null
}
