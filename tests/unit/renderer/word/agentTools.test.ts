// @vitest-environment jsdom
// AI agents' tools on a Word document (src/renderer/word/agentTools.ts): Markdown in and out, edits in Edit mode, tracked
// changes in Suggest mode, comments, and what the written .docx holds afterwards.
import { describe, expect, it } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { blankDocx } from '@renderer/word/template'
import { runWordTool, type WordToolCall } from '@renderer/word/agentTools'
import { changeRanges } from '@renderer/word/changes'
import { disposeWordSession, openDetachedWord, wordBytes, type WordSession } from '@renderer/store/words'

/** A blank document whose body is this XML. */
function docx(body: string): Uint8Array {
  const files = unzipSync(blankDocx())
  files['word/document.xml'] = strToU8(strFromU8(files['word/document.xml']).replace(/<w:body>[\s\S]*?<w:sectPr/, `<w:body>${body}<w:sectPr`))
  return zipSync(files)
}

const p = (text: string, style?: string): string => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
const BODY = p('Field orders', 'Title') + p('Situation', 'Heading1') + p('The convoy moves at dawn.') + p('Mission', 'Heading1') + p('Secure the bridge by noon.')

async function call(s: WordSession, tool: string, args: Record<string, unknown> = {}, gate: WordToolCall['gate'] = 'run'): Promise<unknown> {
  return (await runWordTool(s, { tool, args, gate, author: 'Claude' })).result
}

function reopen(s: WordSession): WordSession {
  const again = openDetachedWord(wordBytes(s), null)
  disposeWordSession(s)
  return again
}

describe('reading', () => {
  it('reads a Word document as Markdown with ids, an outline and find', async () => {
    const s = openDetachedWord(docx(BODY), null)
    expect(await call(s, 'read_document', { with_ids: true })).toBe(
      ['<!-- id: w1 -->\n<!-- style: Title -->\nField orders', '<!-- id: w2 -->\n# Situation', '<!-- id: w3 -->\nThe convoy moves at dawn.', '<!-- id: w4 -->\n# Mission', '<!-- id: w5 -->\nSecure the bridge by noon.'].join('\n\n')
    )
    expect(await call(s, 'get_outline')).toMatchObject({ kind: 'word', blocks: 5, headings: [{ id: 'w2', level: 1, text: 'Situation' }, { id: 'w4', level: 1, text: 'Mission' }], tables: 0 })
    expect(await call(s, 'find', { query: 'bridge' })).toEqual([{ id: 'w5', quote: 'bridge', snippet: 'Secure the bridge by noon.' }])
    expect(await call(s, 'read_document', { from: { heading: 'Mission' } })).toBe('# Mission\n\nSecure the bridge by noon.')
    await expect(call(s, 'preflight')).rejects.toThrow('TG documents')
    await expect(call(s, 'read_document', { from: { label: '1-1' } })).rejects.toThrow('Labels name places in TG documents')
    disposeWordSession(s)
  })
})

describe('Edit mode', () => {
  it('inserts headings, lists, a table and formatted words, and they are in the saved file', async () => {
    let s = openDetachedWord(docx(BODY), null)
    const r = (await call(s, 'insert_markdown', { at: { heading: 'Mission' }, where: 'before', markdown: '## Timing\n\n- Move at **0500**\n- Hold at *the ford*\n\n1. First\n  1. Nested\n\n| Unit | Task |\n|---|---|\n| 1st | Lead |' })) as { ids: string[] }
    expect(r.ids).toEqual(['w4', 'w5', 'w6', 'w7', 'w8', 'w9'])
    s = reopen(s)
    const md = (await call(s, 'read_document')) as string
    expect(md).toContain('- Move at **0500**\n\n- Hold at *the ford*')
    expect(md).toContain('1. First\n\n  1. Nested')
    expect(md).toContain('| Unit | Task |\n| --- | --- |\n| 1st | Lead |')
    // Heading 2 isn't in the blank document's styles... it is (Heading1-3), so ## stays a level-2 heading.
    expect(md).toContain('## Timing')
    disposeWordSession(s)
  })

  it('replaces text in place, keeping the words around it and their formatting', async () => {
    let s = openDetachedWord(docx(p('Situation', 'Heading1') + '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Move at dawn </w:t></w:r><w:r><w:t>today.</w:t></w:r></w:p>'), null)
    expect(await call(s, 'replace_text', { find: 'dawn', replace: 'first light' })).toMatchObject({ ok: true, replaced: 1 })
    s = reopen(s)
    expect(await call(s, 'read_document')).toBe('# Situation\n\n**Move at first light **today.')
    await expect(call(s, 'replace_text', { find: 'nowhere', replace: 'x' })).rejects.toThrow("isn't in the document")
    disposeWordSession(s)
  })

  it('replaces, moves and deletes blocks', async () => {
    let s = openDetachedWord(docx(BODY), null)
    await call(s, 'replace_blocks', { from: { id: 'w3' }, markdown: 'The convoy waits for the scouts.' })
    await call(s, 'move_blocks', { from: { heading: 'Mission' }, to: { id: 'w5' }, target: { id: 'w1' }, where: 'after' })
    await call(s, 'delete_blocks', { from: { quote: 'waits for' } })
    s = reopen(s)
    expect(await call(s, 'read_document')).toBe('<!-- style: Title -->\nField orders\n\n# Mission\n\nSecure the bridge by noon.\n\n# Situation')
    disposeWordSession(s)
  })

  it('adds a comment on a quote, replies and resolves, and the comments are in the file', async () => {
    let s = openDetachedWord(docx(BODY), null)
    const { thread } = (await call(s, 'add_comment', { at: { quote: 'convoy' }, text: 'Which convoy?' })) as { thread: string }
    await call(s, 'reply', { thread, text: 'The supply one.' })
    await call(s, 'resolve_thread', { thread })
    s = reopen(s)
    expect(await call(s, 'get_comments')).toMatchObject({ threads: [{ thread, author: 'Claude', text: 'Which convoy?', resolved: true, quote: 'convoy', replies: [{ author: 'Claude', text: 'The supply one.' }] }] })
    expect(await call(s, 'get_comments', { open_only: true })).toMatchObject({ threads: [] })
    disposeWordSession(s)
  })
})

describe('Suggest mode: tracked changes by the agent', () => {
  it('records inserted blocks and replaced words as tracked changes that Reject removes and Accept keeps', async () => {
    let s = openDetachedWord(docx(BODY), null)
    expect(await call(s, 'insert_markdown', { at: 'end', where: 'after', markdown: '# Signals\n\nRadio silence until H-hour.' }, 'suggest')).toMatchObject({ tracked: true })
    expect(await call(s, 'replace_text', { find: 'dawn', replace: 'first light' }, 'suggest')).toMatchObject({ tracked: true, replaced: 1 })
    expect(await call(s, 'delete_blocks', { from: { quote: 'Secure the bridge' } }, 'suggest')).toMatchObject({ tracked: true })
    s = reopen(s)
    const md = (await call(s, 'read_document')) as string
    expect(md).toContain('The convoy moves at {--dawn--}{++first light++}.')
    expect(md).toContain('{--Secure the bridge by noon.--}')
    expect(md).toContain('# {++Signals++}')
    expect(changeRanges(s.editor.state.doc).every((r) => r.author === 'Claude')).toBe(true)
    // Reject all: back to the start, the inserted paragraphs gone with their words.
    const rejected = openDetachedWord(wordBytes(s), null)
    await call(rejected, 'decide_changes', { accept: false })
    expect(await call(rejected, 'read_document')).toBe('<!-- style: Title -->\nField orders\n\n# Situation\n\nThe convoy moves at dawn.\n\n# Mission\n\nSecure the bridge by noon.')
    // Accept all: the suggestions become the text.
    await call(s, 'decide_changes', { accept: true })
    expect(await call(s, 'read_document')).toBe('<!-- style: Title -->\nField orders\n\n# Situation\n\nThe convoy moves at first light.\n\n# Mission\n\n# Signals\n\nRadio silence until H-hour.')
    await expect(call(s, 'decide_changes', { accept: true }, 'suggest')).rejects.toThrow('the user decides')
    disposeWordSession(s)
    disposeWordSession(rejected)
  })

  it('suggest_edit makes a tracked change with a comment, in Edit mode too; tables are refused in Suggest mode', async () => {
    let s = openDetachedWord(docx(BODY), null)
    const r = (await call(s, 'suggest_edit', { at: { quote: 'noon' }, kind: 'text', markdown: '1100', note: 'Earlier is safer.' })) as { thread: string }
    s = reopen(s)
    expect(await call(s, 'read_document', { from: { id: 'w5' } })).toBe('Secure the bridge by {--noon--}{++1100++}.')
    expect(await call(s, 'get_comments')).toMatchObject({ threads: [{ thread: r.thread, text: 'Earlier is safer.', quote: 'noon1100' }] })
    await expect(call(s, 'insert_table', { at: 'end', where: 'after', rows: [['a']] }, 'suggest')).rejects.toThrow("can't track adding a table")
    disposeWordSession(s)
  })
})
