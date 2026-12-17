// Protocol v2 (owner decision 2026-12-17) — analysis and what may be published.
//
// Until the owner has seen the calibration results there are no benchmark numbers anywhere in the
// plugin: docs/BENCHMARK.md is the generated "no results" page (v1 superseded and why, v2
// pre-registered, its hashes, no figures), docs/benchmark-summary.json does not exist, and the Value
// block prints its no-data line. analyze.mjs writes to docs/ only with --publish, and never for
// calibration, partial or ungraded results.
//
// @mutation-verified (2026-12-17, Windows; each mutation applied alone, this file run, then restored and re-run: 0 fail)
// - analyze.mjs publish guard (calibration/partial/ungraded) removed: 1 failed, "calibration, partial or ungraded results never reach docs/ ...".
// - analyze.mjs writing docs/ without --publish: 1 failed, same test.
// - analyze.mjs assertProtocol without the version check: 1 failed, "paired per task, ... refuses another protocol's lines".
// - docs/BENCHMARK.md with a v1 figure appended: 1 failed, "docs/BENCHMARK.md is exactly the generated no-results page, with no figures".
// - analyze.mjs renderNoResults citing a v1 figure: 1 failed, same test.
// - analyze.mjs without the provenDefects row: 2 failed, "the primary row is proven defects, first ..." and "paired per task ...".
// - README given the v1 preliminary label: 1 failed, "README, CHANGELOG and the directory checklist carry no 2026-12-17 figures".
// - CHANGELOG 0.10.0 entry given a dollar figure: 1 failed, same test.
// - docs/benchmark-summary.json created: 1 failed, "no published summary exists, so the Value block shows its no-data state".
// - analyze.mjs merging failed grade lines as graded: 1 failed, "a failed grade line never counts as graded ...".
// - analyze.mjs measurementErrors fixed at 0: 1 failed, "a run whose measurement failed after its session blocks publishing ...".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { analyze, renderMarkdown, renderNoResults, ROW_ORDER, PRIMARY } from '../bench/analyze.mjs'
import { protocolHashOf } from '../bench/lib/protocol.mjs'
import { loadEdgeManifest } from '../bench/lib/edge.mjs'
import { valueBlock, NO_DATA } from '../scripts/forge-value.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const HASH = protocolHashOf(read('bench/PROTOCOL.md'))
const FIGURES = /\d+(\.\d+)?\s?(%|pp\b)|\$\s?\d|\bn\s?=\s?\d|\b\d+(\.\d+)?\s?(min|minutes|tasks?|runs?)\b/i

const line = (o) => ({ protocolHash: HASH, protocolVersion: 2, size: 'S', type: 'feature', status: 'completed', graded: true, costUsd: 1, timeMs: 60_000,
  provenDefects: 0, hiddenPass: true, edgePassRate: 1, securityIntroduced: 0, regressions: 0, mutationScore: 0.5, unrelatedFiles: 0, diffLines: 10, ...o })

test('v2 analyze: the primary row is proven defects, first; every secondary metric has a row', () => {
  assert.equal(PRIMARY, 'provenDefects')
  assert.equal(ROW_ORDER[0], 'provenDefects')
  for (const k of ['hiddenPass', 'edgePassRate', 'securityIntroduced', 'regressions', 'mutationScore', 'unrelatedFiles', 'diffLines', 'costPerRun', 'timePerRun']) assert.ok(ROW_ORDER.includes(k), k)
})

test('v2 analyze: paired per task, Forge minus baseline, with a CI; refuses another protocol\'s lines', () => {
  const runs = []
  for (let i = 0; i < 5; i++) runs.push(line({ task: `t${i}`, arm: 'baseline', provenDefects: 2 }), line({ task: `t${i}`, arm: 'forge', provenDefects: i % 2 }))
  const s = analyze(runs, { protocolHash: HASH, resamples: 500 })
  assert.equal(s.overall.nTasks, 5)
  assert.equal(s.overall.rows.provenDefects.without, 2)
  assert.equal(s.overall.rows.provenDefects.with, 0.4)
  assert.ok(Array.isArray(s.overall.rows.provenDefects.ci))
  assert.throws(() => analyze([{ ...runs[0], protocolHash: 'other' }], { protocolHash: HASH }), /protocol hash/)
  assert.throws(() => analyze([{ ...runs[0], protocolVersion: 1 }], { protocolHash: HASH }), /version/)
})

test('v2 analyze: a completed but ungraded run makes the result unpublishable; mutation null stays out of its mean', () => {
  const runs = []
  for (let i = 0; i < 5; i++) runs.push(line({ task: `t${i}`, arm: 'baseline' }), line({ task: `t${i}`, arm: 'forge', mutationScore: i === 0 ? null : 1 }))
  const s = analyze(runs, { protocolHash: HASH, resamples: 100 })
  assert.equal(s.overall.rows.mutationScore.with, 1)
  assert.equal(s.ungraded, 0)
  const u = analyze([...runs.slice(0, -1), line({ task: 't4', arm: 'forge', graded: false })], { protocolHash: HASH, resamples: 100 })
  assert.equal(u.ungraded, 1)
})

test('v2 analyze: calibration, partial or ungraded results never reach docs/, and nothing is published without --publish', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-v2-an-'))
  const docs = path.join(tmp, 'docs')
  const write = (lines) => { fs.writeFileSync(path.join(tmp, 'runs.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n') }
  const runs = []
  for (let i = 0; i < 5; i++) runs.push(line({ task: `t${i}`, arm: 'baseline' }), line({ task: `t${i}`, arm: 'forge' }))
  const cli = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'bench', 'analyze.mjs'), '--results', tmp, '--docs-dir', docs, '--resamples', '100', ...a], { encoding: 'utf8' })
  write(runs)
  assert.equal(cli().status, 0)
  assert.ok(!fs.existsSync(docs), 'no --publish: nothing in docs/')
  for (const bad of [runs.map((r) => ({ ...r, calibration: true })), runs.map((r) => ({ ...r, partial: true })), [...runs.slice(0, -1), { ...runs.at(-1), graded: false }]]) {
    write(bad)
    const r = cli('--publish')
    assert.notEqual(r.status, 0, r.stdout)
    assert.ok(!fs.existsSync(docs))
  }
  write(runs)
  assert.equal(cli('--publish').status, 0)
  assert.ok(fs.existsSync(path.join(docs, 'BENCHMARK.md')))
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('v2 publish: docs/BENCHMARK.md is exactly the generated no-results page, with no figures', () => {
  const md = read('docs/BENCHMARK.md')
  const man = loadEdgeManifest(path.join(ROOT, 'bench'))
  assert.equal(md, renderNoResults({ protocolHash: HASH, edgeHash: man.hash }))
  assert.match(md, /superseded/i)
  assert.match(md, /pre-registered/i)
  assert.ok(md.includes(HASH))
  const prose = md.replace(/[0-9a-f]{64}/g, '').replace(/\b\d{4}-\d{2}-\d{2}\b/g, '').replace(/\bv[12]\b|protocol v\d/gi, '')
  assert.doesNotMatch(prose, FIGURES)
})

test('v2 publish: no published summary exists, so the Value block shows its no-data state', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'docs', 'benchmark-summary.json')), false)
  assert.deepEqual(valueBlock({ benchmark: null, changedSourceFiles: 2, measured: { costUsd: 3 } }), [`Value: ${NO_DATA}`])
})

test('v2 publish: README, CHANGELOG and the directory checklist carry no 2026-12-17 figures', () => {
  for (const f of ['README.md', 'CHANGELOG.md', 'docs/DIRECTORY-SUBMISSION.md']) {
    const t = read(f)
    assert.doesNotMatch(t, /n=8|Preliminary: n=/, `${f}: the v1 preliminary label`)
    assert.doesNotMatch(t, /\$33\.\d\d|\$3\.8\d|\$4\.38|-12 pp|88%/, `${f}: a v1 figure`)
  }
  const cl = read('CHANGELOG.md')
  const entry = cl.slice(cl.indexOf('## 0.10.0'), cl.indexOf('\n## ', cl.indexOf('## 0.10.0') + 5))
  assert.match(entry, /harness/i)
  assert.doesNotMatch(entry, FIGURES, 'the 0.10.0 entry describes the harness, not results')
})

// Review findings (2026-12-17), test-first.
test('v2 analyze: a failed grade line never counts as graded, so the result cannot be published', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-v2-an-'))
  const docs = path.join(tmp, 'docs')
  const runs = []
  for (let i = 0; i < 5; i++) runs.push(line({ task: `t${i}`, arm: 'baseline', runId: `b${i}`, graded: undefined, provenDefects: undefined }), line({ task: `t${i}`, arm: 'forge', runId: `f${i}`, graded: undefined, provenDefects: undefined }))
  fs.writeFileSync(path.join(tmp, 'runs.jsonl'), runs.map((l) => JSON.stringify(l)).join('\n') + '\n')
  const grades = runs.map((r) => ({ runId: r.runId, graded: true, provenDefects: 1, graderCostUsd: 0.5 }))
  grades.push({ runId: 'f4', graded: false, error: 'grader call failed (HTTP 500)', graderCostUsd: 0 }) // a later failed re-grade
  grades[0] = { runId: 'b0', graded: false, error: 'grader output is not JSON', graderCostUsd: 0.2 }
  fs.writeFileSync(path.join(tmp, 'grades.jsonl'), grades.map((g) => JSON.stringify(g)).join('\n') + '\n')
  const cli = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'bench', 'analyze.mjs'), '--results', tmp, '--docs-dir', docs, '--resamples', '100', ...a], { encoding: 'utf8' })
  const r = cli('--publish')
  assert.notEqual(r.status, 0, 'refused')
  assert.ok(!fs.existsSync(docs))
  const s = JSON.parse(fs.readFileSync(path.join(tmp, 'summary.json'), 'utf8'))
  assert.equal(s.ungraded, 1, 'b0 has only a failed grade; f4 keeps its earlier good grade')
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('v2 analyze: a run whose measurement failed after its session blocks publishing and is counted', () => {
  const runs = []
  for (let i = 0; i < 5; i++) runs.push(line({ task: `t${i}`, arm: 'baseline' }), line({ task: `t${i}`, arm: 'forge', ...(i === 0 ? { measurementError: 'static analysis failed' } : {}) }))
  const s = analyze(runs, { protocolHash: HASH, resamples: 100 })
  assert.equal(s.measurementErrors, 1)
})
