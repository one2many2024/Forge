// Statistics for the benchmark (PROTOCOL §5). Pure and deterministic.

// Mulberry32: a small, well-known 32-bit PRNG; the same seed always gives the same sequence.
export function mulberry32(seed) {
  let a = seed >>> 0
  return function () {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null)

// Nearest-rank percentile on a sorted array (p in [0, 1]).
export function percentile(sorted, p) {
  if (!sorted.length) return null
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))]
}

// Percentile bootstrap over `items` (one item per task, so a task's runs stay together).
// stat(sample) may return null (e.g. a ratio with no successes); such resamples are dropped, and
// if fewer than half the resamples are finite the CI is null rather than a misleading interval.
export function bootstrapCI(items, stat, { resamples = 10_000, seed = 20261216, level = 0.95 } = {}) {
  const n = items.length
  if (!n) return null
  const rng = mulberry32(seed)
  const out = []
  for (let r = 0; r < resamples; r++) {
    const sample = new Array(n)
    for (let i = 0; i < n; i++) sample[i] = items[Math.floor(rng() * n)]
    const v = stat(sample)
    if (v !== null && Number.isFinite(v)) out.push(v)
  }
  if (out.length < resamples / 2) return null
  out.sort((a, b) => a - b)
  const alpha = (1 - level) / 2
  return [round(percentile(out, alpha)), round(percentile(out, 1 - alpha))]
}

export const round = (x, d = 6) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d)
