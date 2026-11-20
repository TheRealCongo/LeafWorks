// Where an imported package goes when no folder was picked: the work folder (BaseWorks', a test run's own, else
// Documents\LeafWorks), never the real Documents folder in a test run.
import { mkdirSync, writeFileSync } from 'fs'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpRoot } from './tmp'

const fake = vi.hoisted(() => ({ documents: '', userData: '', handlers: new Map<string, (...a: any[]) => unknown>() }))

vi.mock('electron', () => ({
  app: { getPath: (name: string) => (name === 'documents' ? fake.documents : fake.userData), getVersion: () => '0.0.0' },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: {},
  shell: {}
}))
vi.mock('../../../src/main/ipc', () => ({ handle: (channel: string, fn: (...a: any[]) => unknown) => fake.handlers.set(channel, fn) }))

import { writePackage } from '../../../src/main/packages'
import { registerPackagesIpc } from '../../../src/main/packagesIpc'
import { SidecarStore } from '../../../src/main/review'

const saved = { ...process.env }
beforeEach(() => {
  const root = tmpRoot()
  fake.documents = path.join(root, 'Documents')
  fake.userData = path.join(root, 'userData')
  mkdirSync(fake.documents, { recursive: true })
  mkdirSync(fake.userData, { recursive: true })
  fake.handlers.clear()
  process.env['PRESS_TEST'] = '1'
  delete process.env['PRESS_WORK_FOLDER']
  // No BaseWorks file: the one beside the test runner's program is not read.
  process.env['PRESS_SUITE_SETTINGS'] = path.join(root, 'no-suite.json')
  registerPackagesIpc(() => null, new SidecarStore())
})
afterEach(() => {
  process.env = { ...saved }
})

async function aPackage(): Promise<string> {
  const dir = path.join(path.dirname(fake.userData), 'src')
  mkdirSync(dir, { recursive: true })
  const doc = path.join(dir, 'Order.md')
  writeFileSync(doc, '---\ntitle: Order\n---\n\n# Chapter 1 - Order\n\n1-1. Hello.\n')
  const out = path.join(dir, 'Order.leafworks')
  await writePackage({ docPath: doc, leaveOutReview: false, createdBy: '', app: '0.0.0' }, out)
  return out
}

const inspect = (file: string, folder?: string): Promise<{ folder: string }> => fake.handlers.get('press:packages.inspect')!(file, folder) as Promise<{ folder: string }>

describe('the default folder for an imported package', () => {
  it("is inside the test run's work folder, not in Documents", async () => {
    const info = await inspect(await aPackage())
    expect(info.folder).toBe(path.join(fake.userData, 'work', 'Order'))
    expect(info.folder.startsWith(fake.documents)).toBe(false)
  })

  it('is PRESS_WORK_FOLDER when a test run names one', async () => {
    const work = path.join(path.dirname(fake.userData), 'chosen work')
    process.env['PRESS_WORK_FOLDER'] = work
    expect((await inspect(await aPackage())).folder).toBe(path.join(work, 'Order'))
  })

  it("is BaseWorks' work folder (DataFolder) when BaseWorks installed LeafWorks", async () => {
    const data = path.join(path.dirname(fake.userData), 'Suite data')
    const file = path.join(path.dirname(fake.userData), 'suite.json')
    writeFileSync(file, JSON.stringify({ DataFolder: data }))
    process.env['PRESS_SUITE_SETTINGS'] = file
    expect((await inspect(await aPackage())).folder).toBe(path.join(data, 'Order'))
  })

  it('is the folder the person picked, when there is one', async () => {
    const picked = path.join(path.dirname(fake.userData), 'Picked')
    mkdirSync(picked, { recursive: true })
    expect((await inspect(await aPackage(), picked)).folder).toBe(path.join(picked, 'Order'))
  })
})
