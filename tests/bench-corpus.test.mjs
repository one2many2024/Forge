// WS-II2 (0.10.0) — the benchmark task corpus (bench/tasks/) and the fixture app (bench/fixtures/).
// Static checks over committed files only: no network, no installs, no task code is executed.
//
// @mutation-verified (2026-12-17, Windows; mutation applied alone, this file run, then restored and re-run: 0 fail)
// - bench/tasks/hono-5693/ restored from 92a0715: 2 failed, "R34: the corpus is 35 tasks (29 real, 6 fixture) ...;
//   hono-5693 is removed" and "R34: every real task is pinned, ... attributed in SOURCES.md" (its merge SHA is no
//   longer listed). Removed again: 0 fail.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { loadTasks, checkTask, isPostCutoff, LICENSES } from '../bench/lib/task.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const BENCH = path.join(ROOT, 'bench')
const tasks = fs.existsSync(path.join(BENCH, 'tasks')) ? loadTasks(path.join(BENCH, 'tasks')) : []
const real = tasks.filter((t) => t.kind === 'real')
const fixture = tasks.filter((t) => t.kind === 'fixture')
const prices = JSON.parse(fs.readFileSync(path.join(BENCH, 'prices.json'), 'utf8'))
const share = (list, type) => list.filter((t) => t.type === type).length / list.length

// Disclosed change (2026-12-17): this test pinned "at least 30 real tasks". The owner removed
// hono-5693 from the corpus (decisions.md, "WS-II2 scope after the pilot"), which leaves 29 real +
// 6 fixture = 35 tasks; the spec's floor is >= 30 tasks in the corpus. The test now pins exactly that
// corpus: 35 tasks, 29 real, hono-5693 absent, still from at least 4 repositories.
test('R34: the corpus is 35 tasks (29 real, 6 fixture) from at least 4 repositories; hono-5693 is removed', () => {
  assert.equal(tasks.length, 35, `${tasks.length} tasks`)
  assert.equal(real.length, 29, `${real.length} real tasks`)
  assert.ok(!tasks.some((t) => t.id === 'hono-5693'), 'hono-5693 is removed')
  assert.ok(!fs.readFileSync(path.join(BENCH, 'tasks', 'SOURCES.md'), 'utf8').includes('| hono-5693 |'), 'and not listed as a task in SOURCES.md')
  assert.ok(new Set(real.map((t) => t.source.repo)).size >= 4)
})

test('R34: every task passes the schema check and its pre-run validation', () => {
  for (const t of tasks) {
    assert.deepEqual(checkTask(t), [], t.id)
    assert.equal(t.validation && t.validation.ok, true, `${t.id} is validated`)
    assert.equal(t.validation.hiddenFailAtParent, true, `${t.id}: hidden tests fail at the parent`)
    assert.equal(t.validation.hiddenPassAtRef, true, `${t.id}: hidden tests pass at the reference`)
  }
})

test('R34: every real task is pinned, permissively licensed and attributed in SOURCES.md', () => {
  const sources = fs.readFileSync(path.join(BENCH, 'tasks', 'SOURCES.md'), 'utf8')
  for (const t of real) {
    assert.ok(LICENSES.includes(t.source.license), t.id)
    assert.ok(sources.includes(t.source.repo), `${t.source.repo} is attributed`)
    assert.ok(sources.includes(t.source.mergeSha), `${t.id} merge SHA is listed`)
  }
})

test('R34: statements never name a hidden test file', () => {
  for (const t of tasks) {
    assert.ok(t.statement.length >= 60, `${t.id} has a statement`)
    for (const h of t.hiddenTests) assert.ok(!t.statement.includes(path.posix.basename(h.path)), `${t.id} names ${h.path}`)
  }
})

test('R35: the fixture app has the six authored tasks, with frozen hidden tests and a reference solution', () => {
  assert.equal(fixture.length, 6)
  const want = ['fx-auth-route', 'fx-rls-policy', 'fx-migration', 'fx-validated-form', 'fx-background-job', 'fx-bugfix']
  assert.deepEqual(fixture.map((t) => t.id).sort(), [...want].sort())
  for (const t of fixture) {
    assert.ok(fs.existsSync(path.join(BENCH, 'fixtures', t.source.solution)), `${t.id} solution`)
    for (const h of t.hiddenTests) {
      const buf = fs.readFileSync(path.join(BENCH, 'hidden', t.id, h.path))
      assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), h.sha256, `${t.id} ${h.path} is frozen`)
    }
  }
  assert.ok(fs.existsSync(path.join(BENCH, 'fixtures', 'nextjs-supabase', 'package.json')))
})

test('R36: the type mix is near 40/30/15/15 and every size bucket is present', () => {
  const near = (x, target, tol = 0.1) => Math.abs(x - target) <= tol
  assert.ok(near(share(tasks, 'feature'), 0.4), `feature ${share(tasks, 'feature')}`)
  assert.ok(near(share(tasks, 'bugfix'), 0.3), `bugfix ${share(tasks, 'bugfix')}`)
  assert.ok(near(share(tasks, 'refactor'), 0.15), `refactor ${share(tasks, 'refactor')}`)
  assert.ok(near(share(tasks, 'security'), 0.15), `security ${share(tasks, 'security')}`)
  for (const s of ['S', 'M', 'L']) assert.ok(tasks.some((t) => t.size === s), `size ${s}`)
})

test('R37: merge dates are recorded and postCutoff follows the pinned cutoff', () => {
  const cutoff = prices.models['claude-opus-5-5'].trainingCutoff
  assert.match(cutoff, /^\d{4}-\d{2}$/)
  for (const t of real) assert.equal(t.postCutoff, isPostCutoff(t.source.mergedAt, cutoff), t.id)
})

test('rule 8: no forbidden identifier anywhere in the corpus', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.name === 'node_modules' ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])
  for (const f of walk(BENCH)) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), new RegExp(['signatura', 'ai'].join(''), 'i'), f)
})
