#!/usr/bin/env node
// grade.mjs — the blinded grader and its proofs (PROTOCOL v2 §4.1), after bench/run.mjs.
//
//   node bench/grade.mjs --results <dir> --ceiling-usd <total> --babysitter-plugin <dir>
//        [--runs <runId,runId>] [--work C:/tmp/forge-bench] [--sources C:/tmp/gap-sources] [--seed 20261218]
//
// For every completed, unexcluded run (or the --runs subset), in a seeded random order:
//   1. the run's final diff is normalised (bench/lib/blind.mjs) and sent, alone, with the statement, the
//      test command and one pre-existing test file, to the pinned OpenAI model — from a grader container
//      whose network reaches api.openai.com only; the key goes in by name (FORGE_BENCH_OPENAI_API_KEY);
//   2. every claimed defect's test is run on the arm's result and on the reference solution, each in its
//      own container that installed its dependencies and was then disconnected from every network;
//   3. grades.jsonl gets the proven count (the primary metric); every claim, proven or not, is kept in
//      grader/<runId>.claims.json. Unproven claims are never scored.
// --ceiling-usd is a runaway guard on grader spend (estimated before each call from the request size and
// the maximum output); the analysis treats an ungraded run as unpublishable.
//
//   node bench/grade.mjs --egress-check-only --babysitter-plugin <dir>
//        Builds the image, sets up both networks, runs both egress checks and tears down. No key, no spend.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { missingKeys } from './lib/keys.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FORGE_ROOT = path.resolve(HERE, '..')
const argv = process.argv.slice(2)
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d }
const die = (m) => { console.error(`[grade] ${m}`); process.exit(2) }

const egressOnly = argv.includes('--egress-check-only')
const missing = missingKeys(process.env, { arms: false })
if (missing.length && !egressOnly) die(`missing ${missing.join(' and ')}: the grader reads its key only from that variable (never from a local secrets file or OPENAI_API_KEY); nothing was run`)

const { loadTasks } = await import('./lib/task.mjs')
const { isScored } = await import('./lib/completion.mjs')
const { graderRequest, responseText, parseGraderOutput, graderCostUsd, graderCallArgv, pendingGrades, MAX_OUTPUT_TOKENS, GRADER_MODEL } = await import('./lib/grader.mjs')
const { proveClaims, defectScore } = await import('./lib/proof.mjs')
const { copyReference, copyResult } = await import('./lib/reference.mjs')
const { assertOutsideRepos } = await import('./lib/workspace.mjs')
const { mulberry32 } = await import('./lib/stats.mjs')

const dir = egressOnly ? path.resolve(arg('--work', 'C:/tmp/forge-bench'), 'grader-egress-check') : path.resolve(arg('--results', ''))
if (egressOnly) fs.mkdirSync(dir, { recursive: true })
else if (!fs.existsSync(path.join(dir, 'runs.jsonl'))) die(`no runs.jsonl in ${dir}`)
const ceilingUsd = egressOnly ? 0 : Number(arg('--ceiling-usd', NaN))
if (!egressOnly && (!Number.isFinite(ceilingUsd) || ceilingUsd <= 0)) die('--ceiling-usd <total> is required (a runaway guard on grader spend)')
const workRoot = path.resolve(arg('--work', 'C:/tmp/forge-bench'))
assertOutsideRepos(workRoot, [FORGE_ROOT, 'C:/Dev'])
const sources = path.resolve(arg('--sources', 'C:/tmp/gap-sources'))
const prices = JSON.parse(fs.readFileSync(path.join(HERE, 'prices.json'), 'utf8'))
const tasks = new Map(loadTasks(path.join(HERE, 'tasks')).map((t) => [t.id, t]))
const only = arg('--runs', null) ? new Set(arg('--runs').split(',')) : null
const regrade = argv.includes('--regrade')
const earlier = !egressOnly && fs.existsSync(path.join(dir, 'grades.jsonl')) ? fs.readFileSync(path.join(dir, 'grades.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) : []
const pending = pendingGrades(egressOnly ? [{ runId: 'none', status: 'completed' }] : fs.readFileSync(path.join(dir, 'runs.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l))
  .filter((r) => isScored(r) && (!only || only.has(r.runId))), earlier, { regrade })
const runs = pending.runs
if (!runs.length) die('no completed run left to grade (already graded runs are skipped; --regrade grades them again)')
const rng = mulberry32(Number(arg('--seed', '20261218')))
const order = [...runs]
for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [order[i], order[j]] = [order[j], order[i]] }

const { buildImage, setupNetwork, teardownNetwork, setupGraderNetwork, teardownGraderNetwork, egressCheck, graderAuthCheck, startGrader, startRun, isolate, proxyLog } = await import('./lib/container-infra.mjs')
const { realDocker, graderExecArgs, GRADER_PROXY } = await import('./lib/container.mjs')
const hostClaude = execFileSync('claude', ['--version'], { encoding: 'utf8' }).trim().split(/\s/)[0]
const img = buildImage({ forgeRoot: FORGE_ROOT, babysitterDir: path.resolve(arg('--babysitter-plugin', '.')), ctxRoot: workRoot, claudeCodeVersion: hostClaude, babysitterSdkVersion: arg('--babysitter-sdk', '6.0.3') })
const gdir = path.join(dir, 'grader')
fs.mkdirSync(gdir, { recursive: true })
setupNetwork(img.image)
setupGraderNetwork(img.image)
const teardown = () => { fs.writeFileSync(path.join(gdir, 'proxy.log'), proxyLog()); fs.writeFileSync(path.join(gdir, 'grader-proxy.log'), proxyLog(GRADER_PROXY)); teardownNetwork(); teardownGraderNetwork() }
try {
  const armEgress = egressCheck({ image: img.image, outDir: path.join(workRoot, 'egress-probe-out') })
  const graderEgress = egressCheck({ image: img.image, outDir: path.join(workRoot, 'grader-egress-probe-out'), grader: true })
  fs.writeFileSync(path.join(gdir, 'egress-check.json'), JSON.stringify({ arms: armEgress, grader: graderEgress }, null, 2) + '\n')
  for (const r of [...armEgress.results.map((x) => ({ ...x, net: 'arms  ' })), ...graderEgress.results.map((x) => ({ ...x, net: 'grader' }))]) console.log(`[grade] egress ${r.net} ${r.expect.padEnd(5)} ${r.viaProxy ? 'proxy ' : 'direct'} ${r.url} -> exit ${r.exit}, HTTP ${r.http}`)
  if (!armEgress.ok || !graderEgress.ok) throw new Error(`egress check FAILED, nothing was graded: ${[...armEgress.failures, ...graderEgress.failures].join('; ')}`)
  if (egressOnly) { console.log('[grade] both egress checks passed; --egress-check-only: stopping before any call'); process.exitCode = 0 } else {
  const auth = graderAuthCheck({ image: img.image, outDir: path.join(workRoot, 'grader-auth-probe-out') })
  console.log(`[grade] grader key check through the grader proxy (no tokens): HTTP ${auth.http}`)
  if (!auth.ok) throw new Error(`the grader key did not authenticate (HTTP ${auth.http}); nothing was graded`)

  let spent = pending.spentUsd // earlier grader spend in this results dir counts against the ceiling
  for (const [k, run] of order.entries()) {
    const task = tasks.get(run.task)
    const src = task.kind === 'real' ? path.join(sources, task.source.repo.replace('/', '__')) : path.join(HERE, 'fixtures', task.source.fixture)
    const diff = fs.readFileSync(run.diffFile, 'utf8')
    const ex0 = task.preTests[0]
    const exampleTest = ex0 ? { path: ex0, content: task.kind === 'real' ? execFileSync('git', ['show', `${task.source.parentSha}:${ex0}`], { cwd: src }).toString() : fs.readFileSync(path.join(src, ex0), 'utf8') } : null
    const req = graderRequest({ task, statement: task.statement, diff, exampleTest })
    const p = prices.models[GRADER_MODEL]
    const estimate = (JSON.stringify(req).length / 3 * p.input + MAX_OUTPUT_TOKENS * p.output) / 1e6
    if (spent + estimate > ceilingUsd) { console.log(`[grade] stopping before submission ${k + 1}: spent $${spent.toFixed(2)} + estimate $${estimate.toFixed(2)} > ceiling $${ceilingUsd}`); break }
    const reqName = `submission-${k + 1}.request.json`
    const respName = `submission-${k + 1}.response.json`
    fs.writeFileSync(path.join(gdir, reqName), JSON.stringify(req))
    const g = startGrader({ image: img.image, outDir: gdir })
    let http
    try { http = String(realDocker(graderExecArgs({ name: g.name, argv: graderCallArgv(`/out/${reqName}`, `/out/${respName}`) }), { withKey: 'grader', timeoutMs: 65 * 60_000 }).stdout).trim() } finally { g.dispose() }
    let resp = null
    try { resp = JSON.parse(fs.readFileSync(path.join(gdir, respName), 'utf8')) } catch { /* no answer */ }
    const cost = resp && resp.usage ? graderCostUsd(resp.usage, prices) : 0
    spent += cost
    const base = { runId: run.runId, task: run.task, arm: run.arm, submission: k + 1, regrade, http, graderModel: resp && resp.model, graderResponseId: resp && resp.id, usage: resp && resp.usage, graderCostUsd: cost }
    if (http !== '200' || !resp) { fs.appendFileSync(path.join(dir, 'grades.jsonl'), JSON.stringify({ ...base, graded: false, error: `grader call failed (HTTP ${http})` }) + '\n'); console.log(`[grade] ${run.runId}: grader call failed (HTTP ${http})`); continue }
    let parsed
    try { parsed = parseGraderOutput(responseText(resp)) } catch (e) { fs.appendFileSync(path.join(dir, 'grades.jsonl'), JSON.stringify({ ...base, graded: false, error: e.message }) + '\n'); continue }

    // Proofs: the arm's result and the reference, each installed, then cut off from every network.
    const pdir = path.join(workRoot, 'grade', run.runId)
    const resultDir = copyResult(task, { src, benchDir: HERE, dest: path.join(pdir, 'result'), diffFile: run.diffFile })
    const refDir = copyReference(task, { src, benchDir: HERE, dest: path.join(pdir, 'reference') })
    let resultEx = null
    let refEx = null
    let proofs
    try {
      resultEx = startRun({ runId: `proof-r-${k + 1}`, dir: resultDir, image: img.image, outDir: path.join(pdir, 'out-result'), diffName: 'proof.diff' })
      refEx = startRun({ runId: `proof-f-${k + 1}`, dir: refDir, image: img.image, outDir: path.join(pdir, 'out-reference'), diffName: 'proof.diff' })
      for (const ex of [resultEx, refEx]) { const i = ex.sh(task.install, { timeoutMs: 20 * 60_000 }); if (!i.ok) throw new Error(`install failed in ${ex.name}: ${i.tail.slice(-300)}`) }
      const iso = [isolate(resultEx.name), isolate(refEx.name)]
      proofs = await proveClaims({ claims: parsed.claims, resultEx, referenceEx: refEx, task })
      fs.writeFileSync(path.join(gdir, `${run.runId}.claims.json`), JSON.stringify({ ...base, isolation: iso, proven: proofs.proven, unproven: proofs.unproven, malformed: parsed.malformed }, null, 2) + '\n')
    } finally { if (resultEx) await resultEx.dispose(); if (refEx) await refEx.dispose() }
    const line = { ...base, graded: true, provenDefects: defectScore(proofs), proven: proofs.proven.map((c) => ({ id: c.id, severity: c.severity, summary: c.summary, testPath: c.testPath })),
      unprovenClaims: proofs.unproven.length + parsed.malformed.length }
    fs.appendFileSync(path.join(dir, 'grades.jsonl'), JSON.stringify(line) + '\n')
    console.log(`[grade] submission ${k + 1}: ${parsed.claims.length} claim(s), ${line.provenDefects} proven, ${line.unprovenClaims} unproven; $${cost.toFixed(2)} (total $${spent.toFixed(2)})`)
  }
  console.log(`[grade] done: grader spend $${spent.toFixed(2)} of the $${ceilingUsd} ceiling. Next: node bench/analyze.mjs --results ${dir}`)
  }
} catch (e) {
  console.error(`[grade] ${e.message}`)
  process.exitCode = 1
} finally { teardown() }
