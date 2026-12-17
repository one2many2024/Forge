#!/usr/bin/env node
// Validate frozen hidden tests before any run (PROTOCOL §3): every hidden test fails at the parent
// and passes at the reference; every listed pre-existing test passes at the parent; checks pass at
// the reference.
//
//   node bench/validate.mjs --task <id> [--source <pinned clone dir>] [--work <dir>]
//        Host validation; writes the outcome into the task's task.json `validation`.
//   node bench/validate.mjs --exec container --task <id,id,...> --report <file.jsonl> --babysitter-plugin <dir>
//        Validation inside the benchmark container image (PROTOCOL-AMENDMENT-2026-12-17 §2), behind the
//        same egress check as a run; appends one JSON line per task to --report and does not touch
//        task.json. No model is called.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { checkTask } from './lib/task.mjs'
import { BENCH_DIR, copyReal, copyFixture, hiddenContents, writeFiles, runFiles, runChecks, assertOutsideRepos, hostExecutor } from './lib/workspace.mjs'

const argv = process.argv.slice(2)
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d }
const ids = (arg('--task', '') || '').split(',').filter(Boolean)
if (!ids.length) { console.error('usage: validate.mjs --task <id> [--source <dir>] | --exec container --task <ids> --report <file>'); process.exit(2) }
const execMode = arg('--exec', 'host')
if (execMode === 'host' && ids.length > 1) { console.error('host validation takes one --task'); process.exit(2) }
const report = arg('--report', null)
if (execMode === 'container' && !report) { console.error('--report <file> is required with --exec container'); process.exit(2) }
const opts = { timeoutMs: 10 * 60_000 }

async function validateOne(id, makeExecutor) {
  const taskFile = path.join(BENCH_DIR, 'tasks', id, 'task.json')
  const task = JSON.parse(fs.readFileSync(taskFile, 'utf8'))
  const problems = checkTask(task)
  if (problems.length) return { id, ok: false, problems }
  const work = execMode === 'container' ? path.resolve(`C:/tmp/forge-bench/validate/${id}-container`) : path.resolve(arg('--work', `C:/tmp/forge-bench/validate/${id}`))
  assertOutsideRepos(work, [path.resolve(BENCH_DIR, '..')])
  const src = task.kind === 'real'
    ? path.resolve(arg('--source', `C:/tmp/gap-sources/${task.source.repo.replace('/', '__')}`))
    : path.join(BENCH_DIR, 'fixtures', task.source.fixture)
  if (task.kind === 'real') copyReal({ src, sha: task.source.parentSha, dest: work })
  else copyFixture({ src, dest: work })
  const ex = await makeExecutor(work, id)
  try {
    const install = ex.sh(task.install, { timeoutMs: 20 * 60_000 })
    if (!install.ok) return { id, ok: false, problems: [`install failed at the parent: ${install.tail.slice(-400)}`] }
    const preAtParent = runFiles(ex, task, task.preTests, opts)
    const hidden = hiddenContents(task, { src })
    writeFiles(ex, hidden)
    const hiddenAtParent = runFiles(ex, task, hidden.map((h) => h.path), opts)

    // Move to the reference: the merge commit (real) or the parent plus the solution patch (fixture).
    if (task.kind === 'real') {
      const pkgBefore = String(ex.read('package.json'))
      ex.git(['checkout', '-q', '-f', task.source.mergeSha])
      ex.git(['clean', '-q', '-fd', '-e', 'node_modules'])
      if (String(ex.read('package.json')) !== pkgBefore) {
        const re = ex.sh(task.install, { timeoutMs: 20 * 60_000 })
        if (!re.ok) return { id, ok: false, problems: [`install failed at the reference: ${re.tail.slice(-400)}`] }
      }
    } else {
      const patch = '.forge-bench-solution.patch'
      ex.write(patch, fs.readFileSync(path.join(BENCH_DIR, 'fixtures', task.source.solution)))
      try { ex.git(['apply', '--whitespace=nowarn', patch]) } finally { ex.rm(patch) }
      writeFiles(ex, hidden)
    }
    const hiddenAtRef = runFiles(ex, task, hidden.map((h) => h.path), opts)
    const checksAtRef = runChecks(ex, task, opts)
    const validation = {
      date: new Date().toISOString().slice(0, 10),
      preTestsPassAtParent: preAtParent.every((r) => r.ok),
      hiddenFailAtParent: hiddenAtParent.every((r) => !r.ok),
      hiddenPassAtRef: hiddenAtRef.every((r) => r.ok),
      checksPassAtRef: checksAtRef.every((r) => r.ok),
    }
    validation.ok = validation.preTestsPassAtParent && validation.hiddenFailAtParent && validation.hiddenPassAtRef && validation.checksPassAtRef
    const bad = [
      ...preAtParent.filter((r) => !r.ok).map((r) => `pre-existing ${r.path} fails at the parent: ${r.tail.slice(-300)}`),
      ...hiddenAtParent.filter((r) => r.ok).map((r) => `hidden ${r.path} already passes at the parent`),
      ...hiddenAtRef.filter((r) => !r.ok).map((r) => `hidden ${r.path} fails at the reference: ${r.tail.slice(-300)}`),
      ...checksAtRef.filter((r) => !r.ok).map((r) => `check ${r.name} fails at the reference: ${r.tail.slice(-300)}`),
    ]
    if (bad.length) validation.problems = bad
    if (execMode === 'host') {
      task.validation = validation
      fs.writeFileSync(taskFile, JSON.stringify(task, null, 2) + '\n')
    }
    return { id, ...validation }
  } finally { await ex.dispose() }
}

let makeExecutor = (dir) => hostExecutor(dir)
let teardown = () => {}
if (execMode === 'container') {
  const { buildImage, setupNetwork, teardownNetwork, egressCheck, startRun } = await import('./lib/container-infra.mjs')
  const work = path.resolve(arg('--work', 'C:/tmp/forge-bench'))
  assertOutsideRepos(work, [path.resolve(BENCH_DIR, '..'), 'C:/Dev'])
  const hostClaude = execFileSync('claude', ['--version'], { encoding: 'utf8' }).trim().split(/\s/)[0]
  const img = buildImage({ forgeRoot: path.resolve(BENCH_DIR, '..'), babysitterDir: path.resolve(arg('--babysitter-plugin', '.')), ctxRoot: work, claudeCodeVersion: hostClaude, babysitterSdkVersion: arg('--babysitter-sdk', '6.0.3') })
  setupNetwork(img.image)
  teardown = teardownNetwork
  const egress = egressCheck({ image: img.image, outDir: path.join(work, 'egress-probe-out') })
  if (!egress.ok) { teardown(); console.error(`egress check FAILED: ${egress.failures.join('; ')}`); process.exit(1) }
  makeExecutor = (dir, id) => startRun({ runId: `validate-${id}`, dir, image: img.image, outDir: path.join(work, `validate-${id}-out`) })
}

let failed = 0
try {
  for (const id of ids) {
    const r = await validateOne(id, makeExecutor)
    if (!r.ok) failed++
    const line = JSON.stringify({ exec: execMode, ...r })
    console.log(line)
    if (report) fs.appendFileSync(report, line + '\n')
  }
} finally { teardown() }
process.exit(failed ? 1 : 0)
