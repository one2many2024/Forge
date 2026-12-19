// forge-value.mjs — the per-run Value block of the run summary (WS-II2, 0.10.0). Pure.
//
// Two parts, never mixed:
//   Measured in this run — what this run's own records say: cost (transcript usage × pinned
//     prices), time, findings proven and fixed, gate failures fixed before the push, regressions
//     caught. A value that was not recorded says "not recorded"; nothing is inferred.
//   Expected compared to not using Forge — from the published benchmark
//     (docs/benchmark-summary.json) for this run's size bucket; every number is labelled
//     "(benchmark)" or "estimate" and is never presented as a measurement of this run.
// No benchmark file, a pilot/partial file, or a bucket with fewer than MIN_TASKS tasks: ONE line,
// `Value: No benchmark data for this task size yet`, and no numbers at all.
// A preliminary benchmark (below the protocol's full scale; `preliminary.short` in the summary, e.g.
// "preliminary, n=10") puts that label beside every number it contributes, and a first-run success
// difference whose 95% CI includes zero says "no clear difference yet".

export const NO_DATA = 'No benchmark data for this task size yet'
export const MIN_TASKS = 5

// Same rule as bench/lib/task.mjs sizeBucket (PROTOCOL §3): S 1-2, M 3-5, L 6+ non-test files.
export function sizeBucket(n) {
  if (!Number.isInteger(n) || n < 1) return null
  return n <= 2 ? 'S' : n <= 5 ? 'M' : 'L'
}
const NON_SOURCE_RE = /(^|\/)(__tests__|tests?|spec|__snapshots__)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|CHANGELOG(\.md)?|HISTORY\.md)$/i
export const countSourceFiles = (paths) => paths.filter((p) => !NON_SOURCE_RE.test(String(p).replace(/\\/g, '/'))).length

const pct = (x) => `${Math.round(x * 100)}%`
const usd = (x) => `$${Math.abs(x).toFixed(2)}`
const has = (x) => typeof x === 'number' && Number.isFinite(x)

function bucketOf(benchmark, changedSourceFiles) {
  if (!benchmark || typeof benchmark !== 'object' || benchmark.pilot || benchmark.partial) return null
  const b = sizeBucket(changedSourceFiles)
  const t = b && benchmark.bySize && benchmark.bySize[b]
  if (!t || !(t.nTasks >= MIN_TASKS) || !t.rows) return null
  return { bucket: b, t }
}

function measuredLines(m) {
  const nr = 'not recorded'
  const f = m.findings
  return [
    '  Measured in this run:',
    `    cost ${has(m.costUsd) ? `${usd(m.costUsd)} (transcript usage × pinned prices)` : nr} · time ${has(m.minutes) ? `${Math.round(m.minutes)} min` : nr}`,
    `    findings ${f && has(f.proven) && has(f.fixed) ? `${f.proven} proven, ${f.fixed} fixed` : nr}`,
    `    gate failures fixed before the push ${has(m.gateFixes) ? m.gateFixes : nr} · regressions caught ${has(m.regressionsCaught) ? m.regressionsCaught : nr}`,
  ]
}

function expectedLines({ bucket, t }, benchmark) {
  const pre = benchmark.preliminary && benchmark.preliminary.short ? String(benchmark.preliminary.short) : null
  const tag = pre ? `(benchmark, ${pre})` : '(benchmark)'
  const L = [`  Expected compared to not using Forge (benchmark ${benchmark.date || 'undated'}${pre ? `, ${pre}` : ''}, size ${bucket}, ${t.nTasks} tasks; not a measurement of this run):`]
  const ci = (r, fmt) => (r.ci && has(r.ci[0]) && has(r.ci[1]) ? `, 95% CI ${fmt(r.ci[0])} to ${fmt(r.ci[1])}` : '')
  const s = t.rows.firstRunSuccess
  if (s && has(s.without) && has(s.with)) {
    const pp = (x) => `${x > 0 ? '+' : ''}${Math.round(x * 100)} pp`
    const unclear = !(s.ci && has(s.ci[0]) && has(s.ci[1])) || (s.ci[0] <= 0 && s.ci[1] >= 0)
    L.push(`    first-run success ${pct(s.without)} without Forge · ${pct(s.with)} with Forge${has(s.diff) ? ` (difference ${pp(s.diff)}${ci(s, pp)}${unclear ? '; no clear difference yet' : ''})` : ''} ${tag}`)
  }
  const c = t.rows.costPerSuccess
  if (c) {
    const v = (x) => (has(x) ? usd(x) : '—')
    const sd = (x) => `${x < 0 ? '−' : '+'}${usd(x)}`
    L.push(`    cost per successful task ${v(c.without)} without Forge · ${v(c.with)} with Forge${has(c.diff) ? ` (difference ${sd(c.diff)}${ci(c, sd)})` : ''} ${tag}`)
  }
  const r = t.rows.costPerRun
  if (r && has(r.diff) && r.diff !== 0) L.push(`    ≈ ${usd(r.diff)} ${r.diff > 0 ? 'more' : 'less'} than a plain session for a task this size (estimate, from the benchmark${pre ? `, ${pre}` : ''})`)
  return L
}

// valueBlock({ benchmark, changedSourceFiles, measured }) -> lines to print after the Findings line.
export function valueBlock({ benchmark, changedSourceFiles, measured = {} }) {
  const hit = bucketOf(benchmark, changedSourceFiles)
  if (!hit) return [`Value: ${NO_DATA}`]
  return ['Value:', ...measuredLines(measured), ...expectedLines(hit, benchmark)]
}
