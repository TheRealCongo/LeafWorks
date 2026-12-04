// Read aloud (Acrobat's Read Out Loud): the words of this page, or from here to the end, in one of Windows' own voices
// through the browser's speech engine. Nothing goes online. The viewer follows the page being read. A test run speaks
// nothing: it keeps what it would have said, for the test to read.
import { appInfo } from '../../appInfo'
import { notify } from '../../store/notices'
import type { PdfDoc } from '../../store/pdfs'
import { useBridge } from './viewerBridge'
import { speechChunks } from '@shared/speech'

let session = 0
let reading: string | null = null
/** What a test run would have said, a page at a time. */
export const spoken: { page: number; text: string }[] = []

/** The words of a page, with line ends as spaces. */
async function pageWords(docId: string, page: number): Promise<string | null> {
  const b = useBridge.getState().current
  if (!b || b.id !== docId || page > b.doc.numPages) return null
  const content = await (await b.doc.getPage(page)).getTextContent()
  return (content.items as { str?: string; hasEOL?: boolean }[])
    .map((i) => (i.str ?? '') + (i.hasEOL ? ' ' : ''))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
}

function say(chunks: string[], id: number): Promise<void> {
  return new Promise((resolve) => {
    if (!chunks.length) return resolve()
    chunks.forEach((c, i) => {
      const u = new SpeechSynthesisUtterance(c)
      if (i === chunks.length - 1) {
        u.onend = () => resolve()
        u.onerror = () => resolve()
      }
      if (id === session) speechSynthesis.speak(u)
    })
  })
}

export function isReading(): string | null {
  return reading
}

export function stopReading(): void {
  session++
  reading = null
  if (!appInfo().test && typeof speechSynthesis !== 'undefined') speechSynthesis.cancel()
}

/** Reads the current page aloud, or every page from it to the end. */
export async function readAloud(d: PdfDoc, toEnd: boolean): Promise<void> {
  stopReading()
  const id = session
  reading = d.id
  const test = appInfo().test
  if (!test && typeof speechSynthesis === 'undefined') {
    notify('warn', "This PC has no speech voice LeafWorks can use, so it can't read aloud.")
    reading = null
    return
  }
  let said = 0
  for (let page = d.page; page <= (toEnd ? d.pages : d.page) && id === session; page++) {
    const text = await pageWords(d.id, page)
    if (text === null) break
    if (!text) continue
    const b = useBridge.getState().current
    if (b && b.id === d.id && b.viewer.currentPageNumber !== page) b.viewer.currentPageNumber = page
    said++
    if (test) spoken.push({ page, text })
    else await say(speechChunks(text), id)
  }
  if (id === session) {
    reading = null
    if (!said) notify('info', toEnd ? 'There are no words to read from this page to the end. A scanned page has none until it is made searchable.' : 'This page has no words to read. A scanned page has none until it is made searchable.')
  }
}
