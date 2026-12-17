#!/usr/bin/env node
// run.mjs — runs the benchmark (PROTOCOL.md, PROTOCOL-AMENDMENT-2026-12-17.md). Each run: a fresh
// copy with no git remote, the arm's `claude -p` session(s), then grading with the hidden tests.
//
//   node bench/run.mjs --tasks <id,id|all> --arms baseline,forge --repeats 1 --budget-usd <cap>
//        --amendment bench/PROTOCOL-AMENDMENT-2026-12-17.md --babysitter-plugin <dir>
//        [--exec container|host] [--out bench/results/<date>] [--work C:/tmp/forge-bench]
//        [--sources C:/tmp/gap-sources] [--model claude-opus-5-5] [--effort high] [--max-sessions 3]
//        [--seed 20261217] [--session-timeout-min 90] [--run-cap-usd <n>] [--babysitter-sdk 6.0.3]
//        [--dry-run] [--egress-check-only] [--pilot]
//
// --exec container (default): every run in its own Docker container on an internal network whose
//   only way out is the allowlisting egress proxy; the egress check runs first and a failure stops
//   everything before any session. The only credential is ANTHROPIC_API_KEY from this process's
//   environment, passed by name to the session's `docker exec`. --exec host is for --pilot only.
// --dry-run: print the plan, spend nothing. --egress-check-only: build the image, set up the network,
//   run the egress check, tear down, spend nothing.
// --run-cap-usd caps one run (all its sessions) below the remaining budget.
// --budget-usd is required: the runner stops cleanly at the cap and marks the results partial.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { loadTasks } from './lib/task.mjs'
import { assertOutsideRepos } from './lib/workspace.mjs'
import { planRuns, runAll, runOne, claudeArgs, sessionEnv, findTranscripts, allTranscripts, costFromTranscripts, sessionOutcome, assertArms, spendOf } from './lib/runner.mjs'
import { protocolHashOf } from './lib/protocol.mjs'
import { sessionExecArgs, dockerClientEnv, PROFILE } from './lib/container.mjs'
import { buildImage, setupNetwork, teardownNetwork, egressCheck, authCheck, proxyLog, startRun, PLUGIN_DIRS_IN_IMAGE } from './lib/container-infra.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FORGE_ROOT = path.resolve(HERE, '..')
const argv = process.argv.slice(2)
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d }
const flag = (k) => argv.includes(k)
const die = (m) => { console.error(`[bench] ${m}`); process.exit(2) }

const budgetUsd = Number(arg('--budget-usd', NaN))
if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) die('--budget-usd <cap> is required')
const pilot = flag('--pilot')
const execMode = arg('--exec', 'container')
if (!['container', 'host'].includes(execMode)) die('--exec is container or host')
if (execMode === 'host' && !pilot) die('--exec host is for the pilot only; the benchmark runs in containers (PROTOCOL-AMENDMENT-2026-12-17 §4)')
const date = new Date().toISOString().slice(0, 10)
const outDir = path.resolve(arg('--out', path.join(HERE, 'results', `${date}${pilot ? '-pilot' : ''}`)))
const workRoot = path.resolve(arg('--work', 'C:/tmp/forge-bench'))
assertOutsideRepos(workRoot, [FORGE_ROOT, 'C:/Dev'])
const sources = path.resolve(arg('--sources', 'C:/tmp/gap-sources'))
const model = arg('--model', 'claude-opus-5-5')
const effort = arg('--effort', 'high')
let arms
try { arms = assertArms(arg('--arms', 'baseline,forge').split(',')) } catch (e) { die(e.message) }
const repeats = Number(arg('--repeats', '3'))
const maxSessions = Number(arg('--max-sessions', '3'))
const seed = Number(arg('--seed', '20261216'))
const timeoutMs = Number(arg('--session-timeout-min', '90')) * 60_000
const runCapUsd = Number(arg('--run-cap-usd', 'Infinity'))
const amendmentFile = arg('--amendment', null)
const amendmentHash = amendmentFile ? protocolHashOf(fs.readFileSync(amendmentFile, 'utf8')) : null
if (execMode === 'container' && !amendmentFile) die('--amendment <file> is required for a container run')
const hostConfigDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')

const all = loadTasks(path.join(HERE, 'tasks'))
const wanted = arg('--tasks', 'all')
const tasks = (wanted === 'all' ? all : wanted.split(',').map((id) => all.find((t) => t.id === id) || die(`no task ${id}`)))
for (const t of tasks) if (!(t.validation && t.validation.ok)) die(`task ${t.id} is not validated; run bench/validate.mjs first`)

const prices = JSON.parse(fs.readFileSync(path.join(HERE, 'prices.json'), 'utf8'))
if (!prices.models[model]) die(`no pinned price for ${model} in bench/prices.json`)
const protocolHash = protocolHashOf(fs.readFileSync(path.join(HERE, 'PROTOCOL.md'), 'utf8'))
const forgeVersion = JSON.parse(fs.readFileSync(path.join(FORGE_ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version
const forgeCommit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: FORGE_ROOT }).toString().trim()
const babysitter = arg('--babysitter-plugin', null)
if (arms.some((a) => a !== 'baseline') && !babysitter) die('--babysitter-plugin <dir> is required for a Forge arm (Forge requires babysitter)')

const plan = planRuns({ tasks, arms, repeats, seed })
if (flag('--dry-run')) { for (const p of plan) console.log(`${p.task.id}\t${p.task.size}\t${p.arm}\t#${p.repeat}\torder ${p.order}`); process.exit(0) }

// ── container infrastructure (built and checked before anything is spent) ────────────────────────
let infra = null
if (execMode === 'container') {
  if (!process.env.ANTHROPIC_API_KEY && !flag('--egress-check-only')) die('ANTHROPIC_API_KEY is not in the environment; the container run uses an API key, not a login')
  const hostClaude = execFileSync('claude', ['--version'], { encoding: 'utf8' }).trim().split(/\s/)[0]
  const img = buildImage({ forgeRoot: FORGE_ROOT, babysitterDir: path.resolve(babysitter), ctxRoot: workRoot, claudeCodeVersion: hostClaude, babysitterSdkVersion: arg('--babysitter-sdk', '6.0.3') })
  setupNetwork(img.image)
  const egress = egressCheck({ image: img.image, outDir: path.join(workRoot, 'egress-probe-out') })
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(outDir, 'egress-check.json'), JSON.stringify(egress, null, 2) + '\n')
  for (const r of egress.results) console.log(`[bench] egress ${r.expect.padEnd(5)} ${r.viaProxy ? 'proxy ' : 'direct'} ${r.url} -> exit ${r.exit}, HTTP ${r.http}`)
  if (!egress.ok || flag('--egress-check-only')) {
    fs.writeFileSync(path.join(outDir, 'proxy.log'), proxyLog())
    teardownNetwork()
    if (!egress.ok) die(`egress check FAILED, nothing was run: ${egress.failures.join('; ')}`)
    console.log(`[bench] egress check passed (${img.image}, Claude Code ${img.claudeCodeVersion}); --egress-check-only: stopping before any session`)
    process.exit(0)
  }
  const auth = authCheck({ image: img.image, outDir: path.join(workRoot, 'auth-probe-out') })
  console.log(`[bench] API key check through the proxy (no tokens): HTTP ${auth.http}`)
  if (!auth.ok) { fs.writeFileSync(path.join(outDir, 'proxy.log'), proxyLog()); teardownNetwork(); die(`the API key did not authenticate (exit ${auth.exit}, HTTP ${auth.http}); nothing was run`) }
  infra = { ...img, egress, auth: { ok: auth.ok, http: auth.http } }
}
const claudeCodeVersion = infra ? infra.claudeCodeVersion : execFileSync('claude', ['--version'], { encoding: 'utf8' }).trim()
const network = infra ? PROFILE : 'unrestricted (host): Windows, no per-process firewall rule configured'

// One `claude -p` session. Container: `docker exec` in the run's container, transcripts in the run's
// own config dir (every .jsonl there belongs to this run). Host (pilot): the local login.
function claudeSession({ ex, outDir: runOut, task, arm, followUp, resume, maxUsd, prevCostUsd }) {
  const prompt = followUp && arm !== 'baseline' ? `${task.statement}\n\n${followUp}` : task.statement
  const pluginDirs = infra ? PLUGIN_DIRS_IN_IMAGE : [FORGE_ROOT, path.resolve(babysitter || '.')]
  const args = claudeArgs({ arm, prompt, model, effort, maxUsd, pluginDirs, resume: arm === 'baseline' ? resume : null, followUp: arm === 'baseline' ? followUp : null })
  const [cmd, cmdArgs, env, cwd] = infra
    ? ['docker', sessionExecArgs({ name: ex.name, arm, claudeArgv: args, timeoutSec: Math.round(timeoutMs / 1000) }), dockerClientEnv(process.env, { withKey: true }), undefined]
    : ['claude', args, sessionEnv(arm), ex.dir]
  const t0 = Date.now()
  return new Promise((resolve) => {
    const child = spawn(cmd, cmdArgs, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''; let err = ''
    const timer = setTimeout(() => child.kill(), timeoutMs + 120_000)
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    child.on('close', (code) => {
      clearTimeout(timer)
      const ms = Date.now() - t0
      let j = null
      try { j = JSON.parse(out.trim().split('\n').filter(Boolean).pop()) } catch { /* not JSON */ }
      fs.writeFileSync(path.join(runOut, `session-${arm}-${Date.now()}.log`), `${out}\n--- stderr ---\n${err}`)
      if (!j || !j.session_id) return resolve({ infra: `session did not start or crashed (exit ${code}): ${(err || out).slice(-300)}`, costUsd: 0, ms })
      const files = infra ? allTranscripts(path.join(runOut, 'claude-config')) : findTranscripts(hostConfigDir, j.session_id)
      const c = costFromTranscripts(files, prices)
      const usd = infra ? Math.max(0, c.usd - prevCostUsd) : c.usd
      const o = sessionOutcome(j, maxUsd)
      resolve({
        sessionId: j.session_id, ms, models: c.models, costUsd: files.length ? usd : Number(j.total_cost_usd) || 0, cumulativeCostUsd: c.usd,
        reportedUsd: j.total_cost_usd ?? null, costSource: files.length ? 'transcripts × bench/prices.json' : 'claude-reported (no transcript found)',
        unpriced: c.unpriced, cutByBudget: o.cutByBudget, ...(o.infra ? { infra: o.infra } : {}),
      })
    })
  })
}

fs.mkdirSync(outDir, { recursive: true })
const progress = path.join(outDir, 'progress.jsonl')
const meta = { date, pilot, exec: execMode, budgetUsd, runCapUsd: Number.isFinite(runCapUsd) ? runCapUsd : null, model, effort, arms, repeats, maxSessions, seed,
  protocolHash, amendment: amendmentFile ? `bench/${path.basename(amendmentFile)}` : null, amendmentHash, tasks: tasks.map((t) => t.id),
  forgeVersion, forgeCommit, claudeCodeVersion, image: infra ? infra.image : null, network, settingSources: 'project,local', permissionMode: 'bypassPermissions',
  configDir: infra ? 'fresh per run (container)' : 'host', modelCutoff: prices.models[model].trainingCutoff,
  auth: infra ? 'API key (container, passed by name to the session only)' : (process.env.ANTHROPIC_API_KEY ? 'api key' : 'Claude Code login'), planned: plan.length }
fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n')

let n = 0
let out
try {
  out = await runAll({ plan, budgetUsd, execRun: async (p, { maxUsd, attempt }) => {
    const runId = `${date}-${p.task.id}-${p.arm}-r${p.repeat}-a${attempt}-${++n}`
    const workDir = path.join(workRoot, runId, 'repo')
    const runOut = path.join(workRoot, runId, 'out')
    fs.mkdirSync(runOut, { recursive: true })
    maxUsd = Math.min(maxUsd, runCapUsd)
    const src = p.task.kind === 'real' ? path.join(sources, p.task.source.repo.replace('/', '__')) : path.join(HERE, 'fixtures', p.task.source.fixture)
    console.log(`[bench] ${runId}: start (cap for this run $${maxUsd})`)
    let lastSession = null
    let spentInRun = 0
    let prevCost = 0
    try {
      const res = await runOne({ task: p.task, arm: p.arm, repeat: p.repeat, src, workDir, maxSessions,
        ...(infra ? { executor: (dir) => startRun({ runId, dir, image: infra.image, outDir: runOut }) } : {}),
        session: async ({ ex, followUp }) => {
          const s = await claudeSession({ ex, outDir: runOut, task: p.task, arm: p.arm, followUp, resume: lastSession, maxUsd: Math.max(0.01, maxUsd - spentInRun), prevCostUsd: prevCost })
          lastSession = s.sessionId || lastSession
          spentInRun += spendOf(s)
          prevCost = s.cumulativeCostUsd ?? prevCost
          return s
        } })
      const line = { ...res, runId, date, pilot, protocolHash, amendmentHash, model, effort, modelCutoff: meta.modelCutoff, forgeVersion: p.arm === 'baseline' ? null : forgeVersion,
        forgeCommit: p.arm === 'baseline' ? null : forgeCommit, claudeCodeVersion, network, exec: execMode, size: p.task.size, type: p.task.type, postCutoff: p.task.postCutoff, kind: p.task.kind, seed }
      console.log(`[bench] ${runId}: ${res.infra ? `INFRA ${res.infra}` : `success=${res.success} within3=${res.successWithin3} $${res.costUsdTotal} (billed-max $${res.spentUsdTotal}) ${Math.round((res.timeMsTotal || 0) / 1000)}s${res.cutByBudget ? ' CUT BY CAP' : ''}`}`)
      return line
    } catch (e) {
      console.log(`[bench] ${runId}: INFRA runner error ${e.message}`)
      return { task: p.task.id, arm: p.arm, infra: `runner error: ${String(e.message).slice(0, 300)}`, costUsd: spentInRun, costUsdTotal: spentInRun, spentUsdTotal: spentInRun, runId, date, pilot, protocolHash, amendmentHash, size: p.task.size, type: p.task.type, postCutoff: p.task.postCutoff }
    }
  }, onResult: (line) => fs.appendFileSync(progress, JSON.stringify(line) + '\n') })
} finally {
  if (infra) { fs.writeFileSync(path.join(outDir, 'proxy.log'), proxyLog()); teardownNetwork() }
}

fs.writeFileSync(path.join(outDir, 'runs.jsonl'), out.results.map((r) => JSON.stringify({ ...r, pilot })).join('\n') + '\n')
fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify({ ...meta, spentUsd: out.spentUsd, partial: out.partial, skipped: out.skipped, completed: out.results.length }, null, 2) + '\n')
console.log(`[bench] done: ${out.results.length} run line(s), spent $${out.spentUsd} of $${budgetUsd} (budget accounting: max of transcript and Claude-reported cost)${out.partial ? `, PARTIAL (${out.skipped} planned run(s) not started)` : ''}. Results: ${outDir}`)
