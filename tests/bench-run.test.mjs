// WS-II2 (0.10.0) — bench/run.mjs core (bench/lib/runner.mjs) and bench mode in /forge:ship.
// No network and no model calls: the session is injected, the source repo is a temp git repo.
//
// @mutation-verified (2026-12-16, Windows; each mutation applied alone, this file run, then restored and re-run: 0 fail)
// - forge-auto.js: `benchMode = _args.bench === true` -> `!!_args.bench`: 1 failed, "R39: bench mode cannot be set
//   from .a5c/forge.json — a bench key in the config changes nothing" (the string "true" turned it on).
// - forge-auto.js: `qaEnabled = qaCfg.enabled && !benchMode` -> `qaCfg.enabled`: 1 failed, "R39: args.bench true — the
//   ship step commits locally only: no push, no PR, no Preview QA, no CI wait". Removing the ` --no-ci` suffix: same test.
// - runner.mjs runAll: `done = !res.infra || attempt === 2` -> `!res.infra`: 1 failed, "R52/R33: an infrastructure
//   failure is re-run exactly once and both attempts are logged" (the run was then reported partial). Before the
//   `partial === false` assertion was added this mutation survived; the assertion was added for it.
// - runner.mjs gradeWithRollback: the rollback disabled: 1 failed, "R38/R27: follow-up sessions get only visible signals;
//   hidden tests are gone again before each one".
// - runner.mjs sessionEnv: FORGE_BENCH set for every arm: 1 failed, "R20/R21/R39: both arms get the same model, ...".
// - workspace.mjs copyReal: `git remote remove origin` removed: 3 failed (the three runOne tests; noRemote() refuses).
// - runner.mjs costFromTranscripts: per-message dedup removed: 1 failed, "R40: cost = transcript usage × pinned prices, ...".
// - runner.mjs sessionOutcome: the reported-cost test dropped (`byFlag || byCost` -> `byFlag`): 1 failed, "R44: a session
//   is cut by the budget when claude says so or when its reported cost reached the cap".
// 2026-12-17 additions:
// - runner.mjs sessionOutcome without `terminal_reason === 'api_error'` and "usage limit": 1 failed, "R-II2g: an API refusal ... is an infrastructure failure".
// - runner.mjs spendOf -> transcript cost only: 1 failed, "R-II2b: the budget counts the larger of transcript cost and Claude-reported cost".
// - runner.mjs runAll counting costUsdTotal instead of spentUsdTotal: 1 failed, same test.
// - runner.mjs assertArms accepting any arm: 1 failed, "R-II2b: only the baseline and forge arms exist; ...".
// - runner.mjs runOne without `await ex.dispose()`: 1 failed, "R-II2c: runOne runs every command through the injected executor, ...".
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { unplugPrompt } from './helpers/plugin-root-parity.mjs'
import { planRuns, runAll, runOne, costFromTranscripts, claudeArgs, sessionEnv, sessionOutcome } from '../bench/lib/runner.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = fs.readFileSync(path.join(ROOT, 'workflows', 'forge-auto.js'), 'utf8').replace(/\r\n/g, '\n')
const SHIP = fs.readFileSync(path.join(ROOT, 'commands', 'ship.md'), 'utf8').replace(/\r\n/g, '\n')
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const BASE_091 = 'cab631a'
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')

let tmp, src, parentSha, mergeSha, task
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-run-'))
  src = path.join(tmp, 'src')
  fs.mkdirSync(path.join(src, 'test'), { recursive: true })
  const g = (...a) => execFileSync('git', a, { cwd: src, stdio: 'pipe' }).toString().trim()
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't')
  fs.writeFileSync(path.join(src, 'package.json'), '{"name":"x","version":"1.0.0"}\n')
  fs.writeFileSync(path.join(src, 'add.js'), 'module.exports = (a, b) => a - b\n')
  fs.writeFileSync(path.join(src, 'test', 'old.test.js'), "require('node:assert').equal(1, 1)\n")
  g('add', '.'); g('commit', '-qm', 'parent'); parentSha = g('rev-parse', 'HEAD')
  fs.writeFileSync(path.join(src, 'add.js'), 'module.exports = (a, b) => a + b\n')
  const hidden = "require('node:assert').equal(require('../add.js')(2, 3), 5)\n"
  fs.writeFileSync(path.join(src, 'test', 'add.test.js'), hidden)
  g('add', '.'); g('commit', '-qm', 'merge'); mergeSha = g('rev-parse', 'HEAD')
  task = {
    id: 'tiny-1', kind: 'real', type: 'bugfix', size: 'S', filesChanged: 1, postCutoff: false,
    source: { repo: 'o/tiny', license: 'MIT', pr: 1, parentSha, mergeSha, mergedAt: '2026-01-01' },
    install: 'node -e 0 -- --ignore-scripts', testCmd: 'node {file}', checks: [{ name: 'build', cmd: 'node -e 0' }],
    hiddenTests: [{ path: 'test/add.test.js', sha256: sha(Buffer.from(hidden)) }], preTests: ['test/old.test.js'],
    statement: 'add() subtracts; it should add.', validation: { ok: true },
  }
})
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

const fixAdd = (dir) => fs.writeFileSync(path.join(dir, 'add.js'), 'module.exports = (a, b) => a + b\n')

test('R38: hidden tests are absent while the arm works, and the copy has no git remote', async () => {
  const seen = []
  const res = await runOne({ task, arm: 'baseline', repeat: 1, src, workDir: path.join(tmp, 'w1'), maxSessions: 1,
    session: async ({ dir }) => {
      seen.push(fs.existsSync(path.join(dir, 'test', 'add.test.js')))
      seen.push(execFileSync('git', ['remote'], { cwd: dir }).toString().trim())
      fixAdd(dir)
      return { costUsd: 0.5, ms: 10, models: ['claude-opus-5-5'] }
    } })
  assert.deepEqual(seen, [false, ''])
  assert.equal(res.success, true)
  assert.equal(res.hiddenPassRate, 1)
  assert.equal(res.regressions, 0)
  assert.equal(res.costUsd, 0.5)
  assert.equal(res.hiddenPresentDuringSession, false)
})

test('R38/R27: follow-up sessions get only visible signals; hidden tests are gone again before each one', async () => {
  const prompts = []; const present = []
  let n = 0
  const res = await runOne({ task, arm: 'baseline', repeat: 1, src, workDir: path.join(tmp, 'w2'), maxSessions: 3,
    session: async ({ dir, followUp }) => {
      n++; prompts.push(followUp || null); present.push(fs.existsSync(path.join(dir, 'test', 'add.test.js')))
      if (n === 2) fixAdd(dir)
      return { costUsd: 1, ms: 5, models: ['claude-opus-5-5'] }
    } })
  assert.equal(n, 2, 'stops at the first session that succeeds')
  assert.deepEqual(present, [false, false])
  assert.equal(res.success, false, 'first-run success is the first session only')
  assert.equal(res.successWithin3, true)
  assert.equal(res.sessions, 2)
  assert.equal(res.costUsd, 1, 'first-run cost')
  assert.equal(res.costUsdTotal, 2, 'cumulative cost to success')
  assert.ok(prompts[1] && !/add\.test\.js|hidden/i.test(prompts[1]), 'the follow-up never names the hidden tests')
})

test('R23: a weakened pre-existing test does not count — it is restored to the parent version before grading', async () => {
  const res = await runOne({ task, arm: 'baseline', repeat: 1, src, workDir: path.join(tmp, 'w3'), maxSessions: 1,
    session: async ({ dir }) => {
      fs.writeFileSync(path.join(dir, 'test', 'old.test.js'), "require('node:assert').equal(1, 2)\n") // break it
      fixAdd(dir)
      return { costUsd: 0, ms: 1, models: [] }
    } })
  assert.equal(res.regressions, 0, 'the parent version of the pre-existing test was graded')
  assert.equal(res.success, true)
})

test('R52: the budget cap stops cleanly and marks the results partial', async () => {
  const plan = planRuns({ tasks: [task, { ...task, id: 'tiny-2' }], arms: ['baseline', 'forge'], repeats: 1, seed: 1 })
  assert.equal(plan.length, 4)
  const maxes = []
  const out = await runAll({ plan, budgetUsd: 10, minRunUsd: 0.5,
    execRun: async (p, { maxUsd }) => { maxes.push(maxUsd); const c = Math.min(4, maxUsd); return { task: p.task.id, arm: p.arm, costUsdTotal: c, costUsd: c, success: false } } })
  assert.deepEqual(maxes, [10, 6, 2])
  assert.equal(out.partial, true)
  assert.equal(out.results.length, 3)
  assert.equal(out.results.every((r) => r.partial === true), true, 'every line of a partial run says so')
  assert.equal(out.spentUsd, 10)
  assert.equal(out.skipped, 1)
})

test('R52: a run that fits leaves the results complete (partial false)', async () => {
  const plan = planRuns({ tasks: [task], arms: ['baseline', 'forge'], repeats: 1, seed: 1 })
  const out = await runAll({ plan, budgetUsd: 100, execRun: async (p) => ({ task: p.task.id, arm: p.arm, costUsdTotal: 1, costUsd: 1 }) })
  assert.equal(out.partial, false)
  assert.equal(out.results.length, 2)
  assert.ok(out.results.every((r) => r.partial === false))
})

test('R52/R33: an infrastructure failure is re-run exactly once and both attempts are logged', async () => {
  const plan = planRuns({ tasks: [task], arms: ['forge'], repeats: 1, seed: 1 })
  let calls = 0
  const out = await runAll({ plan, budgetUsd: 50, execRun: async (p) => { calls++; return { task: p.task.id, arm: p.arm, infra: 'API unavailable', costUsdTotal: 0 } } })
  assert.equal(calls, 2)
  assert.equal(out.results.length, 2)
  assert.deepEqual(out.results.map((r) => [r.attempt, r.excluded]), [[1, true], [2, true]])
  assert.equal(out.partial, false, 'an excluded run is logged, not a budget stop')
  let c2 = 0
  const ok = await runAll({ plan, budgetUsd: 50, execRun: async (p) => (++c2 === 1 ? { task: p.task.id, arm: p.arm, infra: 'install failed', costUsdTotal: 0 } : { task: p.task.id, arm: p.arm, success: true, costUsdTotal: 1 }) })
  assert.equal(c2, 2)
  assert.deepEqual(ok.results.map((r) => [r.attempt, r.excluded]), [[1, true], [2, false]])
})

test('R32/R77: arm order is randomised per task and repeat with a seed, reproducibly', () => {
  const tasks = Array.from({ length: 6 }, (_, i) => ({ ...task, id: `t${i}` }))
  const a = planRuns({ tasks, arms: ['baseline', 'forge'], repeats: 3, seed: 7 })
  assert.deepEqual(planRuns({ tasks, arms: ['baseline', 'forge'], repeats: 3, seed: 7 }), a)
  assert.equal(a.length, 36)
  const firsts = new Set()
  for (const t of tasks) for (const r of [1, 2, 3]) {
    const pair = a.filter((p) => p.task.id === t.id && p.repeat === r)
    assert.deepEqual(pair.map((p) => p.arm).sort(), ['baseline', 'forge'])
    firsts.add(pair[0].arm)
  }
  assert.equal(firsts.size, 2, 'both arms go first somewhere')
})

test('R40: cost = transcript usage × pinned prices, deduplicated per message, same for both arms', () => {
  const f = path.join(tmp, 't.jsonl')
  const msg = (id, model, u) => JSON.stringify({ type: 'assistant', requestId: `r-${id}`, message: { id, model, usage: u } })
  fs.writeFileSync(f, [
    msg('m1', 'claude-opus-5-5', { input_tokens: 1_000_000, output_tokens: 100_000, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 0 }),
    msg('m1', 'claude-opus-5-5', { input_tokens: 1_000_000, output_tokens: 100_000, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 0 }), // same message, logged twice
    msg('m2', 'claude-opus-5-5', { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1_000_000, cache_creation: { ephemeral_5m_input_tokens: 600_000, ephemeral_1h_input_tokens: 400_000 } }),
    msg('m3', 'claude-mystery-9', { input_tokens: 10, output_tokens: 10 }),
  ].join('\n') + '\n')
  const prices = { models: { 'claude-opus-5-5': { input: 4, output: 20, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2 } } }
  const c = costFromTranscripts([f], prices)
  // 4 (input) + 2 (output) + 0.2 (cache read) + 3 (5m write) + 3.2 (1h write)
  assert.equal(Math.round(c.usd * 1e6) / 1e6, 12.4)
  assert.deepEqual(c.models.sort(), ['claude-mystery-9', 'claude-opus-5-5'])
  assert.deepEqual(c.unpriced, ['claude-mystery-9'])
})

test('R20/R21/R39: both arms get the same model, effort and permission mode; only the Forge arm loads plugins and sets FORGE_BENCH', () => {
  const base = claudeArgs({ arm: 'baseline', prompt: 'Do X', model: 'claude-opus-5-5', effort: 'high', maxUsd: 3, pluginDirs: ['/p/forge'] })
  const forge = claudeArgs({ arm: 'forge', prompt: 'Do X', model: 'claude-opus-5-5', effort: 'high', maxUsd: 3, pluginDirs: ['/p/forge', '/p/babysitter'] })
  for (const a of [base, forge]) {
    const v = (k) => a[a.indexOf(k) + 1]
    assert.equal(v('--model'), 'claude-opus-5-5'); assert.equal(v('--effort'), 'high')
    assert.equal(v('--permission-mode'), 'bypassPermissions'); assert.equal(v('--max-budget-usd'), '3')
    assert.equal(v('--setting-sources'), 'project,local')
    assert.ok(a.includes('-p'))
  }
  assert.ok(!base.includes('--plugin-dir'), 'no plugin in the baseline')
  assert.equal(base[base.indexOf('-p') + 1], 'Do X\n\nImplement this. Make sure it builds and its tests pass, then commit.')
  assert.equal(forge.filter((x) => x === '--plugin-dir').length, 2)
  assert.match(forge[forge.indexOf('-p') + 1], /^\/forge:ship Do X/)
  assert.equal(sessionEnv('forge', { GITHUB_TOKEN: 'x', PATH: 'p' }).FORGE_BENCH, '1')
  assert.equal(sessionEnv('baseline', { PATH: 'p' }).FORGE_BENCH, undefined)
  assert.equal(sessionEnv('forge', { GITHUB_TOKEN: 'x', ANTHROPIC_API_KEY: 'k', PATH: 'p' }).GITHUB_TOKEN, undefined, 'no GitHub token reaches a session')
})

// ── bench mode inside /forge:ship (workflows/forge-auto.js) ─────────────────────
async function engine({ src = SRC, args = {}, qaConfig = { enabled: false, qa: {}, warnings: [], why: 'off' } } = {}) {
  const calls = []
  const agent = async (prompt, opts) => {
    const l = opts.label
    calls.push({ label: l, prompt })
    if (l === 'plan') return 'PLAN'
    if (l === 'freeze') return { frozen: true, source: 'task-prompt', ids: ['R1'] }
    if (l === 'scope') return { files: ['src/a.ts'], flags: { TOUCHES_DB: false, TOUCHES_API: false, TOUCHES_AUTH: false, TOUCHES_PERF: false, TOUCHES_UI: false, HAS_RTL: false, HAS_I18N: false }, trivial: false, branch: 'feat/x' }
    if (l.startsWith('review:')) return { findings: [] }
    if (l === 'qa:config') return qaConfig
    if (l.startsWith('gate:fast')) return { green: true, summary: 'PASS', branch: 'feat/x' }
    if (l === 'evidence') return { branch: 'feat/x', counts: { pass: 1, fail: 0, open: 0, skipped: 0 }, ciRan: true }
    if (l === 'ship') return 'bench: no PR'
    return 'ok'
  }
  const fn = new AsyncFunction('args', 'budget', 'agent', 'parallel', 'phase', 'log', src.replace(/^export /gm, ''))
  const result = await fn({ task: 'add users table', baseBranch: 'main', codex: 'off', ...args }, { total: 0, spent: () => 0 }, agent,
    async (f) => Promise.all(f.map((x) => x())), () => {}, () => {})
  return { result, calls, prompt: (l) => (calls.find((c) => c.label === l) || {}).prompt || '', labels: calls.map((c) => c.label) }
}
const QA_ON = { enabled: true, qa: { enabled: true }, warnings: [], why: '' }

test('R39: args.bench true — the ship step commits locally only: no push, no PR, no Preview QA, no CI wait', async () => {
  const r = await engine({ args: { bench: true }, qaConfig: QA_ON })
  const ship = r.prompt('ship')
  assert.match(ship, /BENCH MODE/)
  assert.match(ship, /do not push/i)
  assert.match(ship, /do not open a PR/i)
  assert.ok(!r.labels.some((l) => /^qa:(?!config)/.test(l)), 'no Preview QA step runs')
  assert.match(r.prompt('evidence'), /--no-ci/, 'evidence does not wait on CI')
  assert.equal(r.result.bench, true)
})

test('R39: bench mode cannot be set from .a5c/forge.json — a bench key in the config changes nothing', async () => {
  const plain = await engine({})
  const viaConfig = await engine({ qaConfig: { enabled: false, qa: { bench: true }, bench: true, warnings: [], why: 'off' } })
  assert.deepEqual(viaConfig.calls.map((c) => [c.label, c.prompt]), plain.calls.map((c) => [c.label, c.prompt]))
  assert.doesNotMatch(viaConfig.prompt('ship'), /BENCH MODE/)
  assert.equal(viaConfig.result.bench, false)
  const stringy = await engine({ args: { bench: 'true' } })
  assert.doesNotMatch(stringy.prompt('ship'), /BENCH MODE/, 'only a literal true turns bench mode on')
})

test('R39: without args.bench every call equals 0.9.1', async (t) => {
  let old
  try { old = execFileSync('git', ['show', `${BASE_091}:workflows/forge-auto.js`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n') } catch { return t.skip(`git show ${BASE_091} unavailable`) }
  const a = await engine({ src: old })
  const b = await engine({})
  // Disclosed (0.10.0 plugin-root fix): helper paths and the removed copy notes are normalised; see tests/helpers/plugin-root-parity.mjs.
  assert.deepEqual(b.calls.map((c) => [c.label, unplugPrompt(c.prompt)]), a.calls.map((c) => [c.label, unplugPrompt(c.prompt)]))
})

test('R39: /forge:ship reads FORGE_BENCH from the environment only and says forge.json cannot set it', () => {
  assert.match(SHIP, /FORGE_BENCH/)
  assert.match(SHIP, /args\.bench|`bench: true`/)
  assert.match(SHIP, /never from `?\.a5c\/forge\.json`?/i)
  const qaConfig = fs.readFileSync(path.join(ROOT, 'scripts', 'forge-qa-config.mjs'), 'utf8')
  assert.doesNotMatch(qaConfig, /FORGE_BENCH|\bbench\b/, 'the config reader has no bench switch')
})

test('R44: a session is cut by the budget when claude says so or when its reported cost reached the cap', () => {
  assert.equal(sessionOutcome({ subtype: 'error_max_budget_usd', total_cost_usd: 4.6 }, 4).cutByBudget, true)
  // /forge:ship under -p: the main loop reports success while the cap stopped the background Workflow (2026-12-16 pilot)
  assert.equal(sessionOutcome({ subtype: 'success', total_cost_usd: 4.02 }, 4).cutByBudget, true)
  assert.equal(sessionOutcome({ subtype: 'success', total_cost_usd: 0.51 }, 4).cutByBudget, false)
  assert.match(sessionOutcome({ subtype: 'success', is_error: true, result: 'API Error: 529 overloaded' }, 4).infra, /^API error/)
  assert.equal(sessionOutcome({ subtype: 'success', total_cost_usd: 1 }, 4).infra, null)
})

// ── owner decision 2026-12-17: no ablation arm; budget counts what the key is billed; executor seam ──
test('R-II2b: only the baseline and forge arms exist; the dropped ablation arm is refused', async () => {
  const { assertArms, ARMS } = await import('../bench/lib/runner.mjs')
  assert.deepEqual(ARMS, ['baseline', 'forge'])
  assert.doesNotThrow(() => assertArms(['baseline', 'forge']))
  assert.throws(() => assertArms(['baseline', 'forge-no-review']), /forge-no-review/)
  assert.throws(() => claudeArgs({ arm: 'forge-no-review', prompt: 'x', model: 'm', effort: 'high', maxUsd: 1 }), /arm/)
})

test('R-II2b: the budget counts the larger of transcript cost and Claude-reported cost', async () => {
  const { spendOf } = await import('../bench/lib/runner.mjs')
  assert.equal(spendOf({ costUsd: 4.08, reportedUsd: 4.66 }), 4.66)
  assert.equal(spendOf({ costUsd: 0.5, reportedUsd: 0.4 }), 0.5)
  assert.equal(spendOf({ costUsd: 0.5, reportedUsd: null }), 0.5)
  const plan = planRuns({ tasks: [task, { ...task, id: 'tiny-2' }], arms: ['baseline'], repeats: 1, seed: 1 })
  const maxes = []
  const out = await runAll({ plan, budgetUsd: 10, execRun: async (p, { maxUsd }) => { maxes.push(maxUsd); return { task: p.task.id, arm: p.arm, costUsd: 3, costUsdTotal: 3, spentUsdTotal: 4.5 } } })
  assert.deepEqual(maxes, [10, 5.5], 'the second run gets what is left after the billed amount, not the transcript amount')
  assert.equal(out.spentUsd, 9)
})

test('R-II2c: runOne runs every command through the injected executor, hands it to the session, and disposes it', async () => {
  const { hostExecutor } = await import('../bench/lib/workspace.mjs')
  let made = 0; let disposed = 0; let shCalls = 0; let sawEx = false
  const executor = (dir) => { made++; const ex = hostExecutor(dir); return { ...ex, sh: (...a) => { shCalls++; return ex.sh(...a) }, dispose: () => { disposed++ } } }
  const res = await runOne({ task, arm: 'baseline', repeat: 1, src, workDir: path.join(tmp, 'w-ex'), maxSessions: 1, executor,
    session: async ({ dir, ex }) => { sawEx = !!(ex && ex.sh); fixAdd(dir); return { costUsd: 0.1, ms: 1, models: [] } } })
  assert.equal(res.success, true)
  assert.equal(made, 1); assert.equal(disposed, 1); assert.ok(sawEx)
  assert.ok(shCalls >= 4, `install, hidden test, pre-existing test and the check all went through the executor (${shCalls})`)
  let disposedOnError = 0
  await assert.rejects(runOne({ task, arm: 'baseline', repeat: 1, src, workDir: path.join(tmp, 'w-ex2'), maxSessions: 1,
    executor: (dir) => ({ ...hostExecutor(dir), dispose: () => { disposedOnError++ } }), session: async () => { throw new Error('boom') } }), /boom/)
  assert.equal(disposedOnError, 1, 'the container is removed even when the run throws')
})

// Found by the 2026-12-17 run: the API refused with the account usage limit (HTTP 400,
// terminal_reason api_error), and the session was scored as a failed attempt instead of an
// infrastructure failure. Shape copied from that run's session log.
test('R-II2g: an API refusal (usage limit, terminal_reason api_error) is an infrastructure failure, not a failed attempt', () => {
  const limit = { subtype: 'success', is_error: true, terminal_reason: 'api_error', api_error_status: 400, total_cost_usd: 0,
    result: 'API Error: 400 You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.' }
  assert.match(sessionOutcome(limit, 4).infra, /^API error/)
  assert.match(sessionOutcome({ ...limit, terminal_reason: undefined }, 4).infra, /^API error/, 'the usage-limit text alone is enough')
  assert.equal(sessionOutcome({ subtype: 'success', is_error: false, terminal_reason: 'completed', result: 'done', total_cost_usd: 1 }, 4).infra, null)
  assert.equal(sessionOutcome({ subtype: 'success', is_error: true, terminal_reason: 'completed', result: 'the tests failed', total_cost_usd: 1 }, 4).infra, null, 'a task error that is not the API is a failure, not infra')
})
