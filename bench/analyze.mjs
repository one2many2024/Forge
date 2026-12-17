#!/usr/bin/env node
// analyze.mjs — pure analysis of bench/results/<date>/runs.jsonl (PROTOCOL §5, §9).
//
//   node bench/analyze.mjs --results <dir> [--protocol bench/PROTOCOL.md] [--amendment <file>]
//                          [--docs-dir docs] [--no-docs] [--resamples 10000] [--seed 20261216]
//
// --amendment: a dated protocol amendment (e.g. bench/PROTOCOL-AMENDMENT-2026-12-17.md). Lines that
// carry an amendmentHash are refused unless the amendment is given and its hash matches.
//
// Always writes <dir>/summary.json. Writes docs/benchmark-summary.json and docs/BENCHMARK.md only
// for complete, non-pilot results: pilot or partial numbers are never published. Refuses (exit 1,
// nothing written) when any line's protocolHash differs from the protocol file's hash.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bootstrapCI, mean, round } from './lib/stats.mjs'
import { protocolHashOf } from './lib/protocol.mjs'
import { sessionOutcome } from './lib/runner.mjs'

export const SEED = 20261216
export const RESAMPLES = 10_000
export const MIN_TASKS = 5
// A run below the protocol's full scale (>= 30 tasks, the default 3 repeats) is preliminary.
export const FULL_TASKS = 30
export const FULL_REPEATS = 3
export const NO_CLEAR_DIFFERENCE = 'no clear difference yet'
const WITHOUT = 'baseline'
const WITH = 'forge'

export { protocolHashOf }

export function assertProtocol(runs, hash) {
  for (const r of runs) {
    if (!r.protocolHash) throw new Error(`protocol hash missing on a result line (${r.task}/${r.arm})`)
    if (r.protocolHash !== hash) throw new Error(`protocol hash mismatch: ${r.task}/${r.arm} has ${r.protocolHash.slice(0, 12)}…, the protocol is ${hash.slice(0, 12)}…`)
  }
}

export function assertAmendment(runs, hash) {
  for (const r of runs) {
    if (!hash) { if (r.amendmentHash) throw new Error(`result lines carry an amendment hash (${r.amendmentHash.slice(0, 12)}…): pass --amendment <file>`); continue }
    if (!r.amendmentHash) throw new Error(`amendment hash missing on a result line (${r.task}/${r.arm})`)
    if (r.amendmentHash !== hash) throw new Error(`amendment hash mismatch: ${r.task}/${r.arm} has ${r.amendmentHash.slice(0, 12)}…, the amendment is ${hash.slice(0, 12)}…`)
  }
}

// preliminaryLabel({ nTasks, repeats }) -> { label, short } below full scale, else null.
export function preliminaryLabel({ nTasks, repeats }) {
  if (nTasks >= FULL_TASKS && repeats >= FULL_REPEATS) return null
  return { label: `Preliminary: n=${nTasks}, ${repeats} repeat${repeats === 1 ? '' : 's'}`, short: `preliminary, n=${nTasks}` }
}

const ciIncludesZero = (ci) => !Array.isArray(ci) || !(Number.isFinite(ci[0]) && Number.isFinite(ci[1])) || (ci[0] <= 0 && ci[1] >= 0)

// headline(summary) -> the one sentence about the primary metric. "no clear difference yet" whenever
// the 95% CI of the first-run-success difference includes zero or is missing; otherwise higher or
// lower with Forge, with the interval. Never "Forge is better".
export function headline(s) {
  const r = s.overall && s.overall.rows && s.overall.rows.firstRunSuccess
  const n = s.overall ? s.overall.nTasks : 0
  const pp = (x) => fmt('pct', x, true)
  const detail = r && Number.isFinite(r.diff)
    ? ` (difference ${pp(r.diff)}, ${Array.isArray(r.ci) && Number.isFinite(r.ci[0]) ? `95% CI ${pp(r.ci[0])} to ${pp(r.ci[1])}` : '95% CI not computable'}, ${n} tasks)`
    : ` (${n} tasks)`
  if (!r || !Number.isFinite(r.diff) || ciIncludesZero(r.ci)) return `First-run success: ${NO_CLEAR_DIFFERENCE}${detail}.`
  return `First-run success: first-run success was ${r.diff > 0 ? 'higher' : 'lower'} with Forge${detail}.`
}

// reclassifyFromSessions(runs, sessions) -> { runs, reclassified }. `sessions` maps a runId to the
// recorded final result of each of its sessions (`claude -p --output-format json`). A run with any
// session that the runner's own rule (sessionOutcome) calls infrastructure is excluded, as PROTOCOL §7
// says it should have been. New objects are returned; the input lines are not changed.
export function reclassifyFromSessions(runs, sessions = {}) {
  const reclassified = []
  const out = runs.map((r) => {
    if (r.excluded || !r.runId || !Array.isArray(sessions[r.runId])) return r
    const hit = sessions[r.runId].map((j) => sessionOutcome(j, Infinity).infra).find(Boolean)
    if (!hit) return r
    reclassified.push({ runId: r.runId, task: r.task, arm: r.arm, recordedSuccess: !!r.success, infra: hit })
    return { ...r, excluded: true, infra: `reclassified from the recorded session results: ${hit}` }
  })
  return { runs: out, reclassified }
}

// Ratio metrics: total over runs / number of successful runs (null when there are none).
export function costPerSuccess(runs) { return ratio(runs, (r) => r.costUsd) }
const timePerSuccess = (runs) => ratio(runs, (r) => (r.timeMs ?? 0) / 60_000)
function ratio(runs, val) {
  const wins = runs.filter((r) => r.success).length
  if (!wins) return null
  return runs.reduce((s, r) => s + (Number(val(r)) || 0), 0) / wins
}

// Per-run metrics averaged within a task, then across tasks (paired by task).
const PER_RUN = {
  firstRunSuccess: (r) => (r.success ? 1 : 0),
  successWithin3: (r) => ((r.successWithin3 ?? r.success) ? 1 : 0),
  hiddenPassRate: (r) => Number(r.hiddenPassRate) || 0,
  regressionsPerRun: (r) => Number(r.regressions) || 0,
  costPerRun: (r) => Number(r.costUsd) || 0,
  modelGraded: (r) => (Number.isFinite(r.quality) ? r.quality : null),
}
const RATIO = { costPerSuccess, timePerSuccess }
export const ROW_ORDER = ['firstRunSuccess', 'successWithin3', 'hiddenPassRate', 'regressionsPerRun', 'costPerRun', 'costPerSuccess', 'timePerSuccess', 'modelGraded']

function taskMean(runs, f) {
  const xs = runs.map(f).filter((x) => x !== null)
  return xs.length ? mean(xs) : null
}

// groups: [{ task, without: [runs], with: [runs] }] — only tasks with both arms.
function table(groups, { resamples, seed }) {
  const rows = {}
  const ci = (stat) => bootstrapCI(groups, stat, { resamples, seed })
  for (const [k, f] of Object.entries(PER_RUN)) {
    const w = groups.map((g) => taskMean(g.without, f))
    const v = groups.map((g) => taskMean(g.with, f))
    const pairs = groups.map((g, i) => (w[i] === null || v[i] === null ? null : v[i] - w[i])).filter((x) => x !== null)
    const diffOf = (gs) => mean(gs.map((g) => { const a = taskMean(g.without, f); const b = taskMean(g.with, f); return a === null || b === null ? null : b - a }).filter((x) => x !== null))
    rows[k] = {
      without: round(mean(w.filter((x) => x !== null))),
      with: round(mean(v.filter((x) => x !== null))),
      diff: round(mean(pairs)),
      ci: pairs.length ? ci(diffOf) : null,
    }
  }
  for (const [k, f] of Object.entries(RATIO)) {
    const all = (gs, side) => gs.flatMap((g) => g[side])
    const diffOf = (gs) => { const a = f(all(gs, 'without')); const b = f(all(gs, 'with')); return a === null || b === null ? null : b - a }
    const without = f(all(groups, 'without'))
    const withF = f(all(groups, 'with'))
    rows[k] = { without: round(without), with: round(withF), diff: round(diffOf(groups)), ci: without === null || withF === null ? null : ci(diffOf) }
  }
  return { nTasks: groups.length, tooFew: groups.length < MIN_TASKS, rows }
}

function groupRuns(runs) {
  const byTask = new Map()
  for (const r of runs) {
    if (!byTask.has(r.task)) byTask.set(r.task, { task: r.task, size: r.size, type: r.type, postCutoff: !!r.postCutoff, without: [], with: [] })
    const g = byTask.get(r.task)
    if (r.arm === WITHOUT) g.without.push(r)
    else if (r.arm === WITH) g.with.push(r)
  }
  return [...byTask.values()].filter((g) => g.without.length && g.with.length)
}

export function analyze(runs, { protocolHash, amendmentHash = null, resamples = RESAMPLES, seed = SEED } = {}) {
  assertProtocol(runs, protocolHash)
  assertAmendment(runs, amendmentHash)
  const counted = runs.filter((r) => !r.excluded)
  const groups = groupRuns(counted)
  const opts = { resamples, seed }
  const by = (key, values) => Object.fromEntries(values.map((v) => [v, table(groups.filter((g) => g[key] === v), opts)]).filter(([, t]) => t.nTasks > 0))
  const repeats = counted.length ? Math.max(...counted.map((r) => Number(r.repeat) || 1)) : 0
  return {
    protocolHash,
    amendmentHash,
    repeats,
    preliminary: preliminaryLabel({ nTasks: groups.length, repeats }),
    seed,
    resamples,
    pilot: runs.some((r) => r.pilot),
    partial: runs.some((r) => r.partial),
    runs: counted.length,
    excluded: runs.length - counted.length,
    stoppedByBudget: counted.filter((r) => r.cutByBudget).length,
    models: [...new Set(counted.flatMap((r) => r.models || []))].sort(),
    versions: { forge: [...new Set(counted.map((r) => r.forgeVersion).filter(Boolean))], claudeCode: [...new Set(counted.map((r) => r.claudeCodeVersion).filter(Boolean))] },
    overall: table(groups, opts),
    bySize: by('size', ['S', 'M', 'L']),
    byType: by('type', ['feature', 'bugfix', 'refactor', 'security']),
    byCutoff: { pre: table(groups.filter((g) => !g.postCutoff), opts), post: table(groups.filter((g) => g.postCutoff), opts) },
  }
}

// ── rendering ────────────────────────────────────────────────────────────────
const LABELS = {
  firstRunSuccess: '**First-run success**', successWithin3: 'Success within 3 sessions', hiddenPassRate: 'Hidden-test pass rate',
  regressionsPerRun: 'Regressions per run', costPerRun: 'Cost per run', costPerSuccess: '**Cost per successful task**',
  timePerSuccess: 'Time per successful task', modelGraded: 'Model-graded quality (labelled)',
}
const KIND = { firstRunSuccess: 'pct', successWithin3: 'pct', hiddenPassRate: 'pct', regressionsPerRun: 'num', costPerRun: 'usd', costPerSuccess: 'usd', timePerSuccess: 'min', modelGraded: 'num' }
const DASH = '—'
export function fmt(kind, x, signed = false) {
  if (x === null || x === undefined || !Number.isFinite(x)) return DASH
  const s = signed && x > 0 ? '+' : ''
  if (kind === 'pct') return `${s}${Math.round(x * 100)}${signed ? ' pp' : '%'}`
  if (kind === 'usd') return `${signed && x < 0 ? '−' : s}$${Math.abs(x).toFixed(2)}`
  if (kind === 'min') return `${s}${x.toFixed(1)} min`
  return `${s}${x.toFixed(2)}`
}
function renderTable(t) {
  if (t.tooFew) return `_Too few tasks (${t.nTasks} < ${MIN_TASKS}); shown for completeness, not for conclusions._\n\n${rows(t)}`
  return rows(t)
}
function rows(t) {
  const L = ['| Metric | Without Forge | With Forge | Difference (95% CI) |', '|---|---|---|---|']
  for (const k of ROW_ORDER) {
    const r = t.rows[k]
    const d = r.diff === null ? DASH : `${fmt(KIND[k], r.diff, true)}${r.ci ? ` (${fmt(KIND[k], r.ci[0], true)} to ${fmt(KIND[k], r.ci[1], true)})` : ' (95% CI not computable)'}`
    L.push(`| ${LABELS[k]} | ${fmt(KIND[k], r.without)} | ${fmt(KIND[k], r.with)} | ${d} |`)
  }
  return L.join('\n')
}
export function renderMarkdown(s, { date = null } = {}) {
  const L = ['# Forge value benchmark', '']
  if (s.preliminary) L.push(`**${s.preliminary.label}** (below the protocol's full scale of ${FULL_TASKS} tasks × ${FULL_REPEATS} repeats). The confidence intervals are wide at this size; read them, not the point estimates.`, '')
  L.push(headline(s), '')
  L.push(`Generated by \`bench/analyze.mjs\` from \`runs.jsonl\`${date ? ` (${date})` : ''}; never hand-edited. Protocol \`bench/PROTOCOL.md\`, SHA-256 \`${s.protocolHash}\`${s.amendmentHash ? `; amendment ${s.amendment ? `\`${s.amendment}\`` : ''} SHA-256 \`${s.amendmentHash}\`` : ''}.`)
  L.push(`Models: ${s.models.join(', ') || DASH}. Runs counted: ${s.runs}; excluded (infrastructure): ${s.excluded}; stopped by the budget cap: ${s.stoppedByBudget}.`)
  if (s.reclassified && s.reclassified.length) L.push(`Excluded as infrastructure after the run, re-derived from the recorded session results with the runner's rule (\`runs.jsonl\` is unchanged): ${s.reclassified.map((r) => `${r.task}/${r.arm}`).join(', ')}. ${String(s.reclassified[0].infra).replace(/\.+$/, '')}.`)
  L.push(`95% CIs: percentile bootstrap over tasks, ${s.resamples} resamples, seed ${s.seed}. Cost is transcript usage × the pinned \`bench/prices.json\`: an API list-price estimate, not a bill.`)
  if (s.pilot) L.push('', '**PILOT — not published results.**')
  if (s.partial) L.push('', '**PARTIAL — the run stopped at its budget cap.**')
  L.push('', `## Overall (${s.overall.nTasks} tasks)`, '', renderTable(s.overall))
  for (const [k, t] of Object.entries(s.bySize)) L.push('', `## By size: ${k} (${t.nTasks} tasks)`, '', renderTable(t))
  for (const [k, t] of Object.entries(s.byType)) L.push('', `## By type: ${k} (${t.nTasks} tasks)`, '', renderTable(t))
  L.push('', `## Merged after the training cutoff (${s.byCutoff.post.nTasks} tasks)`, '', s.byCutoff.post.nTasks ? renderTable(s.byCutoff.post) : '_No such task in this run._')
  L.push('', `## Merged before the training cutoff (${s.byCutoff.pre.nTasks} tasks)`, '', renderTable(s.byCutoff.pre))
  L.push('', 'Model-graded quality is scored by a model, not measured; it is never pooled with the measured rows.', '')
  return L.join('\n')
}

// ── CLI ──────────────────────────────────────────────────────────────────────
function main(argv) {
  const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d }
  const here = path.dirname(fileURLToPath(import.meta.url))
  const dir = arg('--results', null)
  if (!dir) { console.error('usage: analyze.mjs --results <dir> [--protocol <file>] [--docs-dir <dir>] [--no-docs]'); return 2 }
  const protoFile = arg('--protocol', path.join(here, 'PROTOCOL.md'))
  const hash = protocolHashOf(fs.readFileSync(protoFile, 'utf8'))
  const amendFile = arg('--amendment', null)
  const amendmentHash = amendFile ? protocolHashOf(fs.readFileSync(amendFile, 'utf8')) : null
  let runs = fs.readFileSync(path.join(dir, 'runs.jsonl'), 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l))
  const sessDir = arg('--sessions', null)
  let reclassified = []
  if (sessDir) {
    const sessions = {}
    for (const f of fs.readdirSync(sessDir).filter((x) => x.endsWith('.jsonl'))) {
      sessions[f.replace(/\.jsonl$/, '')] = fs.readFileSync(path.join(sessDir, f), 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l))
    }
    const rc = reclassifyFromSessions(runs, sessions)
    runs = rc.runs
    reclassified = rc.reclassified
  }
  let s
  try { s = analyze(runs, { protocolHash: hash, amendmentHash, resamples: Number(arg('--resamples', RESAMPLES)), seed: Number(arg('--seed', SEED)) }) } catch (e) {
    console.error(`[analyze] ${e.message}`); return 1
  }
  const date = path.basename(path.resolve(dir))
  if (amendFile) s = { ...s, amendment: `bench/${path.basename(amendFile)}` }
  if (sessDir) s = { ...s, reclassified }
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ date, ...s }, null, 2) + '\n')
  fs.writeFileSync(path.join(dir, 'BENCHMARK.md'), renderMarkdown(s, { date }))
  if (argv.includes('--no-docs')) { console.log(`[analyze] wrote ${dir}/summary.json`); return 0 }
  if (s.pilot || s.partial) {
    console.log(`[analyze] ${s.pilot ? 'pilot' : 'partial'} results: wrote ${dir}/summary.json only; nothing is published to docs/.`)
    return 0
  }
  const docs = arg('--docs-dir', path.join(here, '..', 'docs'))
  fs.mkdirSync(docs, { recursive: true })
  fs.writeFileSync(path.join(docs, 'benchmark-summary.json'), JSON.stringify({ date, ...s }, null, 2) + '\n')
  fs.writeFileSync(path.join(docs, 'BENCHMARK.md'), renderMarkdown(s, { date }))
  console.log(`[analyze] wrote ${dir}/summary.json, ${docs}/benchmark-summary.json and ${docs}/BENCHMARK.md`)
  return 0
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)))
