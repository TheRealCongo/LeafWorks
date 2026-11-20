import path from 'path'
import { describe, expect, it } from 'vitest'
import { resolveWorkFolder } from '../../../src/main/workFolder'

const win = path.win32
const base = { documents: 'C:\\Users\\Sam\\Documents', userData: 'C:\\Temp\\ud' }

describe('resolveWorkFolder', () => {
  it('is DataFolder from BaseWorks file', () => {
    expect(resolveWorkFolder({ ...base, suite: { DataFolder: 'D:\\Suite\\LeafWorks' }, env: {} }, win)).toEqual({ path: 'D:\\Suite\\LeafWorks', source: 'suite' })
  })

  it('is Documents\\LeafWorks without the file (run from source, or installed by hand)', () => {
    expect(resolveWorkFolder({ ...base, suite: {}, env: {} }, win)).toEqual({ path: 'C:\\Users\\Sam\\Documents\\LeafWorks', source: 'default' })
  })

  it('ignores a DataFolder that is not an absolute path', () => {
    expect(resolveWorkFolder({ ...base, suite: { DataFolder: 'LeafWorks' }, env: {} }, win).source).toBe('default')
  })

  it('never uses the real Documents folder in a test run: PRESS_WORK_FOLDER, else BaseWorks file, else its own folder', () => {
    const env = { PRESS_TEST: '1' }
    expect(resolveWorkFolder({ ...base, suite: {}, env }, win)).toEqual({ path: 'C:\\Temp\\ud\\work', source: 'test' })
    expect(resolveWorkFolder({ ...base, suite: { DataFolder: 'D:\\Suite\\LeafWorks' }, env }, win)).toEqual({ path: 'D:\\Suite\\LeafWorks', source: 'suite' })
    expect(resolveWorkFolder({ ...base, suite: { DataFolder: 'D:\\Suite\\LeafWorks' }, env: { ...env, PRESS_WORK_FOLDER: 'E:\\t\\work' } }, win)).toEqual({ path: 'E:\\t\\work', source: 'test' })
    expect(resolveWorkFolder({ ...base, suite: {}, env: { ...env, PRESS_WORK_FOLDER: 'relative' } }, win).path).toBe('C:\\Temp\\ud\\work')
  })

  it('takes PRESS_WORK_FOLDER only in a test run', () => {
    expect(resolveWorkFolder({ ...base, suite: {}, env: { PRESS_WORK_FOLDER: 'E:\\t\\work' } }, win).source).toBe('default')
  })
})
