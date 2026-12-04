// The font layer: which installed font may be embedded and for what, and which font draws a given text. A font's
// maker says in its OS/2 fsType what it may be embedded for (Word, Acrobat and LibreOffice obey it, and so does
// LeafWorks): a restricted font is replaced by a metric-compatible Liberation font shipped in resources/fonts, and
// text no requested font can show is drawn with an installed font that has its characters.
//
// The fonts come from a FontSource that each process sets once (setFontSource): main reads the Windows font folders
// and resources/fonts (src/main/systemFonts.ts), the renderer asks main over IPC. Without one, only the standard
// fonts are there, as before this layer existed.

import type { Font } from '@cantoo/fontkit'

/** What a font's maker allows it to be embedded for: not at all, for viewing and printing only, or for editing too. */
export type EmbedRights = 'never' | 'print' | 'edit'

/** 'output': drawn into the file and never edited there (flattened fields, stamps, PDF/A). 'edit': stays live for editing (a fillable field's font, edit text). */
export type FontUse = 'output' | 'edit'

/** One face of an installed or shipped font file, as read from its headers. */
export interface FaceInfo {
  /** Stable within one index: `<source>:<file name>#<face index>`. */
  id: string
  source: 'system' | 'user' | 'bundled'
  /** The file's full path. */
  file: string
  /** The face's place in a collection (.ttc); 0 for a single font. */
  index: number
  postscriptName: string
  /** The family as Windows lists it in English ("Arial", "Segoe UI", "Microsoft YaHei"). */
  family: string
  /** The style name ("Regular", "Bold Italic"). */
  style: string
  /** 100 to 900; 700 is bold. */
  weight: number
  italic: boolean
  /** The OS/2 fsType bits; 0 when the font has no OS/2 table (which counts as installable). */
  fsType: number
  outlines: 'truetype' | 'cff'
  /** The face is one of several in a .ttc or .otc file. */
  collection: boolean
}

/** Where the fonts come from: the list of faces, and a face's file bytes (a whole collection for a .ttc face). */
export interface FontSource {
  faces(): Promise<FaceInfo[]>
  read(id: string): Promise<Uint8Array>
}

let source: FontSource | null = null
let faceList: Promise<FaceInfo[]> | null = null
const coverage = new Map<string, Promise<Set<number>>>()

/** Hands over the fonts this process can use. Null goes back to the standard fonts only. */
export function setFontSource(src: FontSource | null): void {
  source = src
  faceList = null
  coverage.clear()
}

let fontkitLoaded: Promise<FontkitLib> | null = null

/** fontkit's create(), the one call LeafWorks needs. */
export interface FontkitLib {
  create(bytes: Uint8Array, postscriptName?: string): unknown
}

/** fontkit, imported on first use so that opening the app or a PDF doesn't load it. */
export function loadFontkit(): Promise<FontkitLib> {
  fontkitLoaded ??= import('@cantoo/fontkit').then((m) => ((m as { default?: FontkitLib }).default ?? (m as unknown as FontkitLib)))
  return fontkitLoaded
}

/** fontkit's decoded form of fsType. */
export interface FsTypeBits {
  noEmbedding?: boolean
  viewOnly?: boolean
  editable?: boolean
  noSubsetting?: boolean
  bitmapOnly?: boolean
}

const BITS = { noEmbedding: 0x2, viewOnly: 0x4, editable: 0x8, noSubsetting: 0x100, bitmapOnly: 0x200 }

/** fsType as a number, from either form. */
export function fsTypeNumber(fsType: number | FsTypeBits | null | undefined): number {
  if (fsType === null || fsType === undefined) return 0
  if (typeof fsType === 'number') return fsType
  let n = 0
  for (const [k, bit] of Object.entries(BITS)) if (fsType[k as keyof FsTypeBits]) n |= bit
  return n
}

/**
 * What a font's fsType allows. Older OS/2 tables (versions 0 to 2) may set several of the usage bits; the least
 * restrictive wins. No OS/2 table, or no bits, means installable: it may be embedded for anything.
 */
export function embedRights(fsType: number | FsTypeBits | null | undefined): { rights: EmbedRights; subset: boolean; why: string } {
  const n = fsTypeNumber(fsType)
  const subset = (n & BITS.noSubsetting) === 0
  if (n & BITS.bitmapOnly) return { rights: 'never', subset, why: 'its maker allows only its bitmaps to be embedded' }
  if (n & BITS.editable) return { rights: 'edit', subset, why: 'its maker allows it to be embedded for editing' }
  if (n & BITS.viewOnly) return { rights: 'print', subset, why: 'its maker allows it to be embedded for viewing and printing only' }
  if (n & BITS.noEmbedding) return { rights: 'never', subset, why: "its maker doesn't allow it to be embedded" }
  return { rights: 'edit', subset, why: 'its maker allows it to be embedded for any use' }
}

/** Whether rights allow a use: 'print' fonts only go into files that are not edited there. */
export function allows(r: EmbedRights, use: FontUse): boolean {
  return r === 'edit' || (r === 'print' && use === 'output')
}

/** A family name reduced for comparing: "Times New Roman", "TimesNewRoman" and "times new roman" are one. */
export const familyKey = (family: string): string => family.toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * The family and style a PDF font name stands for: "ABCDEF+Arial-BoldItalicMT" is Arial bold italic, "Arial,Bold" is
 * Arial bold, "TimesNewRomanPS-BoldMT" is Times New Roman bold, "CourierNewPSMT" is Courier New.
 */
export function parseFontName(baseFont: string): { family: string; bold: boolean; italic: boolean } {
  const name = baseFont.replace(/^[A-Z]{6}\+/, '')
  const cut = name.search(/[,-]/)
  let family = cut < 0 ? name : name.slice(0, cut)
  const style = cut < 0 ? '' : name.slice(cut + 1)
  family = family.replace(/(PSMT|PS|MT)$/, '')
  const bold = /bold|black|heavy|demi/i.test(style)
  const italic = /italic|oblique|inclined/i.test(style)
  return { family: family.replace(/([a-z])([A-Z])/g, '$1 $2').trim(), bold, italic }
}

/** Metric-compatible stand-ins shipped in resources/fonts, by the family they stand in for. */
export const METRIC_SUBSTITUTES: Record<string, 'Liberation Sans' | 'Liberation Serif' | 'Liberation Mono' | 'Liberation Sans Narrow'> = {
  Arial: 'Liberation Sans',
  Helvetica: 'Liberation Sans',
  'Times New Roman': 'Liberation Serif',
  Times: 'Liberation Serif',
  'Courier New': 'Liberation Mono',
  Courier: 'Liberation Mono',
  'Arial Narrow': 'Liberation Sans Narrow'
}

const SUBSTITUTE_BY_KEY = new Map(Object.entries(METRIC_SUBSTITUTES).map(([k, v]) => [familyKey(k), v]))

/** The families tried, in this order, for text the requested font can't show: Latin, Greek and Cyrillic first, then by script. */
export const COVERAGE_FAMILIES = [
  'Liberation Sans',
  'Segoe UI',
  'Arial',
  'Microsoft YaHei',
  'Microsoft JhengHei',
  'Yu Gothic',
  'Malgun Gothic',
  'Nirmala UI',
  'Leelawadee UI',
  'Ebrima'
]

export interface FontRequest {
  /** The family wanted ("Arial"). */
  family?: string
  /** Or a PDF font name to read the family and style from ("ABCDEF+Arial-BoldMT"). */
  baseFont?: string
  bold?: boolean
  italic?: boolean
  /** The text to draw: the font must have every character of it (line breaks and other controls aside). */
  text?: string
  use: FontUse
  /** Only the exact family or its metric-compatible substitute; never a font picked for its characters. */
  metricOnly?: boolean
}

export interface ResolvedFont {
  face: FaceInfo
  /** The file's bytes: the whole collection for a face of a .ttc file. */
  bytes: Uint8Array
  rights: EmbedRights
  /** False when the maker allows only the whole font to be embedded. */
  subset: boolean
  how: 'exact' | 'substitute' | 'coverage'
  /** Why a substitute or another font was used, in plain words. */
  why?: string
}

async function allFaces(): Promise<FaceInfo[]> {
  if (!source) return []
  faceList ??= source.faces().catch((e) => {
    faceList = null
    throw e
  })
  return faceList
}

/** The characters a face has. Read once per face and kept. */
function charactersOf(face: FaceInfo, bytes?: Uint8Array): Promise<Set<number>> {
  let got = coverage.get(face.id)
  if (!got) {
    got = (async () => {
      const fk = await loadFontkit()
      const data = bytes ?? (await source!.read(face.id))
      const font = fk.create(data, face.collection ? face.postscriptName : undefined) as Font | null
      return new Set(font?.characterSet ?? [])
    })()
    got.catch(() => coverage.delete(face.id))
    coverage.set(face.id, got)
  }
  return got
}

/** The code points of a text that need a glyph: line breaks, tabs and other controls don't. */
export function codePoints(text: string): number[] {
  const out = new Set<number>()
  for (const ch of text) {
    const c = ch.codePointAt(0)!
    if (c > 31 && c !== 0x7f) out.add(c)
  }
  return [...out]
}

/**
 * The face of a family closest to the style asked for: bold matters more than italic, then the weight nearest 400
 * or 700 (Regular before Light, Bold before Semibold), then an installed copy before a shipped one.
 */
function pickStyle(faces: FaceInfo[], bold: boolean, italic: boolean): FaceInfo | undefined {
  let best: FaceInfo | undefined
  let bestScore = -Infinity
  for (const f of faces) {
    const score = ((f.weight >= 600) === bold ? 4 : 0) + (f.italic === italic ? 2 : 0) + (f.source === 'bundled' ? 0 : 0.5) - Math.abs(f.weight - (bold ? 700 : 400)) / 2000
    if (score > bestScore) {
      best = f
      bestScore = score
    }
  }
  return best
}

/** The first of `points` the face lacks, or undefined when it has them all. */
async function firstMissing(face: FaceInfo, points: number[]): Promise<number | undefined> {
  if (!points.length) return undefined
  const has = await charactersOf(face)
  return points.find((p) => !has.has(p))
}

const hex = (c: number): string => `U+${c.toString(16).toUpperCase().padStart(4, '0')}`

/** "Ͷ" (U+0376): how a character is named in messages. */
export function nameCharacter(c: number): string {
  return `"${String.fromCodePoint(c)}" (${hex(c)})`
}

/**
 * Finds the font to draw with, in this order:
 *  1. the exact installed family and style, when its maker allows the use and it has the text's characters;
 *  2. its metric-compatible Liberation substitute (restricted or not installed);
 *  3. unless `metricOnly`, the first of COVERAGE_FAMILIES that allows the use and has every character.
 * `missing` names the first character no font could show, or the family when there is no text.
 */
export async function resolveFont(req: FontRequest): Promise<ResolvedFont | { missing: string }> {
  const faces = await allFaces()
  const parsed = req.baseFont ? parseFontName(req.baseFont) : undefined
  const family = req.family ?? parsed?.family
  const bold = req.bold ?? parsed?.bold ?? false
  const italic = req.italic ?? parsed?.italic ?? false
  const points = codePoints(req.text ?? '')
  const notes: string[] = []
  const tried: FaceInfo[] = []

  const inFamily = (name: string): FaceInfo[] => faces.filter((f) => familyKey(f.family) === familyKey(name))
  const tryFace = async (face: FaceInfo | undefined, how: ResolvedFont['how']): Promise<ResolvedFont | null> => {
    if (!face) return null
    const r = embedRights(face.fsType)
    if (!allows(r.rights, req.use)) {
      notes.push(`${face.family} can't be used: ${r.why}`)
      return null
    }
    tried.push(face)
    const miss = await firstMissing(face, points)
    if (miss !== undefined) {
      notes.push(`${face.family} has no ${nameCharacter(miss)}`)
      return null
    }
    const bytes = await source!.read(face.id)
    return { face, bytes, rights: r.rights, subset: r.subset, how, why: notes.length ? `${notes.join('; ')}.` : undefined }
  }

  if (family) {
    const exact = await tryFace(pickStyle(inFamily(family), bold, italic), 'exact')
    if (exact) return exact
    if (!inFamily(family).length) notes.push(`${family} isn't installed`)
    const sub = SUBSTITUTE_BY_KEY.get(familyKey(family))
    if (sub) {
      const subbed = await tryFace(pickStyle(inFamily(sub).filter((f) => f.source === 'bundled'), bold, italic), 'substitute')
      if (subbed) return subbed
    }
  }
  if (!req.metricOnly) {
    for (const name of COVERAGE_FAMILIES) {
      const hit = await tryFace(pickStyle(inFamily(name), bold, italic), 'coverage')
      if (hit) return hit
    }
  }
  if (!points.length) return { missing: family ?? 'a font' }
  // The character no font tried has; when each has some font but none has them all, the first font's first gap.
  const sets = await Promise.all(tried.map((f) => charactersOf(f)))
  const none = points.find((p) => sets.every((s) => !s.has(p)))
  return { missing: String.fromCodePoint(none ?? points.find((p) => !sets[0]?.has(p)) ?? points[0]) }
}
