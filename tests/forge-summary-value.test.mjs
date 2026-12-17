// WS-II2 (0.10.0) — the per-run Value block in scripts/forge-summary.mjs (logic in scripts/forge-value.mjs).
//   Measured in this run: cost, time, findings proven/fixed, gate failures fixed, regressions caught.
//   Expected compared to not using Forge: from docs/benchmark-summary.json for this run's size
//   bucket, every number labelled (benchmark) or estimate; no file or a bucket under 5 tasks ->
//   "No benchmark data for this task size yet" and no numbers.
//
// @mutation-verified (2026-12-16, Windows; each mutation applied alone, this file run, then restored and re-run: 0 fail)
// - forge-summary.mjs: `L.push(...(await valueLines()))` removed: 2 failed, "R54: forge-summary with no benchmark data
//   equals 0.9.0 plus exactly the one Value line (after Findings)" and "R46/R48: forge-summary prints the full block ...".
// - forge-value.mjs: MIN_TASKS 5 -> 4: 1 failed, "R50/R54: a bucket with fewer than 5 tasks -> the no-data line and no numbers".
// - forge-value.mjs: the "(benchmark)" label dropped from the first-run success line: 1 failed, "R54: no unlabeled number
//   in the expected part — every line with a digit says benchmark or estimate".
// - forge-value.mjs: the pilot/partial check removed: 1 failed, "R50: a published file without this size bucket, or a
//   pilot file, gives no numbers either".
// 2026-12-17 additions:
// - forge-value.mjs: the "(benchmark, preliminary, n=10)" tag replaced by "(benchmark)": 1 failed, "R-II2e: preliminary benchmark numbers appear only with ...".
// - forge-value.mjs: "; no clear difference yet" dropped: 1 failed, "R-II2e: the first-run success line says "no clear difference yet" ...".
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { valueBlock, NO_DATA } from '../scripts/forge-value.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const SUMMARY = path.join(ROOT, 'scripts', 'forge-summary.mjs')
// forge-summary.mjs did not change after WS-II1 finished (0.9.0); 0.9.1 (cab631a) was docs only.
const BASE_090 = 'cab631a'
let tmp, repo, session, noBench

const row = (without, withF, diff, ci) => ({ without, with: withF, diff, ci })
const bench = (nTasks) => ({
  protocolHash: 'c'.repeat(64), date: '2027-01-15', pilot: false, partial: false, models: ['claude-opus-5-5'],
  bySize: { S: { nTasks, tooFew: nTasks < 5, rows: {
    firstRunSuccess: row(0.4, 0.7, 0.3, [0.1, 0.5]),
    costPerSuccess: row(2.5, 4.25, 1.75, [0.5, 3]),
    costPerRun: row(1, 3, 2, [1.5, 2.5]),
  } } },
})

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-value-'))
  repo = path.join(tmp, 'repo'); fs.mkdirSync(repo)
  const g = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' })
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't')
  fs.writeFileSync(path.join(repo, 'a.js'), '1\n'); g('add', '.'); g('commit', '-qm', 'init')
  g('checkout', '-qb', 'feat/x'); fs.writeFileSync(path.join(repo, 'a.js'), '2\n'); g('commit', '-qam', 'x')
  const now = new Date().toISOString()
  session = path.join(tmp, 'session.jsonl')
  fs.writeFileSync(session, [
    JSON.stringify({ type: 'assistant', timestamp: now, message: { id: 'm1', model: 'claude-opus-5-5', usage: { output_tokens: 1200, input_tokens: 10 } } }),
    JSON.stringify({ type: 'user', timestamp: now, message: { content: '<task-notification><task-id>t1</task-id>Agent "review:code-reviewer" finished<usage><subagent_tokens>3400</subagent_tokens></usage></task-notification>' } }),
  ].join('\n') + '\n')
  noBench = path.join(tmp, 'absent-benchmark.json')
})
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

const run = (script, ...extra) => execFileSync(process.execPath, [script, '--session', session, '--cwd', repo, '--base', 'main', ...extra], { encoding: 'utf-8' })
const writeBench = (b) => { const f = path.join(tmp, `bench-${Math.random().toString(36).slice(2)}.json`); fs.writeFileSync(f, JSON.stringify(b)); return f }
const strip = (out) => out.split('\n').filter((l) => !/last written|^\s+source:/.test(l))
const block = (out) => { const l = out.split('\n'); const i = l.findIndex((x) => x.startsWith('Value')); return i < 0 ? [] : l.slice(i, l.findIndex((x, j) => j > i && x === '')) }
const expectedPart = (lines) => lines.slice(lines.findIndex((l) => /Expected compared to not using Forge/.test(l)))
const measuredPart = (lines) => lines.slice(lines.findIndex((l) => /Measured in this run/.test(l)), lines.findIndex((l) => /Expected compared to not using Forge/.test(l)))

test('R50/R54: no benchmark file -> one line, "No benchmark data for this task size yet", no numbers', () => {
  const lines = valueBlock({ benchmark: null, changedSourceFiles: 1, measured: {} })
  assert.deepEqual(lines, [`Value: ${NO_DATA}`])
  assert.equal(NO_DATA, 'No benchmark data for this task size yet')
  assert.doesNotMatch(lines.join('\n'), /\d/)
})

test('R50/R54: a bucket with fewer than 5 tasks -> the no-data line and no numbers', () => {
  const lines = valueBlock({ benchmark: bench(4), changedSourceFiles: 2, measured: { costUsd: 1.5 } })
  assert.deepEqual(lines, [`Value: ${NO_DATA}`])
})

test('R50: a published file without this size bucket, or a pilot file, gives no numbers either', () => {
  assert.deepEqual(valueBlock({ benchmark: bench(9), changedSourceFiles: 7, measured: {} }), [`Value: ${NO_DATA}`])
  assert.deepEqual(valueBlock({ benchmark: { ...bench(9), pilot: true }, changedSourceFiles: 1, measured: {} }), [`Value: ${NO_DATA}`])
  assert.deepEqual(valueBlock({ benchmark: { ...bench(9), partial: true }, changedSourceFiles: 1, measured: {} }), [`Value: ${NO_DATA}`])
})

test('R46/R47/R54: with data the two parts are separate, measured first, expected labelled as benchmark', () => {
  const lines = valueBlock({ benchmark: bench(6), changedSourceFiles: 2, measured: { costUsd: 3.21, minutes: 14, findings: { proven: 2, fixed: 1 }, gateFixes: 1, regressionsCaught: 0 } })
  const m = lines.findIndex((l) => /^ {2}Measured in this run/.test(l))
  const e = lines.findIndex((l) => /^ {2}Expected compared to not using Forge/.test(l))
  assert.ok(m > 0 && e > m, 'measured part, then expected part')
  const measured = lines.slice(m, e).join('\n')
  assert.match(measured, /\$3\.21/); assert.match(measured, /14 min/); assert.match(measured, /2 proven, 1 fixed/)
  assert.doesNotMatch(measured, /benchmark|estimate|without Forge/i, 'nothing from the benchmark in the measured part')
  const expected = lines.slice(e)
  assert.match(expected[0], /benchmark 2027-01-15/); assert.match(expected[0], /not a measurement of this run/)
  assert.ok(expected.some((l) => /first-run success/.test(l) && /40%/.test(l) && /70%/.test(l) && /95% CI/.test(l)))
  assert.ok(expected.some((l) => /cost per successful task/.test(l) && /\$2\.50/.test(l) && /\$4\.25/.test(l)))
  assert.ok(expected.some((l) => /≈ \$2\.00 more than a plain session for a task this size/.test(l) && /estimate/.test(l)))
})

test('R54: no unlabeled number in the expected part — every line with a digit says benchmark or estimate', () => {
  const lines = valueBlock({ benchmark: bench(6), changedSourceFiles: 1, measured: {} })
  const exp = lines.slice(lines.findIndex((l) => /Expected compared to not using Forge/.test(l)))
  for (const l of exp) if (/\d/.test(l)) assert.match(l, /\(benchmark\b|\bestimate\b|benchmark \d{4}-/, `unlabelled: ${l}`)
  const cheaper = { ...bench(6) }; cheaper.bySize.S.rows.costPerRun = row(3, 1, -2, [-2.5, -1.5])
  assert.ok(valueBlock({ benchmark: cheaper, changedSourceFiles: 1, measured: {} }).some((l) => /≈ \$2\.00 less than a plain session/.test(l)))
})

test('R46: measured values that were not recorded say so, and are never invented', () => {
  const lines = valueBlock({ benchmark: bench(6), changedSourceFiles: 1, measured: {} })
  const measured = lines.slice(lines.findIndex((l) => /Measured in this run/.test(l)), lines.findIndex((l) => /Expected compared/.test(l))).join('\n')
  assert.match(measured, /not recorded/)
  assert.doesNotMatch(measured, /\d/)
})

test('R54: forge-summary with no benchmark data equals 0.9.0 plus exactly the one Value line (after Findings)', (t) => {
  let old
  try { old = execFileSync('git', ['show', `${BASE_090}:scripts/forge-summary.mjs`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return t.skip(`git show ${BASE_090} unavailable`) }
  const dir = path.join(tmp, 'old-scripts'); fs.mkdirSync(dir, { recursive: true })
  for (const f of fs.readdirSync(path.join(ROOT, 'scripts'))) if (f.endsWith('.mjs')) fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(dir, f))
  fs.writeFileSync(path.join(dir, 'forge-summary.mjs'), old)
  const a = strip(run(path.join(dir, 'forge-summary.mjs')))
  const b = strip(run(SUMMARY, '--benchmark', noBench))
  const at = b.findIndex((l) => l.startsWith('Value:'))
  assert.equal(b[at], `Value: ${NO_DATA}`)
  assert.ok(b[at - 1].startsWith('Findings:'), 'right after the Findings line')
  assert.deepEqual([...b.slice(0, at), ...b.slice(at + 1)], a)
})

test('R46/R48: forge-summary prints the full block when the benchmark has this bucket', () => {
  const out = run(SUMMARY, '--benchmark', writeBench(bench(7)))
  const lines = block(out)
  assert.ok(lines.length > 3)
  assert.ok(measuredPart(lines).length > 1)
  assert.ok(expectedPart(lines).some((l) => /first-run success/.test(l)))
})

// ── owner decision 2026-12-17: preliminary numbers carry their label ─────────────────────────
const prelim = (nTasks, ci = [0.1, 0.5]) => {
  const b = bench(nTasks)
  b.preliminary = { label: 'Preliminary: n=10, 1 repeat', short: 'preliminary, n=10' }
  b.bySize.S.rows.firstRunSuccess = row(0.4, 0.7, 0.3, ci)
  return b
}

test('R-II2e: preliminary benchmark numbers appear only with "preliminary, n=10" beside every one of them', () => {
  const lines = valueBlock({ benchmark: prelim(5), changedSourceFiles: 1, measured: { costUsd: 2 } })
  const exp = lines.slice(lines.findIndex((l) => /Expected compared to not using Forge/.test(l)))
  assert.ok(exp.length > 1)
  for (const l of exp) if (/\d/.test(l)) assert.match(l, /preliminary, n=10/, `no label: ${l}`)
})

test('R-II2e: under a preliminary benchmark a bucket with fewer than 5 tasks still shows no numbers', () => {
  assert.deepEqual(valueBlock({ benchmark: prelim(4), changedSourceFiles: 1, measured: { costUsd: 2 } }), [`Value: ${NO_DATA}`])
})

test('R-II2e: the first-run success line says "no clear difference yet" when its CI includes zero', () => {
  const lines = valueBlock({ benchmark: prelim(5, [-0.2, 0.5]), changedSourceFiles: 1, measured: {} })
  assert.ok(lines.some((l) => /first-run success/.test(l) && /no clear difference yet/.test(l)))
  const clear = valueBlock({ benchmark: prelim(5, [0.1, 0.5]), changedSourceFiles: 1, measured: {} })
  assert.ok(!clear.some((l) => /no clear difference yet/.test(l)))
})
