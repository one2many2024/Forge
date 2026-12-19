// Protocol v2 (owner decision 2026-12-17) — a Forge run must complete; unfinished runs are never
// scored; there is no per-run cap.
//
// Why the 2026-12-17 Forge runs stopped: headless `claude -p` stops background tasks 10 minutes after
// the last turn ("Set CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0 to wait indefinitely", in each session's
// stderr), and /forge:ship runs its arc as a background Workflow. v2 sets that variable to 0 in every
// session and decides completion from Forge's own run state: the Workflow state file Claude Code
// writes under <config>/projects/<proj>/<session>/workflows/<runId>.json. Exit codes are not evidence.
//
// @mutation-verified (2026-12-17, Windows; each mutation applied alone, this file run, then restored and re-run: 0 fail)
// - completion.mjs forgeCompletion without the not-completed check: 2 failed, "a Forge run completes only when ..." and "exit status and the session result are not evidence ...".
// - container.mjs CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS removed: 1 failed, "the 10-minute background-task ceiling is switched off ...".
// - completion.mjs isScored ignoring status: 1 failed, "unfinished runs are never scored ...".
// - runner.mjs runAll handing each run Math.min(remaining, 4): 1 failed, "no per-run cap — each run is handed the whole remaining ceiling".
// - run.mjs --run-cap-usd refusal disabled: 1 failed, "run.mjs has no per-run cap option and refuses the old one".
// - completion.mjs runStatus treating every arm as the baseline (no Workflow check): 1 failed, "exit status and the session result are not evidence ...".
// - runner.mjs runAll partial only on skipped runs: 1 failed, "a run cut by the ceiling marks the results partial ...".
// - runner.mjs quality-hook failure rethrown: 1 failed, "a failure after a completed session is recorded on the run ...".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { workflowStates, forgeCompletion, runStatus, isScored } from '../bench/lib/completion.mjs'
import { runAll, claudeArgs } from '../bench/lib/runner.mjs'
import { containerEnv } from '../bench/lib/container.mjs'
import { analyze } from '../bench/analyze.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const RUN = fs.readFileSync(path.join(ROOT, 'bench', 'run.mjs'), 'utf8')

const wf = (o) => ({ runId: 'wf_1', workflowName: 'forge-ship', scriptPath: '/opt/forge/workflows/forge-auto.js', timestamp: '2026-12-18T00:00:00Z', ...o })
const doneResult = { prUrl: null, gateGreen: true, bench: true, aborted: false }
const session = (o = {}) => ({ type: 'result', subtype: 'success', is_error: false, session_id: 's1', total_cost_usd: 1, terminal_reason: 'completed', ...o })

function configDirWith(states) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-v2-cfg-'))
  const w = path.join(dir, 'projects', '-work-repo', 's1', 'workflows')
  fs.mkdirSync(w, { recursive: true })
  states.forEach((s, i) => fs.writeFileSync(path.join(w, `${s.runId || `wf_${i}`}.json`), JSON.stringify({ script: 'export const meta = {}', ...s })))
  return dir
}

test('v2 completion: the 10-minute background-task ceiling is switched off in every session', () => {
  assert.equal(containerEnv().CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS, '0')
})

test('v2 completion: workflowStates reads the Workflow state files of the run config dir (script dropped)', () => {
  const dir = configDirWith([wf({ status: 'completed', result: doneResult })])
  const s = workflowStates(dir)
  assert.equal(s.length, 1)
  assert.equal(s[0].status, 'completed')
  assert.equal(s[0].workflowName, 'forge-ship')
  assert.equal(s[0].script, undefined)
  assert.deepEqual(workflowStates(path.join(dir, 'nope')), [])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('v2 completion: a Forge run completes only when its forge-ship Workflow says completed with a bench result', () => {
  assert.equal(forgeCompletion([wf({ status: 'completed', result: doneResult })]).completed, true)
  const cases = [
    [[], /no forge-ship workflow/],
    [[wf({ status: 'killed', result: null, error: 'Error: Workflow aborted' })], /killed/],
    [[wf({ status: 'running', result: null })], /running/],
    [[wf({ status: 'completed', result: null })], /no result/],
    [[wf({ status: 'completed', result: { ...doneResult, bench: false } })], /bench/],
    [[wf({ status: 'completed', result: doneResult }), wf({ runId: 'wf_2', status: 'killed', result: null })], /killed/],
    [[wf({ workflowName: 'other', scriptPath: '/x.js', status: 'completed', result: doneResult })], /no forge-ship workflow/],
  ]
  for (const [states, why] of cases) {
    const c = forgeCompletion(states)
    assert.equal(c.completed, false, JSON.stringify(states))
    assert.match(c.reason, why)
  }
  // Forge's own ceilings (MAX_AGENTS / MAX_BUDGET) end the arc by design: completed, and recorded.
  const own = forgeCompletion([wf({ status: 'completed', result: { ...doneResult, aborted: true, cappedReason: 'MAX_AGENTS (60)' } })])
  assert.equal(own.completed, true)
  assert.equal(own.forgeCapped, 'MAX_AGENTS (60)')
})

test('v2 completion: exit status and the session result are not evidence of a finished Forge run', () => {
  // The 2026-12-17 shape: the main loop says success, the Workflow was killed afterwards.
  const st = runStatus({ arm: 'forge', session: session(), states: [wf({ status: 'killed', result: null })] })
  assert.equal(st.status, 'unfinished')
  assert.match(st.reason, /killed/)
  assert.equal(runStatus({ arm: 'forge', session: session(), states: [wf({ status: 'completed', result: doneResult })] }).status, 'completed')
})

test('v2 completion: the ceiling, the time limit, a missing result or an error make a run unfinished, in both arms', () => {
  const ok = [wf({ status: 'completed', result: doneResult })]
  for (const arm of ['baseline', 'forge']) {
    assert.match(runStatus({ arm, session: session(), states: ok, ceilingHit: true }).reason, /ceiling/)
    assert.match(runStatus({ arm, session: session(), states: ok, timedOut: true }).reason, /time limit/)
    assert.match(runStatus({ arm, session: null, states: ok }).reason, /no session result/)
    assert.equal(runStatus({ arm, session: session({ subtype: 'error_max_turns', is_error: true }), states: ok }).status, 'unfinished')
  }
  assert.equal(runStatus({ arm: 'baseline', session: session(), states: [] }).status, 'completed', 'the baseline has no Workflow')
})

test('v2 scoring: unfinished runs are never scored — not in any metric, not in a pair — and they are counted', () => {
  const base = { protocolHash: 'h', protocolVersion: 2, size: 'S', type: 'bugfix', status: 'completed', costUsd: 1, timeMs: 60_000, provenDefects: 0, graded: true }
  const runs = []
  for (let i = 0; i < 6; i++) {
    runs.push({ ...base, task: `t${i}`, arm: 'baseline', runId: `b${i}`, provenDefects: 2 })
    runs.push({ ...base, task: `t${i}`, arm: 'forge', runId: `f${i}`, provenDefects: 1 })
  }
  runs.push({ ...base, task: 't6', arm: 'baseline', runId: 'b6', provenDefects: 0 })
  runs.push({ ...base, task: 't6', arm: 'forge', runId: 'f6', status: 'unfinished', unfinishedReason: 'forge-ship workflow killed', provenDefects: 99, costUsd: 50 })
  assert.equal(isScored(runs.at(-1)), false)
  const s = analyze(runs, { protocolHash: 'h', resamples: 200 })
  assert.equal(s.unfinished, 1)
  assert.equal(s.overall.nTasks, 6, 'the task with an unfinished arm has no pair')
  assert.equal(s.overall.rows.provenDefects.with, 1)
  assert.equal(s.overall.rows.costPerRun.with, 1, 'its cost is not in the cost row either')
  assert.ok(s.unfinishedRuns.some((u) => u.runId === 'f6' && /killed/.test(u.reason)))
})

test('v2 budget: no per-run cap — each run is handed the whole remaining ceiling', async () => {
  const seen = []
  const plan = [1, 2, 3].map((i) => ({ task: { id: `t${i}` }, arm: 'forge', repeat: 1, order: 1 }))
  await runAll({ plan, budgetUsd: 100, execRun: async (p, { maxUsd }) => { seen.push(maxUsd); return { spentUsdTotal: 30, costUsdTotal: 30 } } })
  assert.deepEqual(seen, [100, 70, 40])
  const a = claudeArgs({ arm: 'forge', prompt: 'x', model: 'm', effort: 'high', maxUsd: 40, pluginDirs: [] })
  assert.equal(a[a.indexOf('--max-budget-usd') + 1], '40', 'the session guard is the remaining total ceiling')
})

test('v2 budget: run.mjs has no per-run cap option and refuses the old one', () => {
  assert.doesNotMatch(RUN, /Math\.min\(\s*maxUsd\s*,/, 'nothing lowers the session guard below the remaining ceiling')
  assert.doesNotMatch(RUN, /arg\(\s*'--run-cap-usd'/, 'the per-run cap option is not read')
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bench', 'run.mjs'), '--tasks', 'ufo-287', '--ceiling-usd', '60', '--run-cap-usd', '4'], { encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH, Path: process.env.Path, SystemRoot: process.env.SystemRoot } })
  assert.equal(r.status, 2)
  assert.match(r.stderr, /no per-run cap/i)
  const b = spawnSync(process.execPath, [path.join(ROOT, 'bench', 'run.mjs'), '--tasks', 'ufo-287', '--budget-usd', '60'], { encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH, Path: process.env.Path, SystemRoot: process.env.SystemRoot } })
  assert.equal(b.status, 2)
  assert.match(b.stderr, /--ceiling-usd/)
})

// Review findings (2026-12-17), test-first.
test('v2 budget: a run cut by the ceiling marks the results partial, even when it was the last one', async () => {
  const plan = [1, 2].map((i) => ({ task: { id: `t${i}` }, arm: 'forge', repeat: 1, order: 1 }))
  const out = await runAll({ plan, budgetUsd: 10, execRun: async (p) => (p.task.id === 't2' ? { status: 'unfinished', cutByBudget: true, spentUsdTotal: 9 } : { status: 'completed', spentUsdTotal: 1 }) })
  assert.equal(out.skipped, 0)
  assert.equal(out.partial, true)
  assert.ok(out.results.every((r) => r.partial === true))
})

test('v2 measurement: a failure after a completed session is recorded on the run, never turned into an infra re-run', async () => {
  const { runOne } = await import('../bench/lib/runner.mjs')
  const { execFileSync } = await import('node:child_process')
  const crypto = (await import('node:crypto')).default
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-v2-meas-'))
  const g = (...a) => execFileSync('git', a, { cwd: src, stdio: 'pipe' }).toString().trim()
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't')
  fs.mkdirSync(path.join(src, 'test'))
  fs.writeFileSync(path.join(src, 'a.js'), 'module.exports = 1\n'); g('add', '.'); g('commit', '-qm', 'p'); const parentSha = g('rev-parse', 'HEAD')
  const hidden = "require('node:assert').equal(require('../a.js'), 1)\n"
  fs.writeFileSync(path.join(src, 'test', 'h.test.js'), hidden); g('add', '.'); g('commit', '-qm', 'm'); const mergeSha = g('rev-parse', 'HEAD')
  const task = { id: 'm1', kind: 'real', source: { parentSha, mergeSha }, install: 'node -e 0', testCmd: 'node {file}', checks: [], preTests: [],
    hiddenTests: [{ path: 'test/h.test.js', sha256: crypto.createHash('sha256').update(hidden).digest('hex') }], statement: 's' }
  const res = await runOne({ task, arm: 'forge', repeat: 1, src, workDir: path.join(src, '..', `${path.basename(src)}-w`), maxSessions: 1,
    session: async () => ({ costUsd: 2, ms: 10, models: ['m'] }),
    hooks: { status: () => ({ status: 'completed', reason: 'ok' }), quality: () => { throw new Error('static analysis failed: eslint crashed') } } })
  assert.equal(res.status, 'completed')
  assert.equal(res.infra, undefined, 'not an infrastructure failure: the paid session is kept, not re-run')
  assert.match(res.measurementError, /static analysis failed/)
  assert.equal(res.costUsdTotal, 2)
  fs.rmSync(src, { recursive: true, force: true })
})
