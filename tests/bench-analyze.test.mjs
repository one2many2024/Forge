// WS-II2 (0.10.0) — bench/analyze.mjs and bench/lib/stats.mjs: pure analysis of runs.jsonl.
// No network, no model calls. Names start with the requirement id so evidence.json can select them.
//
// @mutation-verified (2026-12-16, Windows; each mutation applied alone, this file run, then restored and re-run: 0 fail)
// - analyze.mjs: removed the assertProtocol() call in analyze(): 2 failed, "R53: analyze rejects a protocol-hash
//   mismatch" and "R53: the CLI exits non-zero on a hash mismatch and writes nothing".
// - analyze.mjs: removed `if (!wins) return null` from ratio(): 1 failed, "R51: cost per successful task with zero
//   successes is null and renders as "—", never Infinity or NaN".
// - analyze.mjs CLI: the pilot/partial guard replaced by `if (false)`: 1 failed, "R45: pilot or partial results never
//   reach docs/ — the CLI refuses to publish them".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mulberry32, bootstrapCI } from '../bench/lib/stats.mjs'
import { analyze, renderMarkdown, protocolHashOf, assertProtocol, costPerSuccess } from '../bench/analyze.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const ANALYZE = path.join(ROOT, 'bench', 'analyze.mjs')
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
    assert.match(out, /pilot/i)
    assert.ok(!fs.existsSync(path.join(docs, 'benchmark-summary.json')), 'no published summary from a pilot')
    assert.ok(fs.existsSync(path.join(res, 'summary.json')), 'the pilot still gets its own summary')
    assert.equal(JSON.parse(fs.readFileSync(path.join(res, 'summary.json'), 'utf8')).pilot, true)
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

// Pinned once from the implementation at seed 20261216 and 10,000 resamples; a change here means the
// generator, the resampling or the percentile rule changed, and published CIs would change with it.
const GOLDEN_CI = [0.25, 0.875]
