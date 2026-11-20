// Starting text for create_document. These are plain skeletons: brief 09 brings the real templates (resources/templates)
// and then replaces this file's text with them. Each is valid TG Markdown for its style.

export const TEMPLATES = ['blank', 'guide', 'opord', 'minutes', 'memo', 'sop', 'mod-readme'] as const
export type TemplateId = (typeof TEMPLATES)[number]

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** "18 October 2026". */
export function longDate(d: Date): string {
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`
}

const oneLine = (s: string): string => s.replace(/[\r\n]+/g, ' ').trim()

/** The text of a new document: front matter (the template's keys, then `meta`), a blank line, and the body. */
export function templateText(template: TemplateId, title: string, meta: Record<string, string>, today: Date, eol: '\n' | '\r\n' = '\n'): string {
  const date = longDate(today)
  const t = oneLine(title)
  let keys: [string, string][]
  let body: string[]
  switch (template) {
    case 'guide':
      keys = [['title', t], ['cover_title', t.toUpperCase()], ['cover_subtitle', 'Guide'], ['authority', `Draft of ${date}.`], ['date', date]]
      body = [
        '# Chapter 1 - Getting Started',
        '<!-- header: Getting Started -->',
        '## Section I - Overview',
        '1-1. **Purpose.** Say what this chapter is for.'
      ]
      break
    case 'opord':
      keys = [['title', t], ['style', 'opord'], ['date', date]]
      body = ['## 1. Situation', 'Describe the situation.', '## 2. Mission', 'State the mission.', '## 3. Execution', 'Give the orders.', '## 4. Sustainment', 'Say how it is supported.', '## 5. Command and Signal', 'Name who commands and how to reach them.']
      break
    case 'minutes':
      keys = [['title', t], ['style', 'paper'], ['date', date]]
      body = ['## Attendees', '- Name', '## Decisions', '- Decision', '## Actions', '- Who does what, by when']
      break
    case 'memo':
      keys = [['title', t], ['style', 'paper'], ['date', date]]
      body = ['## Summary', 'Say it in one sentence.', '## Details', 'Give the details.']
      break
    case 'sop':
      keys = [['title', t], ['style', 'paper'], ['date', date]]
      body = ['## Purpose', 'Say what this procedure is for.', '## Steps', '- First step']
      break
    case 'mod-readme':
      keys = [['title', t], ['style', 'paper'], ['date', date]]
      body = ['## What it does', 'Say what the mod adds.', '## Install', '- First step']
      break
    default:
      keys = [['title', t], ['style', 'paper']]
      body = []
  }
  for (const [k, v] of Object.entries(meta)) {
    const i = keys.findIndex(([key]) => key === k)
    const value = oneLine(v)
    if (i >= 0) keys[i] = [k, value]
    else keys.push([k, value])
  }
  const front = ['---', ...keys.map(([k, v]) => `${k}: ${v}`), '---'].join(eol)
  return body.length ? front + eol + eol + body.join(eol + eol) + eol : front + eol
}
