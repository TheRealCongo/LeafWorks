// Longest common subsequence and longest increasing subsequence, for Compare and for suggestions.

/** Above this many table cells the LCS is not worked out in the middle: only the shared start and end match. */
const MAX_CELLS = 16_000_000

/**
 * The longest common subsequence of two lists, as index pairs in order. The shared start and end are matched first,
 * so two lists that differ in one place cost almost nothing.
 */
export function lcs<T>(a: readonly T[], b: readonly T[], eq: (x: T, y: T) => boolean = (x, y) => x === y): [number, number][] {
  const out: [number, number][] = []
  let lo = 0
  while (lo < a.length && lo < b.length && eq(a[lo], b[lo])) {
    out.push([lo, lo])
    lo++
  }
  let ea = a.length
  let eb = b.length
  const tail: [number, number][] = []
  while (ea > lo && eb > lo && eq(a[ea - 1], b[eb - 1])) tail.push([--ea, --eb])
  const n = ea - lo
  const m = eb - lo
  if (n > 0 && m > 0 && (n + 1) * (m + 1) <= MAX_CELLS) {
    const w = m + 1
    const dp = n < 65535 && m < 65535 ? new Uint16Array((n + 1) * w) : new Uint32Array((n + 1) * w)
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * w + j] = eq(a[lo + i], b[lo + j]) ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (eq(a[lo + i], b[lo + j])) {
        out.push([lo + i, lo + j])
        i++
        j++
      } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++
      else j++
    }
  }
  for (let k = tail.length - 1; k >= 0; k--) out.push(tail[k])
  return out
}

/** Indexes of one longest strictly increasing subsequence of `seq`. */
export function longestIncreasing(seq: readonly number[]): number[] {
  const tails: number[] = [] // index in seq of the smallest tail of an increasing run of each length
  const prev: number[] = new Array<number>(seq.length).fill(-1)
  for (let i = 0; i < seq.length; i++) {
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (seq[tails[mid]] < seq[i]) lo = mid + 1
      else hi = mid
    }
    if (lo > 0) prev[i] = tails[lo - 1]
    tails[lo] = i
  }
  const out: number[] = []
  for (let k = tails.length ? tails[tails.length - 1] : -1; k >= 0; k = prev[k]) out.push(k)
  return out.reverse()
}
