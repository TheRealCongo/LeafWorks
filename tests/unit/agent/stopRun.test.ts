// Stop on a custom command ends the program the command line started, not only the shell that spawn() put in front of it.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import type { AgentRunEvent } from '@shared/api'
import { startRun, stopRun, type RunnerEnv } from '../../../src/main/agent/runners'

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function until(what: string, ok: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await sleep(50)
  }
}

describe('Stop on a custom command', () => {
  it('ends the program itself, and the run finishes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'press-stop-'))
    const pidFile = join(dir, 'pid.txt')
    const script = join(dir, 'wait.cjs')
    writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); console.log('started'); setTimeout(() => {}, 120000)\n`)
    const events: AgentRunEvent[] = []
    const env: RunnerEnv = {
      exe: '',
      mcpArgs: [],
      endpoint: () => ({ port: 1, token: 'test', pid: 1, version: 'test', launch: [] }),
      host: {} as RunnerEnv['host'],
      emit: (e) => events.push(e),
      endpointKey: async () => null
    }
    let pid = 0
    try {
      // `&&` keeps the shell in the way on every OS: it cannot hand the command over to the program and step aside.
      const run = startRun(
        {
          runId: 'stop-test',
          prompt: 'Wait.',
          runner: { kind: 'custom', endpoint: { api: 'openai', baseUrl: '', model: '', name: '' }, customCommand: `"${process.execPath}" "${script}" {mcp_config} && echo after` }
        },
        env
      )
      await until('the program to start', () => events.some((e) => e.kind === 'text' && e.text.includes('started')))
      pid = Number(readFileSync(pidFile, 'utf8'))
      expect(alive(pid)).toBe(true)

      stopRun('stop-test')
      // The run has to finish by itself: a program left running keeps the output pipe open and the run never ends.
      await Promise.race([run, sleep(15_000).then(() => Promise.reject(new Error('The run did not finish after Stop.')))])
      await until('the program to be gone', () => !alive(pid), 10_000)
      expect(events.at(-1)).toMatchObject({ kind: 'done', ok: false })
    } finally {
      if (pid && alive(pid)) process.kill(pid, 'SIGKILL')
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})
