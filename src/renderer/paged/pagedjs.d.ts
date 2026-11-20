// Paged.js 0.4.3 ships no types. Only what src/renderer/paged/paginate.ts uses.
declare module 'pagedjs' {
  export class Handler {
    constructor(chunker: unknown, polisher: unknown, caller: unknown)
  }
  export class Previewer {
    constructor(options?: Record<string, unknown>)
    preview(content: DocumentFragment | Element, stylesheets: (string | Record<string, string>)[], renderTo: HTMLElement): Promise<{ total: number; performance: number }>
  }
  export function registerHandlers(...handlers: (typeof Handler)[]): void
}
