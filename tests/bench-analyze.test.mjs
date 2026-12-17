// WS-II2 (0.10.0) — the protocol v1 analyser (bench/v1/analyze.mjs, superseded; it was bench/analyze.mjs)
// and bench/lib/stats.mjs. No network, no model calls. Names start with the requirement id so
// evidence.json can select them.
//
// Disclosed test changes (2026-12-17, protocol v2): the v1 analyser moved to bench/v1/analyze.mjs and no
// longer writes to docs/ (v1 results are superseded and not a measure of Forge). The imports point at
// it; "R45" now expects its "nothing is written to docs/" message instead of the pilot message (the
// assertion that docs/ stays empty is unchanged); "R-II2d: a preliminary run is published to docs/"
// became "is written to the results dir and never to docs/" (the label and amendment checks are kept).
//
// @mutation-verified (2026-12-16, Windows; each mutation applied alone, this file run, then restored and re-run: 0 fail)
// - analyze.mjs: removed the assertProtocol() call in analyze(): 2 failed, "R53: analyze rejects a protocol-hash
//   mismatch" and "R53: the CLI exits non-zero on a hash mismatch and writes nothing".
// - analyze.mjs: removed `if (!wins) return null` from ratio(): 1 failed, "R51: cost per successful task with zero
//   successes is null and renders as "—", never Infinity or NaN".
// - analyze.mjs CLI: the pilot/partial guard replaced by `if (false)`: 1 failed, "R45: pilot or partial results never
//   reach docs/ — the CLI refuses to publish them".
// 2026-12-17 additions:
// - analyze.mjs reclassifyFromSessions returning every line unchanged: 1 failed, "R-II2g: runs whose recorded sessions show an API refusal ...".
// - analyze.mjs reclassifyFromSessions mutating the input line: 1 failed, same test ("the input lines are not mutated").
// - analyze.mjs headline: an interval touching zero counted as excluding it (`<`/`>`): 1 failed, "R-II2d: the headline says "no clear difference yet" ...".
// - analyze.mjs headline: a missing CI counted as a clear difference: 1 failed, same test.
// - analyze.mjs: assertAmendment() call removed: 2 failed, "R-II2d: the amendment hash is checked like the protocol hash" and the CLI publish test.
// - analyze.mjs preliminaryLabel ignoring repeats: 1 failed, "R-II2d: fewer than 30 tasks or fewer than 3 repeats is labelled ...".
// - analyze.mjs rows: "(95% CI not computable)" dropped: survived at first (no row lacked a CI); the test then gained a row
//   with ci null, and the mutation failed it: "R-II2d: every difference shows its CI, or says it cannot be computed".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mulberry32, bootstrapCI } from '../bench/lib/stats.mjs'
import { analyze, renderMarkdown, protocolHashOf, assertProtocol, costPerSuccess } from '../bench/v1/analyze.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const ANALYZE = path.join(ROOT, 'bench', 'v1', 'analyze.mjs')
const HASH = 'a'.repeat(64)

// run(task, arm, over): one runs.jsonl line
const run = (task, arm, over = {}) => ({
  task, arm, repeat: 1, size: 'S', type: 'bugfix', postCutoff: false, success: false, successWithin3: false,
  hiddenPassRate: 0, regressions: 0, costUsd: 1, timeMs: 60_000, protocolHash: HASH, models: ['claude-opus-5-5'], ...over,
})
// Four tasks: forge succeeds on t1..t3, baseline on t1 only; forge costs 2, baseline 1.
const FOUR = ['t1', 't2', 't3', 't4'].flatMap((t, i) => [
  run(t, 'baseline', { success: i === 0, successWithin3: i < 2, hiddenPassRate: i === 0 ? 1 : 0.5, costUsd: 1 }),
  run(t, 'forge', { success: i < 3, successWithin3: i < 3, hiddenPassRate: i < 3 ? 1 : 0.5, costUsd: 2, regressions: i === 3 ? 1 : 0 }),
])

test('R32: mulberry32 is the reference generator (fixed sequence for a fixed seed)', () => {
  const a = mulberry32(20261216); const b = mulberry32(20261216)
  const xs = Array.from({ length: 5 }, () => a())
  assert.deepEqual(xs, Array.from({ length: 5 }, () => b()), 'same seed, same sequence')
  for (const x of xs) assert.ok(x >= 0 && x < 1)
  const r = mulberry32(1)
  assert.equal(r(), 0.6270739405881613, 'mulberry32(1) first draw')
})

test('R51: golden bootstrap — the 95% CI of a mean at a fixed seed is pinned', () => {
  const ci = bootstrapCI([0, 1, 1, 0, 1, 1, 1, 0], (xs) => xs.reduce((s, x) => s + x, 0) / xs.length, { resamples: 10_000, seed: 20261216 })
  assert.deepEqual(ci, GOLDEN_CI)
  const again = bootstrapCI([0, 1, 1, 0, 1, 1, 1, 0], (xs) => xs.reduce((s, x) => s + x, 0) / xs.length, { resamples: 10_000, seed: 20261216 })
  assert.deepEqual(again, ci, 'deterministic at a fixed seed')
})

test('R51: paired differences are per task, Forge minus baseline, averaged over tasks', () => {
  const s = analyze(FOUR, { protocolHash: HASH, resamples: 2000 })
  const r = s.overall.rows.firstRunSuccess
  assert.equal(r.without, 0.25)
  assert.equal(r.with, 0.75)
  assert.equal(r.diff, 0.5)
  assert.ok(Array.isArray(r.ci) && r.ci[0] <= r.diff && r.diff <= r.ci[1], 'the CI brackets the point estimate')
  assert.equal(s.overall.nTasks, 4)
  assert.equal(s.overall.rows.regressionsPerRun.with, 0.25)
  assert.equal(s.overall.rows.costPerRun.diff, 1)
})

test('R51: a task present in only one arm is not paired', () => {
  const s = analyze([...FOUR, run('t5', 'forge', { success: true })], { protocolHash: HASH, resamples: 500 })
  assert.equal(s.overall.nTasks, 4)
})

test('R51: cost per successful task with zero successes is null and renders as "—", never Infinity or NaN', () => {
  assert.equal(costPerSuccess([run('t1', 'baseline'), run('t2', 'baseline')]), null)
  const zero = ['t1', 't2'].flatMap((t) => [run(t, 'baseline'), run(t, 'forge', { success: true, costUsd: 3 })])
  const s = analyze(zero, { protocolHash: HASH, resamples: 500 })
  assert.equal(s.overall.rows.costPerSuccess.without, null)
  assert.equal(s.overall.rows.costPerSuccess.with, 3)
  assert.equal(s.overall.rows.costPerSuccess.diff, null)
  const md = renderMarkdown(s)
  const line = md.split('\n').find((l) => l.startsWith('| **Cost per successful task**'))
  assert.ok(line, 'the cost-per-success row exists')
  assert.match(line, /\| — \|/)
  assert.doesNotMatch(md, /Infinity|NaN|∞/)
})

test('R51: tables per size bucket and per type, with buckets under 5 tasks marked', () => {
  const runs = [
    ...['a', 'b', 'c', 'd', 'e'].flatMap((t) => [run(t, 'baseline', { size: 'M', type: 'feature' }), run(t, 'forge', { size: 'M', type: 'feature', success: true })]),
    ...['f', 'g'].flatMap((t) => [run(t, 'baseline', { size: 'L', type: 'security' }), run(t, 'forge', { size: 'L', type: 'security' })]),
  ]
  const s = analyze(runs, { protocolHash: HASH, resamples: 500 })
  assert.equal(s.bySize.M.nTasks, 5)
  assert.equal(s.bySize.L.nTasks, 2)
  assert.equal(s.bySize.M.rows.firstRunSuccess.with, 1)
  assert.equal(s.byType.feature.nTasks, 5)
  assert.equal(s.byType.security.nTasks, 2)
  assert.equal(s.bySize.L.tooFew, true)
  assert.equal(s.bySize.M.tooFew, false)
  const md = renderMarkdown(s)
  assert.match(md, /## By size: M/)
  assert.match(md, /## By type: security[^\n]*\n+_Too few tasks/)
  assert.match(md, /\| Metric \| Without Forge \| With Forge \| Difference \(95% CI\) \|/)
  assert.match(md, /Model-graded quality \(labelled\)/)
})

test('R51/R37: tasks merged after the training cutoff are reported separately', () => {
  const runs = FOUR.map((r) => ({ ...r, postCutoff: r.task === 't4' }))
  const s = analyze(runs, { protocolHash: HASH, resamples: 500 })
  assert.equal(s.byCutoff.post.nTasks, 1)
  assert.equal(s.byCutoff.pre.nTasks, 3)
  assert.match(renderMarkdown(s), /## Merged after the training cutoff/)
})

test('R33: infrastructure exclusions are left out of every metric and counted', () => {
  const runs = [...FOUR, run('t1', 'forge', { excluded: true, infra: 'install failed', success: false })]
  const s = analyze(runs, { protocolHash: HASH, resamples: 500 })
  assert.equal(s.overall.rows.firstRunSuccess.with, 0.75)
  assert.equal(s.excluded, 1)
})

test('R53: analyze rejects a protocol-hash mismatch', () => {
  assert.throws(() => assertProtocol([run('t1', 'forge', { protocolHash: 'b'.repeat(64) })], HASH), /protocol hash mismatch/)
  assert.throws(() => analyze([run('t1', 'forge', { protocolHash: 'b'.repeat(64) })], { protocolHash: HASH }), /protocol hash mismatch/)
  assert.throws(() => assertProtocol([run('t1', 'forge', { protocolHash: undefined })], HASH), /protocol hash/)
})

test('R53: protocolHashOf ignores CRLF vs LF', () => {
  assert.equal(protocolHashOf('a\r\nb\r\n'), protocolHashOf('a\nb\n'))
  assert.match(protocolHashOf('x'), /^[0-9a-f]{64}$/)
})

test('R53: the CLI exits non-zero on a hash mismatch and writes nothing', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-analyze-'))
  try {
    const proto = path.join(tmp, 'PROTOCOL.md'); fs.writeFileSync(proto, 'protocol v1\n')
    const res = path.join(tmp, 'res'); fs.mkdirSync(res)
    fs.writeFileSync(path.join(res, 'runs.jsonl'), FOUR.map((r) => JSON.stringify(r)).join('\n') + '\n')
    let code = 0
    try { execFileSync(process.execPath, [ANALYZE, '--results', res, '--protocol', proto, '--no-docs'], { stdio: 'pipe' }) } catch (e) { code = e.status }
    assert.equal(code, 1)
    assert.ok(!fs.existsSync(path.join(res, 'summary.json')))
    const good = protocolHashOf('protocol v1\n')
    fs.writeFileSync(path.join(res, 'runs.jsonl'), FOUR.map((r) => JSON.stringify({ ...r, protocolHash: good })).join('\n') + '\n')
    execFileSync(process.execPath, [ANALYZE, '--results', res, '--protocol', proto, '--no-docs', '--resamples', '200'], { stdio: 'pipe' })
    const s = JSON.parse(fs.readFileSync(path.join(res, 'summary.json'), 'utf8'))
    assert.equal(s.protocolHash, good)
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('R45: pilot or partial results never reach docs/ — the CLI refuses to publish them', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-analyze-'))
  try {
    const proto = path.join(tmp, 'PROTOCOL.md'); fs.writeFileSync(proto, 'p\n')
    const h = protocolHashOf('p\n')
    const res = path.join(tmp, 'res'); fs.mkdirSync(res)
    fs.writeFileSync(path.join(res, 'runs.jsonl'), FOUR.map((r) => JSON.stringify({ ...r, protocolHash: h, pilot: true })).join('\n') + '\n')
    const docs = path.join(tmp, 'docs')
    const out = execFileSync(process.execPath, [ANALYZE, '--results', res, '--protocol', proto, '--docs-dir', docs, '--resamples', '200'], { encoding: 'utf8' })
    assert.match(out, /nothing is written to docs\//i)
    assert.ok(!fs.existsSync(path.join(docs, 'benchmark-summary.json')), 'no published summary from a pilot')
    assert.ok(fs.existsSync(path.join(res, 'summary.json')), 'the pilot still gets its own summary')
    assert.equal(JSON.parse(fs.readFileSync(path.join(res, 'summary.json'), 'utf8')).pilot, true)
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

// Pinned once from the implementation at seed 20261216 and 10,000 resamples; a change here means the
// generator, the resampling or the percentile rule changed, and published CIs would change with it.
const GOLDEN_CI = [0.25, 0.875]

// ── owner decision 2026-12-17: the amendment hash, the preliminary label, and the headline rule ──
const AMEND = 'd'.repeat(64)
const TEN = Array.from({ length: 10 }, (_, i) => `t${i}`).flatMap((t, i) => [
  run(t, 'baseline', { size: i < 5 ? 'S' : 'M', success: i % 2 === 0, amendmentHash: AMEND }),
  run(t, 'forge', { size: i < 5 ? 'S' : 'M', success: i % 3 !== 1, amendmentHash: AMEND }),
])

test('R-II2d: the amendment hash is checked like the protocol hash', async () => {
  const { assertAmendment } = await import('../bench/v1/analyze.mjs')
  assert.doesNotThrow(() => analyze(TEN, { protocolHash: HASH, amendmentHash: AMEND, resamples: 200 }))
  assert.throws(() => analyze(TEN, { protocolHash: HASH, amendmentHash: 'e'.repeat(64), resamples: 200 }), /amendment hash mismatch/)
  assert.throws(() => analyze(TEN, { protocolHash: HASH, resamples: 200 }), /amendment/, 'lines that carry an amendment need it to be given')
  assert.throws(() => assertAmendment([run('t1', 'forge')], AMEND), /amendment hash missing/)
})

test('R-II2d: fewer than 30 tasks or fewer than 3 repeats is labelled "Preliminary: n=<tasks>, <repeats> repeat(s)"', async () => {
  const { preliminaryLabel } = await import('../bench/v1/analyze.mjs')
  const s = analyze(TEN, { protocolHash: HASH, amendmentHash: AMEND, resamples: 200 })
  assert.equal(s.repeats, 1)
  assert.deepEqual(s.preliminary, { label: 'Preliminary: n=10, 1 repeat', short: 'preliminary, n=10' })
  assert.equal(preliminaryLabel({ nTasks: 10, repeats: 2 }).label, 'Preliminary: n=10, 2 repeats')
  assert.equal(preliminaryLabel({ nTasks: 30, repeats: 1 }).label, 'Preliminary: n=30, 1 repeat')
  assert.equal(preliminaryLabel({ nTasks: 29, repeats: 3 }).label, 'Preliminary: n=29, 3 repeats')
  assert.equal(preliminaryLabel({ nTasks: 30, repeats: 3 }), null, 'a full run is not labelled preliminary')
  const md = renderMarkdown(s)
  assert.match(md.split('\n').slice(0, 4).join('\n'), /\*\*Preliminary: n=10, 1 repeat\*\*/, 'the label is at the top')
})

test('R-II2d: the headline says "no clear difference yet" whenever the first-run-success CI includes zero or is missing', async () => {
  const { headline } = await import('../bench/v1/analyze.mjs')
  const mk = (diff, ci) => ({ overall: { nTasks: 10, rows: { firstRunSuccess: { without: 0.5, with: 0.5 + (diff ?? 0), diff, ci } } } })
  assert.match(headline(mk(0.2, [-0.1, 0.5])), /^First-run success: no clear difference yet/)
  assert.match(headline(mk(0.2, [0, 0.5])), /no clear difference yet/, 'an interval touching zero includes it')
  assert.match(headline(mk(-0.3, [-0.6, 0])), /no clear difference yet/)
  assert.match(headline(mk(0.1, null)), /no clear difference yet/)
  assert.match(headline(mk(null, null)), /no clear difference yet/)
  assert.match(headline(mk(0.3, [0.1, 0.5])), /higher with Forge/)
  assert.match(headline(mk(-0.3, [-0.5, -0.1])), /lower with Forge/)
  assert.match(headline(mk(0.2, [-0.1, 0.5])), /95% CI -10 pp to \+50 pp/)
  for (const h of [mk(0.3, [0.1, 0.5]), mk(0.2, [-0.1, 0.5]), mk(-0.3, [-0.5, -0.1])].map(headline)) assert.doesNotMatch(h, /forge is better|better with forge/i)
  const md = renderMarkdown(analyze(TEN, { protocolHash: HASH, amendmentHash: AMEND, resamples: 200 }))
  assert.match(md, /First-run success: (no clear difference yet|first-run success was (higher|lower) with Forge)/i)
  assert.doesNotMatch(md, /forge is better/i)
})

test('R-II2d: every difference shows its CI, or says it cannot be computed', () => {
  const s = analyze(TEN, { protocolHash: HASH, amendmentHash: AMEND, resamples: 200 })
  const md = renderMarkdown(s)
  for (const l of md.split('\n').filter((x) => /^\| (\*\*)?[A-Z]/.test(x) && !/^\| Metric/.test(x))) {
    const diff = l.split('|')[4].trim()
    if (diff !== '—') assert.match(diff, /\(.* to .*\)|\(95% CI not computable\)/, l)
  }
  const noCi = { ...s, overall: { ...s.overall, rows: { ...s.overall.rows, costPerRun: { ...s.overall.rows.costPerRun, ci: null } } } }
  const line = renderMarkdown(noCi).split('\n').find((l) => l.startsWith('| Cost per run'))
  assert.match(line, /\(95% CI not computable\)/, 'a difference without an interval says so')
})

test('R-II2d: a preliminary v1 run is written, with its label, to the results dir and never to docs/', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-analyze-'))
  try {
    const proto = path.join(tmp, 'PROTOCOL.md'); fs.writeFileSync(proto, 'p\n')
    const amend = path.join(tmp, 'AMEND.md'); fs.writeFileSync(amend, 'a\n')
    const res = path.join(tmp, 'res'); fs.mkdirSync(res)
    const lines = TEN.map((r) => ({ ...r, protocolHash: protocolHashOf('p\n'), amendmentHash: protocolHashOf('a\n') }))
    fs.writeFileSync(path.join(res, 'runs.jsonl'), lines.map((r) => JSON.stringify(r)).join('\n') + '\n')
    const docs = path.join(tmp, 'docs')
    let code = 0
    try { execFileSync(process.execPath, [ANALYZE, '--results', res, '--protocol', proto, '--docs-dir', docs, '--resamples', '200'], { stdio: 'pipe' }) } catch (e) { code = e.status }
    assert.equal(code, 1, 'without --amendment the CLI refuses lines that carry one')
    execFileSync(process.execPath, [ANALYZE, '--results', res, '--protocol', proto, '--amendment', amend, '--docs-dir', docs, '--resamples', '200'], { stdio: 'pipe' })
    const pub = JSON.parse(fs.readFileSync(path.join(res, 'summary.json'), 'utf8'))
    assert.equal(pub.preliminary.label, 'Preliminary: n=10, 1 repeat')
    assert.equal(pub.amendmentHash, protocolHashOf('a\n'))
    assert.match(fs.readFileSync(path.join(res, 'BENCHMARK.md'), 'utf8'), /Preliminary: n=10, 1 repeat/)
    assert.ok(!fs.existsSync(docs), 'the superseded v1 analyser never writes to docs/')
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

// Found by the 2026-12-17 run: runs whose sessions the API refused were written as failures. The
// analysis re-derives infrastructure status from the recorded session results (the same rule as the
// fixed runner) and excludes them; runs.jsonl itself is never edited.
test('R-II2g: runs whose recorded sessions show an API refusal are excluded as infrastructure, and listed', async () => {
  const { reclassifyFromSessions } = await import('../bench/v1/analyze.mjs')
  const lines = [run('t1', 'forge', { runId: 'r1', success: false }), run('t1', 'baseline', { runId: 'r2', success: true }), run('t2', 'forge', { runId: 'r3' })]
  const sessions = {
    r1: [{ subtype: 'success', is_error: true, terminal_reason: 'api_error', result: 'API Error: 400 You have reached your specified API usage limits.' }],
    r2: [{ subtype: 'success', is_error: false, terminal_reason: 'completed', result: 'done' }],
  }
  const out = reclassifyFromSessions(lines, sessions)
  assert.deepEqual(out.reclassified.map((r) => r.runId), ['r1'])
  assert.equal(out.runs[0].excluded, true)
  assert.match(out.runs[0].infra, /API error/)
  assert.equal(out.runs[1].excluded, undefined, 'a normal session is untouched')
  assert.equal(out.runs[2].excluded, undefined, 'a run without recorded sessions is untouched')
  assert.equal(lines[0].excluded, undefined, 'the input lines are not mutated')
  const s = analyze(out.runs, { protocolHash: HASH, resamples: 200 })
  assert.equal(s.excluded, 1)
})
