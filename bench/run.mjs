#!/usr/bin/env node
// run.mjs — runs the benchmark (PROTOCOL.md). Each run: a fresh copy outside every repository with
// no git remote, the arm's `claude -p` session(s), then grading with the hidden tests.
//
//   node bench/run.mjs --tasks <id,id|all> --arms baseline,forge --repeats 3 --budget-usd <cap>
//        [--pilot] [--out bench/results/<date>[-pilot]] [--work C:/tmp/forge-bench]
//        [--sources C:/tmp/gap-sources] [--model claude-opus-5-5] [--effort high] [--max-sessions 3]
//        [--seed 20261216] [--babysitter-plugin <dir>] [--session-timeout-min 90] [--run-cap-usd <n>] [--dry-run]
//
// --run-cap-usd caps one run (all its sessions) below the remaining budget, so one expensive run
// cannot use up a small budget (the pilot uses it); the run's line then says cutByBudget.
//
// --budget-usd is required: the runner stops cleanly at the cap and marks the results partial.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { loadTasks } from './lib/task.mjs'
import { assertOutsideRepos } from './lib/workspace.mjs'
import { planRuns, runAll, runOne, claudeArgs, sessionEnv, findTranscripts, costFromTranscripts } from './lib/runner.mjs'
import { protocolHashOf } from './lib/protocol.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FORGE_ROOT = path.resolve(HERE, '..')
const argv = process.argv.slice(2)
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d }
const flag = (k) => argv.includes(k)
const die = (m) => { console.error(`[bench] ${m}`); process.exit(2) }

const budgetUsd = Number(arg('--budget-usd', NaN))
if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) die('--budget-usd <cap> is required')
const pilot = flag('--pilot')
const date = new Date().toISOString().slice(0, 10)
const outDir = path.resolve(arg('--out', path.join(HERE, 'results', `${date}${pilot ? '-pilot' : ''}`)))
const workRoot = path.resolve(arg('--work', 'C:/tmp/forge-bench'))
assertOutsideRepos(workRoot, [FORGE_ROOT, 'C:/Dev'])
const sources = path.resolve(arg('--sources', 'C:/tmp/gap-sources'))
const model = arg('--model', 'claude-opus-5-5')
const effort = arg('--effort', 'high')
const arms = arg('--arms', 'baseline,forge').split(',')
const repeats = Number(arg('--repeats', '3'))
const maxSessions = Number(arg('--max-sessions', '3'))
const seed = Number(arg('--seed', '20261216'))
const timeoutMs = Number(arg('--session-timeout-min', '90')) * 60_000
const runCapUsd = Number(arg('--run-cap-usd', 'Infinity'))
const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')

const all = loadTasks(path.join(HERE, 'tasks'))
const wanted = arg('--tasks', 'all')
const tasks = (wanted === 'all' ? all : wanted.split(',').map((id) => all.find((t) => t.id === id) || die(`no task ${id}`)))
for (const t of tasks) if (!(t.validation && t.validation.ok)) die(`task ${t.id} is not validated; run bench/validate.mjs first`)

const prices = JSON.parse(fs.readFileSync(path.join(HERE, 'prices.json'), 'utf8'))
if (!prices.models[model]) die(`no pinned price for ${model} in bench/prices.json`)
const protocolHash = protocolHashOf(fs.readFileSync(path.join(HERE, 'PROTOCOL.md'), 'utf8'))
const forgeVersion = JSON.parse(fs.readFileSync(path.join(FORGE_ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version
const forgeCommit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: FORGE_ROOT }).toString().trim()
const claudeCodeVersion = execFileSync('claude', ['--version'], { encoding: 'utf8' }).trim()
const babysitter = arg('--babysitter-plugin', null)
if (arms.some((a) => a !== 'baseline') && !babysitter) die('--babysitter-plugin <dir> is required for a Forge arm (Forge requires babysitter)')
const pluginDirs = [FORGE_ROOT, ...(babysitter ? [path.resolve(babysitter)] : [])]

const plan = planRuns({ tasks, arms, repeats, seed })
if (flag('--dry-run')) { for (const p of plan) console.log(`${p.task.id}\t${p.arm}\t#${p.repeat}\torder ${p.order}`); process.exit(0) }

// One `claude -p` session; returns cost from the transcripts × pinned prices.
function claudeSession({ dir, task, arm, followUp, resume, maxUsd }) {
  const prompt = followUp && arm !== 'baseline' ? `${task.statement}\n\n${followUp}` : task.statement
  const args = claudeArgs({ arm, prompt, model, effort, maxUsd, pluginDirs, resume: arm === 'baseline' ? resume : null, followUp: arm === 'baseline' ? followUp : null })
  const t0 = Date.now()
  return new Promise((resolve) => {
    const child = spawn('claude', args, { cwd: dir, env: sessionEnv(arm), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''; let err = ''
    const timer = setTimeout(() => child.kill(), timeoutMs)
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    child.on('close', (code) => {
      clearTimeout(timer)
      const ms = Date.now() - t0
      let j = null
      try { j = JSON.parse(out.trim().split('\n').filter(Boolean).pop()) } catch { /* not JSON */ }
      fs.writeFileSync(path.join(dir, '..', `session-${arm}-${Date.now()}.log`), `${out}\n--- stderr ---\n${err}`)
      if (!j || !j.session_id) return resolve({ infra: `session did not start or crashed (exit ${code}): ${(err || out).slice(-300)}`, costUsd: 0, ms })
      const files = findTranscripts(configDir, j.session_id)
      const c = costFromTranscripts(files, prices)
      const budgetCut = /budget/i.test(String(j.subtype || '')) || /max.?budget/i.test(String(j.result || ''))
      const apiDown = j.is_error && /overloaded|5\d\d|rate.?limit|ECONN|authentication/i.test(String(j.result || ''))
      resolve({
        sessionId: j.session_id, ms, models: c.models, costUsd: files.length ? c.usd : Number(j.total_cost_usd) || 0,
        reportedUsd: j.total_cost_usd ?? null, costSource: files.length ? 'transcripts × bench/prices.json' : 'claude-reported (no transcript found)',
        unpriced: c.unpriced, cutByBudget: budgetCut, ...(apiDown ? { infra: `API error: ${String(j.result).slice(0, 200)}` } : {}),
      })
    })
  })
}

fs.mkdirSync(outDir, { recursive: true })
const progress = path.join(outDir, 'progress.jsonl')
const meta = { date, pilot, budgetUsd, runCapUsd: Number.isFinite(runCapUsd) ? runCapUsd : null, model, effort, arms, repeats, maxSessions, seed, protocolHash, forgeVersion, forgeCommit, claudeCodeVersion,
  network: 'unrestricted (host): Windows, no per-process firewall rule configured', settingSources: 'project,local', permissionMode: 'bypassPermissions',
  modelCutoff: prices.models[model].trainingCutoff, auth: process.env.ANTHROPIC_API_KEY ? 'api key' : 'Claude Code login', planned: plan.length }
fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n')

let n = 0
const out = await runAll({ plan, budgetUsd, execRun: async (p, { maxUsd, attempt }) => {
  const runId = `${date}-${p.task.id}-${p.arm}-r${p.repeat}-a${attempt}-${++n}`
  const workDir = path.join(workRoot, runId, 'repo')
  maxUsd = Math.min(maxUsd, runCapUsd)
  const src = p.task.kind === 'real' ? path.join(sources, p.task.source.repo.replace('/', '__')) : path.join(HERE, 'fixtures', p.task.source.fixture)
  console.log(`[bench] ${runId}: start (budget left $${maxUsd})`)
  let lastSession = null
  let spentInRun = 0
  try {
    const res = await runOne({ task: p.task, arm: p.arm, repeat: p.repeat, src, workDir, maxSessions,
      session: async ({ dir, followUp }) => {
        const s = await claudeSession({ dir, task: p.task, arm: p.arm, followUp, resume: lastSession, maxUsd: Math.max(0.01, maxUsd - spentInRun) })
        lastSession = s.sessionId || lastSession
        spentInRun += s.costUsd || 0
        return s
      } })
    const line = { ...res, runId, date, pilot, protocolHash, model, effort, modelCutoff: meta.modelCutoff, forgeVersion: p.arm === 'baseline' ? null : forgeVersion,
      forgeCommit: p.arm === 'baseline' ? null : forgeCommit, claudeCodeVersion, network: meta.network, size: p.task.size, type: p.task.type, postCutoff: p.task.postCutoff, kind: p.task.kind, seed }
    console.log(`[bench] ${runId}: ${res.infra ? `INFRA ${res.infra}` : `success=${res.success} within3=${res.successWithin3} $${res.costUsdTotal} ${Math.round((res.timeMsTotal || 0) / 1000)}s`}`)
    return line
  } catch (e) {
    console.log(`[bench] ${runId}: INFRA runner error ${e.message}`)
    return { task: p.task.id, arm: p.arm, infra: `runner error: ${String(e.message).slice(0, 300)}`, costUsd: spentInRun, costUsdTotal: spentInRun, runId, date, pilot, protocolHash, size: p.task.size, type: p.task.type, postCutoff: p.task.postCutoff }
  }
}, onResult: (line) => fs.appendFileSync(progress, JSON.stringify(line) + '\n') })

fs.writeFileSync(path.join(outDir, 'runs.jsonl'), out.results.map((r) => JSON.stringify({ ...r, pilot })).join('\n') + '\n')
fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify({ ...meta, spentUsd: out.spentUsd, partial: out.partial, skipped: out.skipped, completed: out.results.length }, null, 2) + '\n')
console.log(`[bench] done: ${out.results.length} run line(s), spent $${out.spentUsd} of $${budgetUsd}${out.partial ? `, PARTIAL (${out.skipped} planned run(s) not started)` : ''}. Results: ${outDir}`)
