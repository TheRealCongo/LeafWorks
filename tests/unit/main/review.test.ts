import { execFileSync } from 'child_process'
import { promises as fsp } from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { mergeChanges, parseSidecar, type Author, type Sidecar, type Suggestion, type Thread } from '@shared/review/sidecar'
import { gitHeadText } from '../../../src/main/git'
import { SidecarStore } from '../../../src/main/review'
import { recordFigureSource, readFigureSources } from '../../../src/main/suite/figureSource'
import { tmpRoot } from './tmp'

const ana: Author = { id: 'u2', name: 'Ana', color: '#4ea3f2', kind: 'person' }
const claude: Author = { id: 'agent:claude', name: 'Claude Code', color: '#d97757', kind: 'agent' }
const thread = (id = 't_1', text = 'Check this'): Thread => ({
  id,
  anchor: { quote: 'the words', prefix: 'See ', suffix: ' here', label: '1-1' },
  comments: [{ id: `c_${id}`, author: ana, text, createdAt: '2026-10-18T10:00:00.000Z', mentions: [] }]
})
const suggestion = (id = 's_1'): Suggestion => ({
  id,
  author: claude,
  kind: 'replace',
  anchor: { quote: 'the words', prefix: 'See ', suffix: ' here', label: '1-1' },
  markdown: 'other words',
  createdAt: '2026-10-18T10:05:00.000Z',
  status: 'open'
})

async function doc(): Promise<{ md: string; sidecar: string }> {
  const dir = tmpRoot()
  const md = path.join(dir, 'Order.md')
  await fsp.writeFile(md, '---\ntitle: x\n---\n')
  return { md, sidecar: path.join(dir, 'Order.press.json') }
}
const exists = (p: string): Promise<boolean> => fsp.access(p).then(() => true, () => false)
/** What the window does with its threads: replace only those. */
const writeThreads = (store: SidecarStore, md: string, threads: Thread[]): Promise<Sidecar> => store.update(md, (s) => ({ ...s, threads }))

describe('the sidecar on disk, one writer', () => {
  it('has nothing to read when there is no file, and writes nothing for nothing', async () => {
    const d = await doc()
    const store = new SidecarStore()
    expect(await store.review(d.md)).toEqual({ threads: [], suggestions: [], warnings: [] })
    await writeThreads(store, d.md, [])
    expect(await exists(d.sidecar)).toBe(false)
  })

  it('writes threads and reads them back with no warnings; the file is readable in a diff', async () => {
    const d = await doc()
    const told: string[] = []
    const store = new SidecarStore((p) => told.push(p))
    await writeThreads(store, d.md, [thread()])
    const text = await fsp.readFile(d.sidecar, 'utf8')
    expect(text.endsWith('}\n')).toBe(true)
    expect(text).toContain('\n  "threads": [\n    {\n      "id": "t_1"')
    expect(parseSidecar(text).warnings).toEqual([])
    expect((await store.review(d.md)).threads).toEqual([thread()])
    // Writing the same thing again touches nothing, and nobody is told of a change.
    const mtime = (await fsp.stat(d.sidecar)).mtimeMs
    await writeThreads(store, d.md, [thread()])
    expect((await fsp.stat(d.sidecar)).mtimeMs).toBe(mtime)
    expect(told).toEqual([d.md])
  })

  it('deletes the file when the last thread goes', async () => {
    const d = await doc()
    const store = new SidecarStore()
    await writeThreads(store, d.md, [thread()])
    await writeThreads(store, d.md, [])
    expect(await exists(d.sidecar)).toBe(false)
    expect(await exists(`${d.sidecar}.tmp`)).toBe(false)
  })

  it('a thread write replaces only the threads: suggestions, figures, alt text, export settings and later fields stay', async () => {
    const d = await doc()
    const unreadableFigure = { app: 'unknown-app', note: 'kept as written' }
    const raw = {
      format: 'press-sidecar',
      version: 1,
      threads: [],
      suggestions: [suggestion()],
      figures: { 'figures/a.png': { app: 'planner', board: 'b', frame: 'f' }, 'figures/b.png': unreadableFigure },
      alt: { 'figures/a.png': 'A route' },
      export: { style: 'opord', later: 1 },
      later: { kept: true }
    }
    await fsp.writeFile(d.sidecar, JSON.stringify(raw, null, 2) + '\n')
    const store = new SidecarStore()
    await writeThreads(store, d.md, [thread()])
    const out = JSON.parse(await fsp.readFile(d.sidecar, 'utf8'))
    expect(Object.keys(out)).toEqual(['format', 'version', 'threads', 'suggestions', 'figures', 'alt', 'export', 'later'])
    expect(out.threads).toHaveLength(1)
    expect(out.suggestions).toEqual([suggestion()])
    expect(out.figures).toEqual(raw.figures)
    expect(out.alt).toEqual(raw.alt)
    expect(out.export).toEqual(raw.export)
    expect(out.later).toEqual({ kept: true })
    // Without threads the file stays, for everything else in it.
    await writeThreads(store, d.md, [])
    expect(JSON.parse(await fsp.readFile(d.sidecar, 'utf8')).figures).toEqual(raw.figures)
  })

  it('an agent suggestion written while a thread write is queued survives both writes', async () => {
    const d = await doc()
    const store = new SidecarStore()
    // The window's two thread writes bracket the agent's change; none of the three starts before the one ahead is done.
    const first = writeThreads(store, d.md, [thread('t_1')])
    const agent = store.update(d.md, (s) => ({ ...s, suggestions: [...s.suggestions, suggestion('s_agent')] }))
    const second = writeThreads(store, d.md, [thread('t_1'), thread('t_2')])
    await Promise.all([first, agent, second])
    const got = await store.review(d.md)
    expect(got.threads.map((t) => t.id)).toEqual(['t_1', 't_2'])
    expect(got.suggestions.map((s) => s.id)).toEqual(['s_agent'])
  })

  it('an agent that read the sidecar before a thread write was queued does not undo that write', async () => {
    const d = await doc()
    const store = new SidecarStore()
    const before = await store.read(d.md)
    const queued = writeThreads(store, d.md, [thread('t_window')])
    const agent = store.update(d.md, (cur) => mergeChanges(before, { ...before, suggestions: [suggestion('s_agent')] }, cur))
    await Promise.all([queued, agent])
    const got = await store.review(d.md)
    expect(got.threads.map((t) => t.id)).toEqual(['t_window'])
    expect(got.suggestions.map((s) => s.id)).toEqual(['s_agent'])
  })

  it('adds suggestions made in the window and keeps a thread, a decision and an agent suggestion written meanwhile', async () => {
    const d = await doc()
    const store = new SidecarStore()
    await store.update(d.md, (s) => ({ ...s, suggestions: [suggestion('s_old')] }))
    const queued = writeThreads(store, d.md, [thread('t_1')])
    const decided = store.update(d.md, (s) => ({ ...s, suggestions: s.suggestions.map((x) => ({ ...x, status: 'rejected' as const })) }))
    const added = store.addSuggestions(d.md, [suggestion('s_a'), suggestion('s_b')])
    const agent = store.update(d.md, (s) => ({ ...s, suggestions: [...s.suggestions, suggestion('s_agent')] }))
    await Promise.all([queued, decided, added, agent])
    const got = await store.review(d.md)
    expect(got.threads.map((t) => t.id)).toEqual(['t_1'])
    expect(got.suggestions.map((s) => [s.id, s.status])).toEqual([['s_old', 'rejected'], ['s_a', 'open'], ['s_b', 'open'], ['s_agent', 'open']])
    expect((await added).map((s) => s.id)).toEqual(['s_old', 's_a', 's_b'])
  })

  it('adding suggestions twice with the same ids adds them once, and a list that is not whole suggestions writes nothing', async () => {
    const d = await doc()
    const store = new SidecarStore()
    await store.addSuggestions(d.md, [suggestion('s_a')])
    await store.addSuggestions(d.md, [suggestion('s_a')])
    expect((await store.review(d.md)).suggestions.map((s) => s.id)).toEqual(['s_a'])
    await expect(store.addSuggestions(d.md, [{ id: 's_bad' }])).rejects.toThrow(/incomplete, so nothing was saved/)
    await expect(store.addSuggestions(d.md, 'x')).rejects.toThrow(/incomplete, so nothing was saved/)
    expect((await store.review(d.md)).suggestions.map((s) => s.id)).toEqual(['s_a'])
  })

  it('shares the file with the figure recorder: neither loses what the other wrote', async () => {
    const d = await doc()
    const store = new SidecarStore()
    const planner = { app: 'planner' as const, board: 'b1', frame: 'f1' }
    await recordFigureSource(store, d.md, 'figures/a.png', planner)
    await writeThreads(store, d.md, [thread()])
    expect(await readFigureSources(store, d.md)).toEqual({ 'figures/a.png': planner })
    await recordFigureSource(store, d.md, 'figures/b.png', planner)
    expect((await store.review(d.md)).threads).toHaveLength(1)
    // Without threads the file stays, for the figure sources.
    await writeThreads(store, d.md, [])
    expect(await readFigureSources(store, d.md)).toEqual({ 'figures/a.png': planner, 'figures/b.png': planner })
  })

  it('leaves a file that is not valid JSON alone and says so, for every writer', async () => {
    const d = await doc()
    const store = new SidecarStore()
    await fsp.writeFile(d.sidecar, '{ "threads": [ oops')
    await expect(writeThreads(store, d.md, [thread()])).rejects.toThrow(/isn't valid JSON, so LeafWorks left it alone/)
    await expect(store.update(d.md, (s) => ({ ...s, suggestions: [suggestion()] }))).rejects.toThrow(/Order\.press\.json/)
    expect(await fsp.readFile(d.sidecar, 'utf8')).toBe('{ "threads": [ oops')
    await fsp.writeFile(d.sidecar, '[1, 2]')
    await expect(writeThreads(store, d.md, [thread()])).rejects.toThrow(/isn't a JSON object/)
    expect(await fsp.readFile(d.sidecar, 'utf8')).toBe('[1, 2]')
    // A failed write does not block the next one.
    await fsp.writeFile(d.sidecar, '{}')
    await writeThreads(store, d.md, [thread()])
    expect((await store.review(d.md)).threads).toHaveLength(1)
  })

  it('reads a sidecar whose entries are partly bad, with a warning for each skipped one', async () => {
    const d = await doc()
    await fsp.writeFile(d.sidecar, JSON.stringify({ format: 'press-sidecar', version: 1, threads: [thread(), { nope: true }], suggestions: [], figures: {} }))
    const r = await new SidecarStore().review(d.md)
    expect(r.threads).toHaveLength(1)
    expect(r.warnings).toEqual(['A thread in the review file could not be read and was skipped.'])
  })

  it('a read waits for the writes queued before it', async () => {
    const d = await doc()
    const store = new SidecarStore()
    void writeThreads(store, d.md, [thread('t_1')])
    expect((await store.review(d.md)).threads.map((t) => t.id)).toEqual(['t_1'])
  })
})

describe('git HEAD', () => {
  const git = (dir: string, ...args: string[]): void => void execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: dir, windowsHide: true })

  it('gives the file as committed, not as it is on disk now', async () => {
    const dir = tmpRoot()
    git(dir, 'init', '-q')
    const file = path.join(dir, 'Guide.md')
    await fsp.writeFile(file, 'committed text\n')
    git(dir, 'add', 'Guide.md')
    git(dir, 'commit', '-q', '-m', 'first')
    await fsp.writeFile(file, 'changed after\n')
    expect(await gitHeadText(file)).toBe('committed text\n')
  })

  it('reaches a file in a folder below the repository', async () => {
    const dir = tmpRoot()
    git(dir, 'init', '-q')
    await fsp.mkdir(path.join(dir, 'docs'))
    const file = path.join(dir, 'docs', 'Plan.md')
    await fsp.writeFile(file, 'in a folder\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'first')
    expect(await gitHeadText(file)).toBe('in a folder\n')
  })

  it('is null for a file that was never committed, one outside a repository, and when git is missing', async () => {
    const dir = tmpRoot()
    git(dir, 'init', '-q')
    const file = path.join(dir, 'New.md')
    await fsp.writeFile(file, 'x\n')
    expect(await gitHeadText(file)).toBeNull()
    expect(await gitHeadText(path.join(dir, 'gone.md'))).toBeNull()
    // No repository above: the OS temp folder's own tree is not one.
    const lone = tmpRoot()
    const loneFile = path.join(lone, 'Lone.md')
    await fsp.writeFile(loneFile, 'x\n')
    expect(await gitHeadText(loneFile, async () => { throw Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }) })).toBeNull()
  })

  it('asks git for the file by its name from the file\'s own folder', async () => {
    const calls: { args: string[]; cwd: string }[] = []
    // Built with the platform's separator, so the check means the same on the Linux CI runner.
    const text = await gitHeadText(path.join('C:', 'Docs', 'Plans', 'Order.md'), async (args, cwd) => (calls.push({ args, cwd }), Buffer.from('from git')))
    expect(text).toBe('from git')
    expect(calls).toEqual([{ args: ['show', 'HEAD:./Order.md'], cwd: path.join('C:', 'Docs', 'Plans') }])
  })
})
