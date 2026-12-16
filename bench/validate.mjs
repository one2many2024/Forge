#!/usr/bin/env node
// Validate frozen hidden tests before any run (PROTOCOL §3): every hidden test fails at the parent
// and passes at the reference; every listed pre-existing test passes at the parent; checks pass at
// the reference. Writes the outcome into the task's task.json `validation`.
//
//   node bench/validate.mjs --task <id> [--source <pinned clone dir>] [--work <dir>]
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { checkTask } from './lib/task.mjs'
import { BENCH_DIR, copyReal, copyFixture, sh, hiddenContents, writeFiles, runFiles, runChecks, assertOutsideRepos } from './lib/workspace.mjs'

const argv = process.argv.slice(2)
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d }
const id = arg('--task')
if (!id) { console.error('usage: validate.mjs --task <id> [--source <dir>]'); process.exit(2) }
const taskFile = path.join(BENCH_DIR, 'tasks', id, 'task.json')
const task = JSON.parse(fs.readFileSync(taskFile, 'utf8'))
const problems = checkTask(task)
if (problems.length) { console.error(`task ${id} is invalid:\n- ${problems.join('\n- ')}`); process.exit(1) }

const work = path.resolve(arg('--work', `C:/tmp/forge-bench/validate/${id}`))
assertOutsideRepos(work, [path.resolve(BENCH_DIR, '..')])
const src = task.kind === 'real'
  ? path.resolve(arg('--source', `C:/tmp/gap-sources/${task.source.repo.replace('/', '__')}`))
  : path.join(BENCH_DIR, 'fixtures', task.source.fixture)
const opts = { timeoutMs: 10 * 60_000 }

if (task.kind === 'real') copyReal({ src, sha: task.source.parentSha, dest: work })
else copyFixture({ src, dest: work })
const install = sh(task.install, work, { timeoutMs: 20 * 60_000 })
if (!install.ok) { console.error(`install failed at the parent:\n${install.tail}`); process.exit(1) }

const preAtParent = runFiles(work, task, task.preTests, opts)
const hidden = hiddenContents(task, { src })
writeFiles(work, hidden)
const hiddenAtParent = runFiles(work, task, hidden.map((h) => h.path), opts)

// Move to the reference: the merge commit (real) or the parent plus the solution patch (fixture).
if (task.kind === 'real') {
  const pkgBefore = fs.readFileSync(path.join(work, 'package.json'), 'utf8')
  execFileSync('git', ['checkout', '-q', '-f', task.source.mergeSha], { cwd: work, stdio: 'ignore' })
  execFileSync('git', ['clean', '-q', '-fd', '-e', 'node_modules'], { cwd: work, stdio: 'ignore' })
  if (fs.readFileSync(path.join(work, 'package.json'), 'utf8') !== pkgBefore) {
    const re = sh(task.install, work, { timeoutMs: 20 * 60_000 })
    if (!re.ok) { console.error(`install failed at the reference:\n${re.tail}`); process.exit(1) }
  }
} else {
  execFileSync('git', ['apply', '--whitespace=nowarn', path.join(BENCH_DIR, 'fixtures', task.source.solution)], { cwd: work, stdio: 'inherit' })
  writeFiles(work, hidden)
}
const hiddenAtRef = runFiles(work, task, hidden.map((h) => h.path), opts)
const checksAtRef = runChecks(work, task, opts)

const validation = {
  date: new Date().toISOString().slice(0, 10),
  preTestsPassAtParent: preAtParent.every((r) => r.ok),
  hiddenFailAtParent: hiddenAtParent.every((r) => !r.ok),
  hiddenPassAtRef: hiddenAtRef.every((r) => r.ok),
  checksPassAtRef: checksAtRef.every((r) => r.ok),
}
validation.ok = validation.preTestsPassAtParent && validation.hiddenFailAtParent && validation.hiddenPassAtRef && validation.checksPassAtRef
const bad = [
  ...preAtParent.filter((r) => !r.ok).map((r) => `pre-existing ${r.path} fails at the parent`),
  ...hiddenAtParent.filter((r) => r.ok).map((r) => `hidden ${r.path} already passes at the parent`),
  ...hiddenAtRef.filter((r) => !r.ok).map((r) => `hidden ${r.path} fails at the reference`),
  ...checksAtRef.filter((r) => !r.ok).map((r) => `check ${r.name} fails at the reference`),
]
if (bad.length) validation.problems = bad
task.validation = validation
fs.writeFileSync(taskFile, JSON.stringify(task, null, 2) + '\n')
console.log(JSON.stringify({ id, ...validation }))
if (!validation.ok) {
  for (const r of [...preAtParent, ...hiddenAtRef, ...checksAtRef].filter((x) => !x.ok)) console.error(`--- ${r.path || r.name}\n${r.tail}`)
}
process.exit(validation.ok ? 0 : 1)
