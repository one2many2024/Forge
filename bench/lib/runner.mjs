// Benchmark runner core (PROTOCOL §2, §6-§8). The session (a real `claude -p` in run.mjs, a fake in
// tests) is injected, so planning, budgeting, isolation and grading are testable with no network.
import fs from 'node:fs'
import path from 'node:path'
import { mulberry32 } from './stats.mjs'
import { cleanEnv } from './env.mjs'
import { copyReal, copyFixture, hiddenContents, grade, runFiles, runChecks, sha256, hostExecutor } from './workspace.mjs'

export const BASELINE_INSTRUCTION = 'Implement this. Make sure it builds and its tests pass, then commit.'
export const MAX_SESSIONS = 3
// The arms of this benchmark. The optional `forge-no-review` ablation of PROTOCOL §2 was dropped by
// the owner on 2026-12-17 (PROTOCOL-AMENDMENT-2026-12-17 §3): /forge:ship has no --no-review flag.
export const ARMS = Object.freeze(['baseline', 'forge'])
export function assertArms(arms) {
  for (const a of arms) if (!ARMS.includes(a)) throw new Error(`unknown arm ${a}: the arms are ${ARMS.join(', ')}`)
  return arms
}
// What a session costs against the budget cap: the larger of the transcript cost at pinned prices
// and the cost Claude Code reports, so the money billed to the key stays under the cap.
export function spendOf({ costUsd, reportedUsd }) {
  const a = Number(costUsd); const b = Number(reportedUsd)
  return Math.max(Number.isFinite(a) ? a : 0, reportedUsd != null && Number.isFinite(b) ? b : 0)
}

// ── plan ───────────────────────────────────────────────────────────────────────
// One entry per task × arm × repeat. Within each (task, repeat) the arm order is shuffled with a
// seeded generator (PROTOCOL §5), so neither arm systematically runs first against a warm cache.
export function planRuns({ tasks, arms, repeats = 3, seed = 20261216 }) {
  const rng = mulberry32(seed)
  const out = []
  for (let r = 1; r <= repeats; r++) {
    for (const task of tasks) {
      const order = [...arms]
      for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [order[i], order[j]] = [order[j], order[i]] }
      order.forEach((arm, k) => out.push({ task, arm, repeat: r, order: k + 1 }))
    }
  }
  return out
}

// ── budget + infra re-run ────────────────────────────────────────────────────
// Runs the plan in order. Before each run, the WHOLE remaining budget is handed to the run (it becomes
// the session's --max-budget-usd): there is no per-run cap (PROTOCOL v2 §6), the total ceiling is a
// runaway guard only. Below minRunUsd the runner stops and every line is marked partial.
// An infrastructure failure (`infra` set) is re-run exactly once; both attempts are kept, the
// failed one excluded.
export async function runAll({ plan, budgetUsd = Infinity, minRunUsd = 0.5, execRun, onResult = () => {} }) {
  const results = []
  let spent = 0
  let skipped = 0
  for (let i = 0; i < plan.length; i++) {
    const p = plan[i]
    let done = false
    for (let attempt = 1; attempt <= 2 && !done; attempt++) {
      const remaining = round2(budgetUsd - spent)
      if (remaining < minRunUsd) break
      const res = await execRun(p, { maxUsd: remaining, attempt })
      spent = round2(spent + (Number(res.spentUsdTotal ?? res.costUsdTotal) || 0))
      const line = { ...res, repeat: p.repeat, order: p.order, attempt, excluded: !!res.infra }
      results.push(line)
      onResult(line)
      done = !res.infra || attempt === 2
    }
    if (!done) { skipped = plan.length - i; break }
  }
  // A run cut by the ceiling (the runaway guard) also makes the results partial (PROTOCOL v2 §6),
  // even when it was the last planned run and nothing was skipped.
  const partial = skipped > 0 || results.some((r) => r.cutByBudget)
  for (const r of results) r.partial = partial
  return { results, partial, spentUsd: spent, skipped, planned: plan.length }
}
const round2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : x)

// ── one run ──────────────────────────────────────────────────────────────────
// Fresh copy at the parent → install → up to maxSessions sessions; after each, grade with the hidden
// tests written in and then rolled back, so they are never present while an arm works.
// hooks (PROTOCOL v2): status(sessionOut, ex) -> { status, reason, forgeCapped } after each session;
// isolate(ex) before grading (the container leaves every network); quality(ex, ctx) -> extra metrics.
export async function runOne({ task, arm, repeat, src, workDir, session, maxSessions = MAX_SESSIONS, opts = {}, hooks = {}, executor = (dir) => hostExecutor(dir) }) {
  const dir = task.kind === 'real' ? copyReal({ src, sha: task.source.parentSha, dest: workDir }) : copyFixture({ src, dest: workDir })
  const ex = await executor(dir)
  try { return await runIn(ex, { task, arm, repeat, src, dir, session, maxSessions, opts, hooks }) } finally { await ex.dispose() }
}

async function runIn(ex, { task, arm, repeat, src, dir, session, maxSessions, opts, hooks }) {
  const baseSha = ex.git(['rev-parse', 'HEAD'])
  const install = ex.sh(task.install, { timeoutMs: 20 * 60_000 })
  if (!install.ok) return { task: task.id, arm, repeat, infra: `install failed (exit ${install.code}): ${String(install.tail).slice(-300)}`, costUsd: 0, costUsdTotal: 0 }
  const hidden = hiddenContents(task, { src })
  const frozen = new Set(hidden.map((h) => sha256(h.buf)))
  const hiddenPresent = () => hidden.some((h) => { const b = ex.read(h.path); return !!b && frozen.has(sha256(b)) })

  const grades = []
  let forgeCapped = null
  // PROTOCOL v2: a failure while measuring a COMPLETED session is recorded on the run (and blocks
  // publishing); it is never turned into an infrastructure re-run, which would buy the arm a second try.
  const measurementFailure = (e) => ({ task: task.id, arm, repeat, status: 'completed', forgeCapped, measurementError: String(e && e.message).slice(0, 500),
    costUsd: round6(costTotal), costUsdTotal: round6(costTotal), spentUsdTotal: round6(spentTotal), timeMs: msTotal, timeMsTotal: msTotal, models: [...models].sort(), hiddenPresentDuringSession: presentDuring })
  let costTotal = 0; let spentTotal = 0; let msTotal = 0; let first = null; let presentDuring = false; const models = new Set(); let followUp = null
  for (let s = 1; s <= maxSessions; s++) {
    if (hiddenPresent()) throw new Error('hidden tests present before a session; refusing to run')
    const out = await session({ dir, ex, task, arm, sessionNo: s, followUp, prompt: task.statement })
    if (out.infra && s === 1) return { task: task.id, arm, repeat, infra: out.infra, costUsd: out.costUsd || 0, costUsdTotal: out.costUsd || 0, spentUsdTotal: spendOf(out) }
    presentDuring ||= hiddenPresent()
    costTotal += Number(out.costUsd) || 0
    spentTotal += spendOf(out)
    msTotal += Number(out.ms) || 0
    for (const m of out.models || []) models.add(m)
    // PROTOCOL v2 §2: a run is graded only when it finished (hooks.status decides, from the run's own
    // records); an unfinished run is returned as such and never graded or scored.
    if (hooks.status) {
      const st = await hooks.status(out, ex)
      if (st.status !== 'completed') {
        return { task: task.id, arm, repeat, status: 'unfinished', unfinishedReason: st.reason, cutByBudget: !!out.cutByBudget, costUsd: round6(costTotal), costUsdTotal: round6(costTotal), spentUsdTotal: round6(spentTotal),
          timeMs: msTotal, timeMsTotal: msTotal, models: [...models].sort(), sessionId: out.sessionId || null, hiddenPresentDuringSession: presentDuring }
      }
      forgeCapped = st.forgeCapped || null
    }
    let visible, g
    try {
      if (hooks.isolate) await hooks.isolate(ex)
      visible = visibleSignals(ex, task, opts)
      g = gradeWithRollback(ex, task, { src, baseSha, opts })
    } catch (e) { if (!hooks.status) throw e; return measurementFailure(e) }
    grades.push({ session: s, success: g.success, hiddenPassRate: g.hiddenPassRate, regressions: g.regressions, checksOk: g.checksOk, cutByBudget: !!out.cutByBudget })
    if (s === 1) first = { ...g, costUsd: Number(out.costUsd) || 0, ms: Number(out.ms) || 0, cutByBudget: !!out.cutByBudget, sessionId: out.sessionId || null, reportedUsd: out.reportedUsd ?? null }
    if (g.success || out.cutByBudget) break
    followUp = followUpPrompt(visible)
  }
  const last = grades[grades.length - 1]
  let quality = null
  if (hooks.quality) { try { quality = await hooks.quality(ex, { task, src, baseSha }) } catch (e) { return measurementFailure(e) } }
  return {
    ...(hooks.status ? { status: 'completed', forgeCapped } : {}),
    ...(quality || {}),
    hiddenPass: first.hiddenPassRate === 1,
    task: task.id, arm, repeat,
    success: first.success, successWithin3: last.success, sessions: grades.length,
    hiddenPassRate: first.hiddenPassRate, regressions: first.regressions, checksOk: first.checksOk,
    costUsd: round6(first.costUsd), costUsdTotal: round6(costTotal), spentUsdTotal: round6(spentTotal), timeMs: first.ms, timeMsTotal: msTotal,
    cutByBudget: grades.some((g) => g.cutByBudget), models: [...models].sort(),
    hiddenPresentDuringSession: presentDuring, grades, sessionId: first.sessionId, reportedUsd: first.reportedUsd,
  }
}
const round6 = (x) => Math.round(x * 1e6) / 1e6

// Grade in place, then put every touched file back exactly as the arm left it.
function gradeWithRollback(ex, task, ctx) {
  const touched = [...new Set([...task.hiddenTests.map((h) => h.path), ...task.preTests])]
  const saved = touched.map((p) => ({ p, buf: ex.read(p) }))
  try { return grade(ex, task, ctx) } finally {
    for (const { p, buf } of saved) { if (buf === null) ex.rm(p); else ex.write(p, buf) }
  }
}

// Visible signals only: the repo's own pre-existing tests and checks, as the arm left them.
function visibleSignals(ex, task, opts) {
  const tests = runFiles(ex, task, task.preTests, opts).map((r) => ({ name: `test ${r.path}`, ...r }))
  const checks = runChecks(ex, task, opts).map((r) => ({ name: r.name, ...r }))
  return [...tests, ...checks]
}
export function followUpPrompt(visible) {
  const failing = visible.filter((v) => !v.ok)
  const head = 'The task is not finished yet. Keep working on the same task in this repository and commit when done.'
  if (!failing.length) return `${head} The repository's own tests and checks currently pass.`
  return `${head} These of the repository's own commands fail:\n\n` + failing.map((f) => `- ${f.name} (exit ${f.code})\n\`\`\`\n${String(f.tail).slice(-1200)}\n\`\`\``).join('\n')
}

// ── cost ───────────────────────────────────────────────────────────────────────
// Transcript usage × pinned prices. A message is logged once per content block, so usage is
// counted once per message id (or request id).
export function costFromTranscripts(files, prices) {
  const seen = new Set()
  const tok = {}
  for (const f of files) {
    let text = ''
    try { text = fs.readFileSync(f, 'utf8') } catch { continue }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let d; try { d = JSON.parse(line) } catch { continue }
      const m = d && d.message
      if (d.type !== 'assistant' || !m || !m.usage) continue
      const model = m.model || 'unknown'
      if (model === '<synthetic>') continue
      const key = m.id || d.requestId || d.uuid
      if (key) { if (seen.has(key)) continue; seen.add(key) }
      const u = m.usage
      const t = tok[model] ||= { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 }
      t.input += u.input_tokens || 0
      t.output += u.output_tokens || 0
      t.cacheRead += u.cache_read_input_tokens || 0
      const cc = u.cache_creation
      if (cc && (cc.ephemeral_5m_input_tokens != null || cc.ephemeral_1h_input_tokens != null)) {
        t.cacheWrite5m += cc.ephemeral_5m_input_tokens || 0
        t.cacheWrite1h += cc.ephemeral_1h_input_tokens || 0
      } else t.cacheWrite5m += u.cache_creation_input_tokens || 0
    }
  }
  let usd = 0
  const unpriced = []
  for (const [model, t] of Object.entries(tok)) {
    const p = prices.models[model]
    if (!p) { unpriced.push(model); continue }
    usd += (t.input * p.input + t.output * p.output + t.cacheRead * p.cacheRead + t.cacheWrite5m * p.cacheWrite5m + t.cacheWrite1h * p.cacheWrite1h) / 1e6
  }
  return { usd, tokens: tok, models: Object.keys(tok), unpriced }
}

// Every transcript file a session wrote: <config>/projects/*/<sessionId>.jsonl and everything under
// <config>/projects/*/<sessionId>/ (subagents, Workflow agents).
export function findTranscripts(configDir, sessionId) {
  const out = []
  const projects = path.join(configDir, 'projects')
  if (!sessionId || !fs.existsSync(projects)) return out
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.jsonl')) out.push(p) } }
  for (const proj of fs.readdirSync(projects)) {
    const f = path.join(projects, proj, `${sessionId}.jsonl`)
    if (fs.existsSync(f)) out.push(f)
    const d = path.join(projects, proj, sessionId)
    if (fs.existsSync(d)) walk(d)
  }
  return out
}

// Every transcript under a config dir that belongs to one run only (the container's fresh
// CLAUDE_CONFIG_DIR): the main sessions and every subagent or Workflow agent, wherever it is filed.
export function allTranscripts(configDir) {
  const out = []
  const projects = path.join(configDir, 'projects')
  if (!fs.existsSync(projects)) return out
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.jsonl')) out.push(p) } }
  walk(projects)
  return out.sort()
}

// ── the claude command line ─────────────────────────────────────────────────
export function claudeArgs({ arm, prompt, model, effort, maxUsd, pluginDirs = [], resume = null, followUp = null }) {
  assertArms([arm])
  const isForge = arm === 'forge'
  let text
  if (followUp) text = followUp
  else if (!isForge) text = `${prompt}\n\n${BASELINE_INSTRUCTION}`
  else text = `/forge:ship ${prompt}`
  const a = ['-p', text, '--model', model, '--effort', effort, '--permission-mode', 'bypassPermissions',
    '--setting-sources', 'project,local', '--max-budget-usd', String(Math.floor(maxUsd * 100) / 100), '--output-format', 'json']
  if (resume) a.push('--resume', resume)
  if (isForge) for (const d of pluginDirs) a.push('--plugin-dir', d)
  return a
}

// sessionOutcome(result JSON of `claude -p --output-format json`, the session's cap) -> how it ended.
// A session is cut by the budget when claude says so (subtype error_max_budget_usd) OR when its own
// reported cost reached the cap: under `-p`, /forge:ship's Workflow runs in the background and the
// cap stops it while the main loop still reports subtype "success" (observed in the 2026-12-16 pilot).
export function sessionOutcome(j, maxUsd, { margin = 0.02 } = {}) {
  const reported = Number(j && j.total_cost_usd)
  const byFlag = /budget/i.test(String((j && j.subtype) || '')) || /max.?budget/i.test(String((j && j.result) || ''))
  const byCost = Number.isFinite(reported) && Number.isFinite(maxUsd) && reported >= maxUsd * (1 - margin)
  // The API refusing or failing is infrastructure (PROTOCOL §7), not a failed attempt: overload, 5xx,
  // rate or account usage limits, auth, network, or Claude Code's own terminal_reason "api_error"
  // (the 2026-12-17 run's usage-limit refusals were HTTP 400 and matched none of the others).
  const apiDown = !!(j && j.is_error) && (j.terminal_reason === 'api_error' || /overloaded|\b5\d\d\b|rate.?limit|usage limit|ECONN|authentication/i.test(String(j.result || '')))
  return { cutByBudget: byFlag || byCost, infra: apiDown ? `API error: ${String(j.result).slice(0, 200)}` : null }
}

export function sessionEnv(arm, source = process.env) {
  const extra = arm === 'baseline' ? {} : { FORGE_BENCH: '1' }
  return cleanEnv(source, extra)
}
