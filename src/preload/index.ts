// The helpers follow RoadWorks src/preload/index.ts (2.1.0).
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { PressApi } from '@shared/api'

const inv =
  (ch: string) =>
  (...args: unknown[]): Promise<any> =>
    ipcRenderer.invoke(ch, ...args)

function listen<A extends unknown[]>(ch: string, cb: (...args: A) => void): () => void {
  const fn = (_e: Electron.IpcRendererEvent, ...args: unknown[]): void => cb(...(args as A))
  ipcRenderer.on(ch, fn)
  return () => ipcRenderer.removeListener(ch, fn)
}

const api: PressApi = {
  works: {
    openApp: inv('works:open-app'),
    apps: inv('works:apps')
  },
  app: {
    info: inv('press:app.info'),
    onOpenFiles: (cb) => listen('press:app.openFiles', cb),
    startFiles: inv('press:app.startFiles'),
    general: inv('press:app.general'),
    openWorkFolder: inv('press:app.openWorkFolder'),
    sampleGuide: inv('press:app.sampleGuide'),
    onCloseRequested: (cb) => listen('press:app.closeRequested', cb),
    allowClose: inv('press:app.allowClose'),
    setTitle: inv('press:app.setTitle')
  },
  files: {
    pickOpen: inv('press:files.pickOpen'),
    pickSave: inv('press:files.pickSave'),
    read: inv('press:files.read'),
    save: inv('press:files.save'),
    readBytes: inv('press:files.readBytes'),
    exportWordPdf: inv('press:word.exportPdf'),
    printWord: inv('press:word.print'),
    wordPageMap: inv('press:word.pageMap'),
    saveBytes: inv('press:files.saveBytes'),
    exists: inv('press:files.exists'),
    watch: inv('press:files.watch'),
    unwatch: inv('press:files.unwatch'),
    onChanged: (cb) => listen('press:files.changed', cb),
    addRecent: inv('press:files.addRecent'),
    importFigure: inv('press:files.importFigure'),
    showInFolder: inv('press:files.showInFolder'),
    figures: inv('press:files.figures'),
    pathFor: (file: File) => {
      try {
        return webUtils.getPathForFile(file)
      } catch {
        return ''
      }
    }
  },
  agent: {
    status: inv('press:agent.status'),
    onCall: (cb) => listen('press:agent.call', cb),
    reply: (id, result) => ipcRenderer.send('press:agent.result', id, result),
    ready: () => ipcRenderer.send('press:agent.ready'),
    onActivity: (cb) => listen('press:agent.activity', cb),
    onRun: (cb) => listen('press:agent.run', cb),
    run: inv('press:agent.run'),
    stop: inv('press:agent.stop'),
    runners: inv('press:agent.runners'),
    openSuite: inv('press:agent.openSuite'),
    setKey: inv('press:agent.setKey'),
    hasKey: inv('press:agent.hasKey')
  },
  review: {
    suggestions: inv('press:review.suggestions'),
    decide: inv('press:review.decide'),
    change: inv('press:review.change'),
    onChanged: (cb) => listen('press:review.changed', cb),
    read: inv('press:review.read'),
    writeThreads: inv('press:review.writeThreads'),
    addSuggestions: inv('press:review.addSuggestions'),
    gitHead: inv('press:review.gitHead'),
    pickDoc: inv('press:review.pickDoc')
  },
  history: {
    list: inv('press:history.list'),
    read: inv('press:history.read'),
    snapshot: inv('press:history.snapshot'),
    keepBytes: inv('press:history.keepBytes'),
    readBytes: inv('press:history.readBytes')
  },
  export: {
    pdf: inv('press:export.pdf'),
    cancel: inv('press:export.cancel')
  },
  recovery: {
    dirty: inv('press:recovery.dirty'),
    clean: inv('press:recovery.clean'),
    list: inv('press:recovery.list'),
    take: inv('press:recovery.take'),
    discard: inv('press:recovery.discard')
  },
  spelling: {
    onHit: (cb) => listen('press:spelling.hit', cb),
    add: inv('press:spelling.add'),
    paste: inv('press:spelling.paste')
  },
  pdf: {
    read: inv('press:pdf.read'),
    save: inv('press:pdf.save'),
    pick: inv('press:pdf.pick'),
    pickSave: inv('press:pdf.pickSave'),
    pickFolder: inv('press:pdf.pickFolder'),
    writeFiles: inv('press:pdf.writeFiles'),
    clipboardImage: inv('press:pdf.clipboardImage'),
    copyText: inv('press:pdf.copyText'),
    rememberPage: inv('press:pdf.rememberPage'),
    print: inv('press:pdf.print'),
    checkSignatures: inv('press:pdf.checkSignatures'),
    listPdfs: inv('press:pdf.listPdfs'),
    saveDataFile: inv('press:pdf.saveDataFile')
  },
  test: {
    queuePick: inv('press:test.queuePick'),
    lastPrint: inv('press:test.lastPrint'),
    lastCopied: inv('press:test.lastCopied'),
    lastWordPrint: inv('press:test.lastWordPrint')
  },
  signatures: {
    list: inv('press:signatures.list'),
    save: inv('press:signatures.save'),
    remove: inv('press:signatures.remove')
  },
  settings: {
    get: inv('press:settings.get'),
    set: inv('press:settings.set')
  },
  theme: {
    importFile: inv('press:theme.import'),
    exportFile: inv('press:theme.export')
  },
  templates: {
    list: inv('press:templates.list'),
    read: inv('press:templates.read'),
    save: inv('press:templates.save'),
    copyFiles: inv('press:templates.copyFiles')
  },
  styles: {
    list: inv('press:styles.list'),
    duplicate: inv('press:styles.duplicate')
  },
  fonts: {
    faces: inv('press:fonts.faces'),
    read: inv('press:fonts.read')
  },
  kits: {
    list: inv('press:kits.list')
  },
  packages: {
    export: inv('press:packages.export'),
    pick: inv('press:packages.pick'),
    inspect: inv('press:packages.inspect'),
    import: inv('press:packages.import')
  },
  suite: {
    ready: inv('press:suite.ready'),
    onPayload: (cb) => listen('press:suite.payload', cb),
    onRefused: (cb) => listen('press:suite.refused', cb),
    member: inv('press:suite.member'),
    addFigure: inv('press:suite.addFigure'),
    figureSources: inv('press:suite.figureSources'),
    requestRender: inv('press:suite.requestRender'),
    notified: inv('press:suite.notified')
  }
}

contextBridge.exposeInMainWorld('press', api)
