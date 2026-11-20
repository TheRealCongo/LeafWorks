// SuiteLink: the one interface to the other Works apps.
// StandaloneLink (src/main/suite/standalone.ts) does it alone, with a drop folder; BaseWorks' link comes later behind the
// same interface, so the rest of the app never knows which one it has. The types are the brief's, as written.
// BaseWorks installs and updates Press and connects it to AI apps, so there are no update or agent methods.

import type { FigureSource } from '../review/sidecar'

export type Payload =
  | { kind: 'transcript'; from: 'scribe'; title: string; recorded: string; lines: { t: number; speaker: string; text: string }[]; marks: { t: number; label: string }[] }
  | { kind: 'figure'; from: 'planner' | 'studio'; png: string /* path */; caption: string; source: FigureSource }
  | { kind: 'pdf'; from: 'press'; path: string; title: string }
  | { kind: 'open'; path: string; at?: string }

export interface SuiteLink {
  readonly name: 'hub' | 'standalone'
  member(): Promise<{ name: string } | null>
  onPayload(cb: (p: Payload) => void): () => void
  send(to: 'planner' | 'studio' | 'scribe' | 'press', p: Payload): Promise<{ ok: boolean; message?: string }>
  requestRender(source: FigureSource): Promise<string | null> // a fresh PNG path for "Update figure"
  notify(n: { title: string; body: string; open?: Payload }): void
}
