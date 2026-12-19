#!/usr/bin/env node
// run.mjs — runs the arms of the benchmark under PROTOCOL v2 (bench/PROTOCOL.md). Each run: a fresh copy
// with no git remote in its own container, ONE `claude -p` session that is kept alive until the arm's
// process has finished, then grading inside the same container with every network disconnected: hidden
// PR tests, existing tests, checks, frozen edge-case tests, static analysis, mutation score and diff
// stats. The blinded grader and the proofs run afterwards, in bench/grade.mjs.
//
//   node bench/run.mjs --tasks <id,id> --ceiling-usd <total> --babysitter-plugin <dir>
//        [--arms baseline,forge] [--calibration] [--out bench/results/<date>[-calibration]]
//        [--work C:/tmp/forge-bench] [--sources C:/tmp/gap-sources] [--model claude-opus-5-5]
//        [--effort high] [--seed 20261218] [--session-timeout-min 360] [--babysitter-sdk 6.0.3]
//        [--dry-run] [--egress-check-only]
//
// Keys (PROTOCOL v2 §7): FORGE_BENCH_ANTHROPIC_API_KEY and FORGE_BENCH_OPENAI_API_KEY must be set; the
// runner refuses to start otherwise. Only the arms' key is used here, passed by name to the session.
// There is NO per-run cap. --ceiling-usd is a total runaway guard: each session gets the whole remaining
// ceiling as --max-budget-usd, and a run cut by it is `unfinished`, never scored.
// Completion: a Forge run is `completed` only when its forge-ship Workflow state says so
// (bench/lib/completion.mjs); otherwise it is `unfinished` and never scored.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { loadTasks } from './lib/task.mjs'
import { assertOutsideRepos } from './lib/workspace.mjs'
import { planRuns, runAll, runOne, claudeArgs, allTranscripts, costFromTranscripts, sessionOutcome, assertArms, spendOf } from './lib/runner.mjs'
import { protocolHashOf } from './lib/protocol.mjs'
import { missingKeys } from './lib/keys.mjs'
import { workflowStates, runStatus } from './lib/completion.mjs'
import { loadEdgeManifest, verifyEdgeFiles, edgeContents } from './lib/edge.mjs'
import { qualityOf } from './lib/quality.mjs'
import { referenceFiles } from './lib/reference.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FORGE_ROOT = path.resolve(HERE, '..')
const argv = process.argv.slice(2)
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d }
const flag = (k) => argv.includes(k)
const die = (m) => { console.error(`[bench] ${m}`); process.exit(2) }

// ── arguments that protocol v2 removed are refused before anything else ───────────────────────────────
if (flag('--run-cap-usd')) die('protocol v2 has no per-run cap (--run-cap-usd was the superseded amendment\'s); use --ceiling-usd <total> as a runaway guard only')
if (flag('--budget-usd')) die('--budget-usd is protocol v1; protocol v2 takes --ceiling-usd <total> (a runaway guard, not a per-run cap)')
if (flag('--exec') && arg('--exec') !== 'container') die('protocol v2 runs every session in a container')
const dryRun = flag('--dry-run')
const egressOnly = flag('--egress-check-only')
if (!dryRun && !egressOnly) {
  const missing = missingKeys(process.env)
  if (missing.length) die(`missing ${missing.join(' and ')}: the benchmark reads its keys only from these variables (never from a local secrets file or ANTHROPIC_API_KEY / OPENAI_API_KEY); nothing was run`)
}
const ceilingUsd = Number(arg('--ceiling-usd', NaN))
if (!Number.isFinite(ceilingUsd) || ceilingUsd <= 0) die('--ceiling-usd <total> is required (a runaway guard for the whole run)')

const calibration = flag('--calibration')
const date = new Date().toISOString().slice(0, 10)
const outDir = path.resolve(arg('--out', path.join(HERE, 'results', `${date}${calibration ? '-calibration' : ''}`)))
const workRoot = path.resolve(arg('--work', 'C:/tmp/forge-bench'))
assertOutsideRepos(workRoot, [FORGE_ROOT, 'C:/Dev'])
const sources = path.resolve(arg('--sources', 'C:/tmp/gap-sources'))
const model = arg('--model', 'claude-opus-5-5')
const effort = arg('--effort', 'high')
let arms
try { arms = assertArms(arg('--arms', 'baseline,forge').split(',')) } catch (e) { die(e.message) }
const seed = Number(arg('--seed', '20261218'))
const timeoutMs = Number(arg('--session-timeout-min', '360')) * 60_000

const all = loadTasks(path.join(HERE, 'tasks'))
const wanted = arg('--tasks', null)
if (!wanted) die('--tasks <id,id> is required')
const tasks = wanted.split(',').map((id) => all.find((t) => t.id === id) || die(`no task ${id}`))
for (const t of tasks) if (!(t.validation && t.validation.ok)) die(`task ${t.id} is not validated`)
const edgeMan = loadEdgeManifest(HERE)
const edgeProblems = verifyEdgeFiles(HERE, edgeMan)
if (edgeProblems.length) die(`frozen edge tests do not match bench/edge/MANIFEST.json: ${edgeProblems.join('; ')}`)
for (const t of tasks) if (!(edgeMan.tasks[t.id] || []).length) die(`task ${t.id} has no frozen edge tests`)

const prices = JSON.parse(fs.readFileSync(path.join(HERE, 'prices.json'), 'utf8'))
if (!prices.models[model]) die(`no pinned price for ${model} in bench/prices.json`)
const protocolHash = protocolHashOf(fs.readFileSync(path.join(HERE, 'PROTOCOL.md'), 'utf8'))
const forgeVersion = JSON.parse(fs.readFileSync(path.join(FORGE_ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version
const forgeCommit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: FORGE_ROOT }).toString().trim()
const babysitter = arg('--babysitter-plugin', null)
if (arms.includes('forge') && !babysitter) die('--babysitter-plugin <dir> is required for the Forge arm (Forge requires babysitter)')

const plan = planRuns({ tasks, arms, repeats: 1, seed })
if (dryRun) { for (const p of plan) console.log(`${p.task.id}\t${p.task.size}\t${p.arm}\torder ${p.order}`); process.exit(0) }

// ── container infrastructure (built and checked before anything is spent) ────────────────────────
const { buildImage, setupNetwork, teardownNetwork, egressCheck, authCheck, proxyLog, startRun, isolate, PLUGIN_DIRS_IN_IMAGE } = await import('./lib/container-infra.mjs')
const { sessionExecArgs, dockerClientEnv, PROFILE } = await import('./lib/container.mjs')
const hostClaude = execFileSync('claude', ['--version'], { encoding: 'utf8' }).trim().split(/\s/)[0]
const img = buildImage({ forgeRoot: FORGE_ROOT, babysitterDir: path.resolve(babysitter || '.'), ctxRoot: workRoot, claudeCodeVersion: hostClaude, babysitterSdkVersion: arg('--babysitter-sdk', '6.0.3') })
setupNetwork(img.image)
const egress = egressCheck({ image: img.image, outDir: path.join(workRoot, 'egress-probe-out') })
fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(path.join(outDir, 'egress-check.json'), JSON.stringify(egress, null, 2) + '\n')
for (const r of egress.results) console.log(`[bench] egress ${r.expect.padEnd(5)} ${r.viaProxy ? 'proxy ' : 'direct'} ${r.url} -> exit ${r.exit}, HTTP ${r.http}`)
if (!egress.ok || egressOnly) {
  fs.writeFileSync(path.join(outDir, 'proxy.log'), proxyLog())
  teardownNetwork()
  if (!egress.ok) die(`egress check FAILED, nothing was run: ${egress.failures.join('; ')}`)
  console.log(`[bench] egress check passed (${img.image}, Claude Code ${img.claudeCodeVersion}); --egress-check-only: stopping before any session`)
  process.exit(0)
}
const auth = authCheck({ image: img.image, outDir: path.join(workRoot, 'auth-probe-out') })
console.log(`[bench] arms key check through the proxy (no tokens): HTTP ${auth.http}`)
if (!auth.ok) { fs.writeFileSync(path.join(outDir, 'proxy.log'), proxyLog()); teardownNetwork(); die(`the arms key did not authenticate (exit ${auth.exit}, HTTP ${auth.http}); nothing was run`) }

// One `claude -p` session in the run's container. CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0 (containerEnv)
// keeps it alive until /forge:ship's background Workflow has finished; `timeout` is the time guard.
function claudeSession({ ex, runOut, task, arm, maxUsd, prevCostUsd }) {
  const args = claudeArgs({ arm, prompt: task.statement, model, effort, maxUsd, pluginDirs: PLUGIN_DIRS_IN_IMAGE })
  const cmdArgs = sessionExecArgs({ name: ex.name, arm, claudeArgv: args, timeoutSec: Math.round(timeoutMs / 1000) })
  const t0 = Date.now()
  return new Promise((resolve) => {
    const child = spawn('docker', cmdArgs, { env: dockerClientEnv(process.env, { withKey: 'arm' }), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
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
      const timedOut = code === 124 || code === null
      const files = allTranscripts(path.join(runOut, 'claude-config'))
      const c = costFromTranscripts(files, prices)
      const usd = Math.max(0, c.usd - prevCostUsd)
      if (!j && !timedOut && !files.length) return resolve({ infra: `session did not start or crashed (exit ${code}): ${(err || out).slice(-300)}`, costUsd: 0, ms })
      const o = j ? sessionOutcome(j, maxUsd) : { cutByBudget: false, infra: null }
      resolve({
        result: j, timedOut, sessionId: j ? j.session_id : null, ms, models: c.models, costUsd: usd, cumulativeCostUsd: c.usd,
        reportedUsd: j ? j.total_cost_usd ?? null : null, costSource: 'transcripts × bench/prices.json', unpriced: c.unpriced,
        cutByBudget: o.cutByBudget, ...(o.infra ? { infra: o.infra } : {}),
      })
    })
  })
}

const progress = path.join(outDir, 'progress.jsonl')
const meta = { protocolVersion: 2, date, calibration, ceilingUsd, perRunCap: null, model, effort, arms, repeats: 1, seed, protocolHash, edgeHash: edgeMan.hash,
  tasks: tasks.map((t) => t.id), forgeVersion, forgeCommit, claudeCodeVersion: img.claudeCodeVersion, image: img.image, network: PROFILE,
  settingSources: 'project,local', permissionMode: 'bypassPermissions', configDir: 'fresh per run (container)', bgWaitCeilingMs: 0,
  modelCutoff: prices.models[model].trainingCutoff, auth: 'FORGE_BENCH_ANTHROPIC_API_KEY, passed by name to the session as ANTHROPIC_API_KEY', planned: plan.length }
fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n')

let n = 0
let out
try {
  out = await runAll({ plan, budgetUsd: ceilingUsd, execRun: async (p, { maxUsd, attempt }) => {
    const runId = `${date}-${p.task.id}-${p.arm}-a${attempt}-${++n}`
    const workDir = path.join(workRoot, runId, 'repo')
    const runOut = path.join(workRoot, runId, 'out')
    fs.mkdirSync(runOut, { recursive: true })
    const src = p.task.kind === 'real' ? path.join(sources, p.task.source.repo.replace('/', '__')) : path.join(HERE, 'fixtures', p.task.source.fixture)
    console.log(`[bench] ${runId}: start (remaining ceiling $${maxUsd}; no per-run cap)`)
    let spentInRun = 0
    try {
      const res = await runOne({ task: p.task, arm: p.arm, repeat: 1, src, workDir, maxSessions: 1, opts: { timeoutMs: 10 * 60_000 },
        executor: (dir) => startRun({ runId, dir, image: img.image, outDir: runOut }),
        session: async ({ ex }) => {
          const s = await claudeSession({ ex, runOut, task: p.task, arm: p.arm, maxUsd, prevCostUsd: 0 })
          spentInRun += spendOf(s)
          return s
        },
        hooks: {
          status: (s) => runStatus({ arm: p.arm, session: s.result, states: workflowStates(path.join(runOut, 'claude-config')), ceilingHit: !!s.cutByBudget, timedOut: !!s.timedOut }),
          isolate: (ex) => { const iso = isolate(ex.name); fs.writeFileSync(path.join(runOut, 'isolation.json'), JSON.stringify(iso, null, 2) + '\n') },
          quality: (ex, { baseSha }) => {
            const { finalDiff, ...q } = qualityOf(ex, { task: p.task, baseSha, edges: edgeContents(HERE, p.task.id, edgeMan), refFiles: referenceFiles(p.task, { src, benchDir: HERE }) })
            fs.writeFileSync(path.join(runOut, 'graded.diff'), finalDiff)
            return q
          },
        } })
      const line = { ...res, runId, date, calibration, protocolVersion: 2, protocolHash, edgeHash: edgeMan.hash, model, effort, modelCutoff: meta.modelCutoff,
        forgeVersion: p.arm === 'baseline' ? null : forgeVersion, forgeCommit: p.arm === 'baseline' ? null : forgeCommit, claudeCodeVersion: img.claudeCodeVersion,
        network: PROFILE, size: p.task.size, type: p.task.type, postCutoff: p.task.postCutoff, kind: p.task.kind, seed, diffFile: path.join(runOut, 'graded.diff') }
      console.log(`[bench] ${runId}: ${res.infra ? `INFRA ${res.infra}` : res.status === 'unfinished' ? `UNFINISHED (${res.unfinishedReason}) $${res.costUsdTotal}` : `completed $${res.costUsdTotal} ${Math.round((res.timeMsTotal || 0) / 1000)}s hidden=${res.hiddenPass} edge=${res.edgePassRate} sec+${res.securityIntroduced} mut=${res.mutationScore}`}`)
      return line
    } catch (e) {
      console.log(`[bench] ${runId}: INFRA runner error ${e.message}`)
      return { task: p.task.id, arm: p.arm, infra: `runner error: ${String(e.message).slice(0, 300)}`, costUsd: spentInRun, costUsdTotal: spentInRun, spentUsdTotal: spentInRun, runId, date, calibration, protocolVersion: 2, protocolHash, size: p.task.size, type: p.task.type, postCutoff: p.task.postCutoff }
    }
  }, onResult: (line) => fs.appendFileSync(progress, JSON.stringify(line) + '\n') })
} finally {
  fs.writeFileSync(path.join(outDir, 'proxy.log'), proxyLog())
  teardownNetwork()
}

fs.writeFileSync(path.join(outDir, 'runs.jsonl'), out.results.map((r) => JSON.stringify(r)).join('\n') + '\n')
fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify({ ...meta, spentUsd: out.spentUsd, partial: out.partial, skipped: out.skipped, completed: out.results.length }, null, 2) + '\n')
console.log(`[bench] done: ${out.results.length} run line(s), spent $${out.spentUsd} of the $${ceilingUsd} ceiling${out.partial ? `, PARTIAL (${out.skipped} planned run(s) not started)` : ''}. Results: ${outDir}. Next: bench/grade.mjs --results ${outDir}`)
