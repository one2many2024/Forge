#!/usr/bin/env node
// analyze.mjs — protocol v2 analysis of bench/results/<dir>/runs.jsonl (PROTOCOL v2 §5, §8). Pure
// functions plus a CLI. The v1 analyser (superseded) is bench/v1/analyze.mjs.
//
//   node bench/analyze.mjs --results <dir> [--protocol bench/PROTOCOL.md] [--resamples 10000]
//        [--seed 20261216] [--publish [--docs-dir docs]]
//   node bench/analyze.mjs --no-results-page [--docs-dir docs]
//
// Reads runs.jsonl, and when present grades.jsonl (bench/grade.mjs: proven defects per run),
// human-verdicts.jsonl + human-key.json (bench/human.mjs). Always writes <dir>/summary.json and
// <dir>/BENCHMARK.md. Writes docs/ only with --publish, and refuses (exit 1, nothing in docs/) for
// calibration, partial or ungraded results. --no-results-page writes the no-results docs/BENCHMARK.md
// and removes docs/benchmark-summary.json: the state until the owner has seen the calibration.
//
// Unfinished runs (bench/lib/completion.mjs) are never scored: they are listed and counted, and a task
// with an unfinished arm has no pair. Owner verdicts are a separate section, never pooled.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bootstrapCI, mean, round } from './lib/stats.mjs'
import { protocolHashOf } from './lib/protocol.mjs'
import { isScored } from './lib/completion.mjs'
import { loadEdgeManifest } from './lib/edge.mjs'
import { humanSummary } from './lib/human.mjs'

export const SEED = 20261216
export const RESAMPLES = 10_000
export const MIN_TASKS = 5
export const PROTOCOL_VERSION = 2
export const PRIMARY = 'provenDefects'
const WITHOUT = 'baseline'
const WITH = 'forge'

const num = (x) => (x === null || x === undefined || !Number.isFinite(Number(x)) ? null : Number(x))
const PER_RUN = {
  provenDefects: (r) => num(r.provenDefects),
  hiddenPass: (r) => (typeof r.hiddenPass === 'boolean' ? (r.hiddenPass ? 1 : 0) : null),
  edgePassRate: (r) => num(r.edgePassRate),
  securityIntroduced: (r) => num(r.securityIntroduced),
  regressions: (r) => num(r.regressions),
  mutationScore: (r) => num(r.mutationScore),
  unrelatedFiles: (r) => num(r.unrelatedFiles),
  diffLines: (r) => num(r.diffLines),
  costPerRun: (r) => num(r.costUsd),
  timePerRun: (r) => (num(r.timeMs) === null ? null : r.timeMs / 60_000),
}
export const ROW_ORDER = Object.keys(PER_RUN)

export function assertProtocol(runs, hash) {
  for (const r of runs) {
    if (r.protocolVersion !== PROTOCOL_VERSION) throw new Error(`protocol version ${r.protocolVersion} on a result line (${r.task}/${r.arm}); this analyser reads protocol v${PROTOCOL_VERSION} only (v1: bench/v1/analyze.mjs)`)
    if (r.protocolHash !== hash) throw new Error(`protocol hash mismatch: ${r.task}/${r.arm} has ${String(r.protocolHash).slice(0, 12)}…, the protocol is ${hash.slice(0, 12)}…`)
  }
}

const taskMean = (runs, f) => { const xs = runs.map(f).filter((x) => x !== null); return xs.length ? mean(xs) : null }

function table(groups, { resamples, seed }) {
  const rows = {}
  for (const [k, f] of Object.entries(PER_RUN)) {
    const diffOf = (gs) => { const d = gs.map((g) => { const a = taskMean(g.without, f); const b = taskMean(g.with, f); return a === null || b === null ? null : b - a }).filter((x) => x !== null); return d.length ? mean(d) : null }
    const w = groups.map((g) => taskMean(g.without, f)).filter((x) => x !== null)
    const v = groups.map((g) => taskMean(g.with, f)).filter((x) => x !== null)
    const d = diffOf(groups)
    rows[k] = { without: round(mean(w)), with: round(mean(v)), diff: round(d), ci: d === null ? null : bootstrapCI(groups, diffOf, { resamples, seed }) }
  }
  return { nTasks: groups.length, tooFew: groups.length < MIN_TASKS, rows }
}

function groupRuns(runs) {
  const byTask = new Map()
  for (const r of runs) {
    if (!byTask.has(r.task)) byTask.set(r.task, { task: r.task, size: r.size, type: r.type, without: [], with: [] })
    const g = byTask.get(r.task)
    if (r.arm === WITHOUT) g.without.push(r)
    else if (r.arm === WITH) g.with.push(r)
  }
  return [...byTask.values()].filter((g) => g.without.length && g.with.length)
}

export function analyze(runs, { protocolHash, edgeHash = null, resamples = RESAMPLES, seed = SEED, human = null } = {}) {
  assertProtocol(runs, protocolHash)
  const scored = runs.filter(isScored)
  const unfinishedRuns = runs.filter((r) => r.status === 'unfinished').map((r) => ({ runId: r.runId || null, task: r.task, arm: r.arm, reason: r.unfinishedReason || 'unfinished' }))
  const groups = groupRuns(scored)
  const opts = { resamples, seed }
  const by = (key, values) => Object.fromEntries(values.map((v) => [v, table(groups.filter((g) => g[key] === v), opts)]).filter(([, t]) => t.nTasks > 0))
  return {
    protocolHash, protocolVersion: PROTOCOL_VERSION, edgeHash, seed, resamples,
    calibration: runs.some((r) => r.calibration), partial: runs.some((r) => r.partial),
    runs: scored.length, excluded: runs.filter((r) => r.excluded).length, unfinished: unfinishedRuns.length, unfinishedRuns,
    ungraded: scored.filter((r) => r.graded !== true).length,
    measurementErrors: scored.filter((r) => r.measurementError).length,
    forgeCapped: scored.filter((r) => r.forgeCapped).length,
    graderCostUsd: null,
    models: [...new Set(scored.flatMap((r) => r.models || []))].sort(),
    overall: table(groups, opts),
    bySize: by('size', ['S', 'M', 'L']),
    byType: by('type', ['feature', 'bugfix', 'refactor', 'security']),
    human,
  }
}

// ── rendering ────────────────────────────────────────────────────────────────
const LABELS = {
  provenDefects: '**Proven defects remaining per task** (primary)', hiddenPass: 'Hidden PR tests pass', edgePassRate: 'Frozen edge-case tests passed',
  securityIntroduced: 'Security findings introduced', regressions: 'Regressions (existing tests)', mutationScore: 'Mutation score of the tests added',
  unrelatedFiles: 'Unrelated files changed', diffLines: 'Diff size (code lines)', costPerRun: 'Cost per run', timePerRun: 'Time per run',
}
const KIND = { provenDefects: 'num', hiddenPass: 'pct', edgePassRate: 'pct', securityIntroduced: 'num', regressions: 'num', mutationScore: 'pct', unrelatedFiles: 'num', diffLines: 'num', costPerRun: 'usd', timePerRun: 'min' }
const DASH = '—'
export function fmt(kind, x, signed = false) {
  if (x === null || x === undefined || !Number.isFinite(x)) return DASH
  const s = signed && x > 0 ? '+' : ''
  if (kind === 'pct') return `${s}${Math.round(x * 100)}${signed ? ' pp' : '%'}`
  if (kind === 'usd') return `${signed && x < 0 ? '−' : s}$${Math.abs(x).toFixed(2)}`
  if (kind === 'min') return `${s}${x.toFixed(1)} min`
  return `${s}${x.toFixed(2)}`
}
const ciIncludesZero = (ci) => !Array.isArray(ci) || !(Number.isFinite(ci[0]) && Number.isFinite(ci[1])) || (ci[0] <= 0 && ci[1] >= 0)
export function headline(s) {
  const r = s.overall.rows[PRIMARY]
  const n = s.overall.nTasks
  if (!r || !Number.isFinite(r.diff) || ciIncludesZero(r.ci)) return `Proven defects remaining per task: no clear difference (${n} tasks${r && Number.isFinite(r.diff) ? `; difference ${fmt('num', r.diff, true)}, ${Array.isArray(r.ci) ? `95% CI ${fmt('num', r.ci[0], true)} to ${fmt('num', r.ci[1], true)}` : '95% CI not computable'}` : ''}).`
  return `Proven defects remaining per task: ${r.diff < 0 ? 'fewer' : 'more'} with Forge (difference ${fmt('num', r.diff, true)}, 95% CI ${fmt('num', r.ci[0], true)} to ${fmt('num', r.ci[1], true)}, ${n} tasks).`
}
function rows(t) {
  const L = ['| Metric | Without Forge | With Forge | Difference (95% CI) |', '|---|---|---|---|']
  for (const k of ROW_ORDER) {
    const r = t.rows[k]
    const d = r.diff === null ? DASH : `${fmt(KIND[k], r.diff, true)}${r.ci ? ` (${fmt(KIND[k], r.ci[0], true)} to ${fmt(KIND[k], r.ci[1], true)})` : ' (95% CI not computable)'}`
    L.push(`| ${LABELS[k]} | ${fmt(KIND[k], r.without)} | ${fmt(KIND[k], r.with)} | ${d} |`)
  }
  return (t.tooFew ? `_Too few tasks (${t.nTasks} < ${MIN_TASKS}); shown for completeness, not for conclusions._\n\n` : '') + L.join('\n')
}
export function renderMarkdown(s, { date = null } = {}) {
  const L = ['# Forge value benchmark (protocol v2)', '']
  if (s.calibration) L.push('**CALIBRATION — not published results.**', '')
  if (s.partial) L.push('**PARTIAL — the run stopped at its total-budget ceiling.**', '')
  L.push(headline(s), '')
  L.push(`Generated by \`bench/analyze.mjs\` from \`runs.jsonl\`${date ? ` (${date})` : ''}; never hand-edited. Protocol \`bench/PROTOCOL.md\` (v2), SHA-256 \`${s.protocolHash}\`${s.edgeHash ? `; frozen edge-case tests SHA-256 \`${s.edgeHash}\`` : ''}.`)
  L.push(`Runs scored: ${s.runs}; unfinished (never scored): ${s.unfinished}; excluded (infrastructure): ${s.excluded}; ungraded: ${s.ungraded}; measurement failed: ${s.measurementErrors}. Grader cost: ${fmt('usd', s.graderCostUsd)}.`)
  if (s.unfinishedRuns.length) L.push(`Unfinished: ${s.unfinishedRuns.map((u) => `${u.task}/${u.arm} (${u.reason})`).join('; ')}.`)
  L.push('Proven defects: claimed by a blinded grader from a different model family and counted only when a test proves them (fails on the result, passes on the reference) in a container with no network; unproven claims are never scored.')
  L.push('', `## Overall (${s.overall.nTasks} tasks)`, '', rows(s.overall))
  for (const [k, t] of Object.entries(s.bySize)) L.push('', `## By size: ${k} (${t.nTasks} tasks)`, '', rows(t))
  for (const [k, t] of Object.entries(s.byType)) L.push('', `## By type: ${k} (${t.nTasks} tasks)`, '', rows(t))
  L.push('', "## Owner's verdicts (human)", '')
  if (s.human) L.push(`${s.human.label}: would merge the Forge result ${s.human.wouldMergeForge}, the plain-session result ${s.human.wouldMergeBaseline}, both ${s.human.both}, neither ${s.human.neither}.`)
  else L.push('Not collected yet.')
  L.push('')
  return L.join('\n')
}

// The page docs/BENCHMARK.md shows until the owner has seen the calibration: no figures at all.
export function renderNoResults({ protocolHash, edgeHash }) {
  return [
    '# Forge value benchmark',
    '',
    '**No results are published.** Protocol v2 is pre-registered and has not been run yet.',
    '',
    '## Protocol v2 (pre-registered)',
    '',
    'The question is the quality of the result, not only whether the hidden tests pass. The primary metric is **proven defects remaining per task**: a blinded grader from a different model family reviews each final diff, and a claimed defect counts only when the grader proves it with a test that fails on the result and passes on the task\'s reference solution, run in a container with no network. Secondary: hidden PR tests, frozen edge-case tests, security findings introduced, regressions, mutation score of the tests each arm added, unrelated files and diff size, cost and time. The owner\'s own verdicts on blinded pairs are a separate metric.',
    '',
    `Protocol: [\`bench/PROTOCOL.md\`](../bench/PROTOCOL.md), SHA-256 \`${protocolHash}\`.`,
    `Frozen edge-case tests: \`bench/edge/MANIFEST.json\`, SHA-256 \`${edgeHash}\`.`,
    '',
    '## Protocol v1 results: superseded',
    '',
    'The v1 results (the pilot and the preliminary run under the dated amendment) are superseded and are not a measure of Forge: no Forge run finished its process. Each stopped at the per-run cap or when the headless session stopped the background Workflow, and the run read its API key from the wrong place. See [`bench/SUPERSEDED.md`](../bench/SUPERSEDED.md). They stay in `bench/results/` unchanged and are not re-analysed under v2.',
    '',
    'Generated by `bench/analyze.mjs --no-results-page`; never hand-edited.',
    '',
  ].join('\n')
}

// ── CLI ──────────────────────────────────────────────────────────────────────
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l)) : [])

function main(argv) {
  const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d }
  const here = path.dirname(fileURLToPath(import.meta.url))
  const protoFile = arg('--protocol', path.join(here, 'PROTOCOL.md'))
  const hash = protocolHashOf(fs.readFileSync(protoFile, 'utf8'))
  let edge = null
  try { edge = loadEdgeManifest(here).hash } catch { /* no manifest yet */ }
  const docs = path.resolve(arg('--docs-dir', path.join(here, '..', 'docs')))
  if (argv.includes('--no-results-page')) {
    fs.mkdirSync(docs, { recursive: true })
    fs.writeFileSync(path.join(docs, 'BENCHMARK.md'), renderNoResults({ protocolHash: hash, edgeHash: edge }))
    fs.rmSync(path.join(docs, 'benchmark-summary.json'), { force: true })
    console.log(`[analyze] wrote the no-results page ${docs}/BENCHMARK.md; no benchmark summary is published`)
    return 0
  }
  const dir = arg('--results', null)
  if (!dir) { console.error('usage: analyze.mjs --results <dir> [--publish] | --no-results-page'); return 2 }
  // A run is graded only by a grade line that says so (the last such line wins); a run with only
  // failed grade lines is ungraded, which makes the result unpublishable. Grader spend counts every line.
  const gradeLines = readJsonl(path.join(dir, 'grades.jsonl'))
  const good = new Map()
  const tried = new Set()
  for (const g of gradeLines) { tried.add(g.runId); if (g.graded === true) good.set(g.runId, g) }
  const graderSpend = gradeLines.reduce((t, g) => t + (Number(g.graderCostUsd) || 0), 0)
  const runs = readJsonl(path.join(dir, 'runs.jsonl')).map((r) => {
    const g = good.get(r.runId)
    if (g) return { ...r, graded: true, provenDefects: g.provenDefects, unprovenClaims: g.unprovenClaims }
    return tried.has(r.runId) ? { ...r, graded: false } : r
  })
  let human = null
  const keyFile = path.join(dir, 'human-key.json')
  if (fs.existsSync(keyFile)) { const v = readJsonl(path.join(dir, 'human-verdicts.jsonl')); if (v.length) human = humanSummary(v, JSON.parse(fs.readFileSync(keyFile, 'utf8'))) }
  let s
  try { s = analyze(runs, { protocolHash: hash, edgeHash: edge, human, resamples: Number(arg('--resamples', RESAMPLES)), seed: Number(arg('--seed', SEED)) }) } catch (e) {
    console.error(`[analyze] ${e.message}`); return 1
  }
  if (gradeLines.length) s = { ...s, graderCostUsd: round(graderSpend) }
  const date = path.basename(path.resolve(dir))
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ date, ...s }, null, 2) + '\n')
  fs.writeFileSync(path.join(dir, 'BENCHMARK.md'), renderMarkdown(s, { date }))
  if (!argv.includes('--publish')) { console.log(`[analyze] wrote ${dir}/summary.json and ${dir}/BENCHMARK.md (not published: no --publish)`); return 0 }
  const why = s.calibration ? 'calibration results' : s.partial ? 'partial results' : s.ungraded ? `${s.ungraded} completed run(s) not graded`
    : s.measurementErrors ? `${s.measurementErrors} completed run(s) whose measurement failed` : null
  if (why) { console.error(`[analyze] refusing to publish ${why}; nothing written to docs/`); return 1 }
  fs.mkdirSync(docs, { recursive: true })
  fs.writeFileSync(path.join(docs, 'benchmark-summary.json'), JSON.stringify({ date, ...s }, null, 2) + '\n')
  fs.writeFileSync(path.join(docs, 'BENCHMARK.md'), renderMarkdown(s, { date }))
  console.log(`[analyze] published ${docs}/benchmark-summary.json and ${docs}/BENCHMARK.md`)
  return 0
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)))
