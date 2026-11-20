// Comparing the paths of files the tools read and write. The names of new PDF files come from src/shared/pdf/outName.ts.

const norm = (p: string): string => p.replace(/\//g, '\\').toLowerCase()

/** True when two paths name the same file (Windows: either separator, any case). */
export function samePath(a: string, b: string): boolean {
  return norm(a) === norm(b)
}
