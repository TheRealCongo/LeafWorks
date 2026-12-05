import path from 'path'
import { describe, expect, it } from 'vitest'
import { launchRequests, OpenInbox } from '../../../src/main/openFiles'

const win = path.win32

describe('launchRequests', () => {
  it('takes .md, .pdf, .leafworks and old .press files, made absolute against the working folder', () => {
    expect(launchRequests(['C:\\Apps\\LeafWorks.exe', 'guide.md', 'D:\\Docs\\scan.PDF', '.\\pack.press', 'new.leafworks'], 'C:\\Work', win)).toEqual([
      { path: 'C:\\Work\\guide.md' },
      { path: 'D:\\Docs\\scan.PDF' },
      { path: 'C:\\Work\\pack.press' },
      { path: 'C:\\Work\\new.leafworks' }
    ])
  })

  it('takes Word documents (.docx in any case) from Open with, made absolute and kept in order', () => {
    expect(launchRequests(['C:\\Apps\\LeafWorks.exe', 'Brief.docx', 'D:\\Docs\\Plan.DOCX', 'notes.md', '..\\Old\\Letter.Docx'], 'C:\\Work\\Now', win)).toEqual([
      { path: 'C:\\Work\\Now\\Brief.docx' },
      { path: 'D:\\Docs\\Plan.DOCX' },
      { path: 'C:\\Work\\Now\\notes.md' },
      { path: 'C:\\Work\\Old\\Letter.Docx' }
    ])
    // Older Word files and lookalikes are still left out.
    expect(launchRequests(['x.exe', 'old.doc', 'macro.docm', 'brief.docx.exe'], 'C:\\W', win)).toEqual([])
  })

  it('skips the program itself, switches and other files', () => {
    expect(launchRequests(['C:\\Apps\\LeafWorks.exe', '--user-data-dir=C:\\ud', '--inspect=0', 'notes.txt', 'run.md.exe'], 'C:\\Work', win)).toEqual([])
    // argv[0] is the program even when it is named like a document.
    expect(launchRequests(['C:\\Apps\\odd.md'], 'C:\\Work', win)).toEqual([])
  })

  it('reads a leafworks:// link with its label, among files, in order', () => {
    const link = 'leafworks://open?path=C%3A%5CDocs%5CGuide.md&at=1-5'
    expect(launchRequests(['x.exe', 'a.md', link, 'b.pdf'], 'C:\\W', win)).toEqual([
      { path: 'C:\\W\\a.md' },
      { path: 'C:\\Docs\\Guide.md', at: '1-5' },
      { path: 'C:\\W\\b.pdf' }
    ])
  })

  it('drops a leafworks:// link it cannot use', () => {
    expect(launchRequests(['x.exe', 'leafworks://open?path=%5C%5Cserver%5Cshare%5Ca.md', 'leafworks://nothing', 'leafworks://open?path=C%3A%5Ca.exe'], 'C:\\W', win)).toEqual([])
  })
})

describe('OpenInbox', () => {
  it('holds requests until the interface asks, then hands them over once', () => {
    const sent: unknown[] = []
    const inbox = new OpenInbox((r) => (sent.push(r), true))
    inbox.push([{ path: 'a.md' }])
    inbox.push([{ path: 'b.md', at: '1-1' }])
    expect(sent).toEqual([])
    expect(inbox.take()).toEqual([{ path: 'a.md' }, { path: 'b.md', at: '1-1' }])
    expect(inbox.take()).toEqual([])
  })

  it('then delivers requests as they arrive', () => {
    const sent: unknown[] = []
    const inbox = new OpenInbox((r) => (sent.push(r), true))
    inbox.take()
    inbox.push([{ path: 'c.md' }])
    inbox.push([])
    expect(sent).toEqual([[{ path: 'c.md' }]])
  })

  it('keeps a request the window could not take, for the next ask', () => {
    let up = false
    const sent: unknown[] = []
    const inbox = new OpenInbox((r) => (up ? (sent.push(r), true) : false))
    inbox.take()
    inbox.push([{ path: 'd.md' }])
    expect(sent).toEqual([])
    up = true
    expect(inbox.take()).toEqual([{ path: 'd.md' }])
  })
})
