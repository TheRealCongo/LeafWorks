// The page of pictures Print hands to the system dialog. Each page is a PNG (the renderer drew it, with or without
// notes and marks) and sits on a page of its own size. Pure text building, so a test can read it.

export interface PrintPageSpec {
  /** File name beside the HTML, such as p1.png. */
  file: string
  /** The page's size in points. */
  width: number
  height: number
}

/** A web page with one named print page per size, and one picture per page. */
export function printHtml(title: string, pages: PrintPageSpec[]): string {
  const sizes = new Map<string, { w: number; h: number; name: string }>()
  for (const p of pages) {
    const key = `${Math.round(p.width)}x${Math.round(p.height)}`
    if (!sizes.has(key)) sizes.set(key, { w: Math.round(p.width), h: Math.round(p.height), name: `s${sizes.size + 1}` })
  }
  const rules = [...sizes.values()].map((s) => `@page ${s.name} { size: ${s.w}pt ${s.h}pt; margin: 0 }`).join('\n')
  const esc = (t: string): string => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string)
  const body = pages
    .map((p) => {
      const s = sizes.get(`${Math.round(p.width)}x${Math.round(p.height)}`)!
      return `<img class="${s.name}" src="${esc(p.file)}" style="width:${Math.round(p.width)}pt;height:${Math.round(p.height)}pt" alt="">`
    })
    .join('\n')
  const classes = [...sizes.values()].map((s) => `img.${s.name} { page: ${s.name} }`).join('\n')
  return `<!doctype html>\n<html><head><meta charset="utf-8"><title>${esc(title)}</title>\n<style>\n${rules}\nhtml, body { margin: 0 }\nimg { display: block; break-after: page }\n${classes}\n</style></head>\n<body>\n${body}\n</body></html>\n`
}
