// @vitest-environment jsdom
// A Word document's headings (word/toc.ts wordHeadings): the Outline pane's rows (pages/write/WordOutline.tsx) and
// get_outline's headings (word/agentTools.ts) come from the same rule, so they list the same headings.
import { describe, expect, it } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { blankDocx } from '@renderer/word/template'
import { runWordTool } from '@renderer/word/agentTools'
import { disposeWordSession, openDetachedWord } from '@renderer/store/words'
import { shownRows, wordOutlineRows } from '@renderer/pages/write/WordOutline'

const run = (text: string): string => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`
const p = (text: string, pPr = ''): string => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${run(text)}</w:p>`
const styled = (text: string, style: string): string => p(text, `<w:pStyle w:val="${style}"/>`)

/** A table of contents field whose entries are styled as headings would be, to show they are left out. */
const TOC =
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run('Situation 1')}</w:p>` +
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run('Mission 2')}<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`

const BODY =
  TOC +
  styled('Situation', 'Heading1') +
  // An outline level set on the paragraph itself.
  p('Enemy forces', '<w:outlineLvl w:val="1"/>') +
  p('The enemy holds the ridge.') +
  // A heading inside a table.
  `<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>${styled('Friendly forces', 'Heading2')}</w:tc></w:tr></w:tbl>` +
  // A heading inside a content control.
  `<w:sdt><w:sdtPr/><w:sdtContent>${styled('Attachments', 'Heading3')}</w:sdtContent></w:sdt>` +
  // Outline levels from a style, and from the style it is based on.
  styled('Coordination', 'BriefHead') +
  styled('Timings', 'BriefSub') +
  styled('Mission', 'Heading1') +
  p('Secure the bridge by noon.')

const STYLES =
  '<w:style w:type="paragraph" w:styleId="BriefHead"><w:name w:val="Brief head"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="BriefSub"><w:name w:val="Brief sub"/><w:basedOn w:val="BriefHead"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>'

function docx(): Uint8Array {
  const files = unzipSync(blankDocx())
  files['word/document.xml'] = strToU8(strFromU8(files['word/document.xml']).replace(/<w:body>[\s\S]*?<w:sectPr/, `<w:body>${BODY}<w:sectPr`))
  files['word/styles.xml'] = strToU8(strFromU8(files['word/styles.xml']).replace('</w:styles>', `${STYLES}</w:styles>`))
  return zipSync(files)
}

const EXPECTED = [
  { level: 1, text: 'Situation' },
  { level: 2, text: 'Enemy forces' },
  { level: 2, text: 'Friendly forces' },
  { level: 3, text: 'Attachments' },
  { level: 1, text: 'Coordination' },
  { level: 2, text: 'Timings' },
  { level: 1, text: 'Mission' }
]

describe('Word headings', () => {
  it('the Outline pane and get_outline list the same headings: outline levels, tables and content controls, not the TOC', async () => {
    const s = openDetachedWord(docx(), null)
    const rows = wordOutlineRows(s)
    expect(rows.map((r) => ({ level: r.level, text: r.text }))).toEqual(EXPECTED)
    const out = (await runWordTool(s, { tool: 'get_outline', args: {}, gate: 'run', author: 'Claude' })).result as { headings: { id: string; level: number; text: string }[] }
    expect(out.headings.map((h) => ({ level: h.level, text: h.text }))).toEqual(rows.map((r) => ({ level: r.level, text: r.text })))
    // Headings inside a table or a content control are named by the block that holds them.
    expect(out.headings.map((h) => h.id)).toEqual(['w3', 'w4', 'w6', 'w7', 'w8', 'w9', 'w10'])
    disposeWordSession(s)
  })

  it('folds a heading down to the next heading at its level or above', () => {
    const s = openDetachedWord(docx(), null)
    const rows = wordOutlineRows(s)
    expect(rows.map((r) => r.kids)).toEqual([true, false, true, false, true, false, false])
    const text = (folded: string[]): string[] => shownRows(rows, folded).map((r) => r.text)
    expect(text([rows[0].key])).toEqual(['Situation', 'Coordination', 'Timings', 'Mission'])
    expect(text([rows[2].key])).toEqual(['Situation', 'Enemy forces', 'Friendly forces', 'Coordination', 'Timings', 'Mission'])
    // A fold inside a folded heading stays as it was when the outer one opens.
    expect(text([rows[0].key, rows[2].key])).toEqual(['Situation', 'Coordination', 'Timings', 'Mission'])
    disposeWordSession(s)
  })
})
