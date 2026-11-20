// pdf.js ships its worker without type declarations. preflight/pdfExtract.ts loads it into the calling thread
// instead of starting a worker, and needs only the message handler.
declare module 'pdfjs-dist/legacy/build/pdf.worker.mjs' {
  export const WorkerMessageHandler: unknown
}

declare module 'pdfjs-dist/build/pdf.worker.mjs' {
  export const WorkerMessageHandler: unknown
}
