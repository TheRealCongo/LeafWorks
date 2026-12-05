import path from 'path'
import { describe, expect, it } from 'vitest'
import { fileArgs } from '../../../src/main/args'
import { MIN_HEIGHT, MIN_WIDTH, initialBounds, type Rect } from '../../../src/main/windowState'

const PRIMARY: Rect = { x: 0, y: 0, width: 1920, height: 1040 }
const LEFT: Rect = { x: -1920, y: 0, width: 1920, height: 1040 }

describe('initialBounds', () => {
  it('opens at 1440 by 900 the first time, placed by Windows', () => {
    expect(initialBounds(null, [PRIMARY])).toEqual({ width: 1440, height: 900, maximized: false })
  })

  it('reopens where it was', () => {
    const saved = { x: 100, y: 50, width: 1300, height: 800, maximized: true }
    expect(initialBounds(saved, [PRIMARY])).toEqual(saved)
    expect(initialBounds({ ...saved, x: -1800 }, [PRIMARY, LEFT])).toEqual({ ...saved, x: -1800 })
  })

  it('never opens smaller than the minimum', () => {
    expect(initialBounds({ x: 0, y: 0, width: 300, height: 200, maximized: false }, [PRIMARY])).toMatchObject({
      width: MIN_WIDTH,
      height: MIN_HEIGHT
    })
  })

  it('forgets a place that is no longer on any screen', () => {
    const saved = { x: -1800, y: 50, width: 1300, height: 800, maximized: false }
    expect(initialBounds(saved, [PRIMARY])).toEqual({ width: 1300, height: 800, maximized: false })
    expect(initialBounds({ ...saved, x: 1900 }, [PRIMARY])).not.toHaveProperty('x')
  })
})

describe('fileArgs', () => {
  it('takes the .md, .pdf and .press files and leaves the program and switches', () => {
    const argv = ['C:\\Program Files\\LeafWorks\\LeafWorks.exe', '--allow-file-access', 'Guide.md', 'notes.txt', 'D:\\PDFs\\Form.PDF', 'pack.press']
    expect(fileArgs(argv, 'C:\\Users\\Sam\\Documents', path.win32)).toEqual([
      'C:\\Users\\Sam\\Documents\\Guide.md',
      'D:\\PDFs\\Form.PDF',
      'C:\\Users\\Sam\\Documents\\pack.press'
    ])
  })

  it('takes .docx files in any case, in the order given', () => {
    const argv = ['C:\\Program Files\\LeafWorks\\LeafWorks.exe', 'Report.DOCX', '--flag', 'Guide.md', 'E:\\Letters\\Dear.docx', 'Draft.doc']
    expect(fileArgs(argv, 'C:\\Users\\Sam\\Documents', path.win32)).toEqual(['C:\\Users\\Sam\\Documents\\Report.DOCX', 'C:\\Users\\Sam\\Documents\\Guide.md', 'E:\\Letters\\Dear.docx'])
  })

  it('resolves relative and forward-slash paths on Windows', () => {
    expect(fileArgs(['LeafWorks.exe', '..\\Shared\\SOP.md', 'sub/Brief.md'], 'C:\\Users\\Sam\\Documents', path.win32)).toEqual([
      'C:\\Users\\Sam\\Shared\\SOP.md',
      'C:\\Users\\Sam\\Documents\\sub\\Brief.md'
    ])
  })

  it('works with POSIX paths too', () => {
    expect(fileArgs(['electron', '.', 'docs/a.md'], '/home/sam', path.posix)).toEqual(['/home/sam/docs/a.md'])
  })
})
