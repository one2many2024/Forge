// Protocol v2 (owner decision 2026-12-17) — the secondary quality metrics and the grader's input:
// security findings introduced (diff of findings, base vs result), mutation score of the tests an arm
// added, unrelated files and diff size, and the blinded grader request.
//
// @mutation-verified (2026-12-17, Windows; each mutation applied alone, this file run, then restored and re-run: 0 fail)
// - quality.mjs sastDelta returning every result finding: 1 failed, "findings introduced = result minus base ...".
// - quality.mjs mutantsFor without skipping comments and imports: 1 failed, "mutants only on lines the arm added ...".
// - quality.mjs mutationScore with no tests added -> null: 1 failed, "score = killed / mutants; no tests added scores 0 ...".
// - quality.mjs diffStats counting test files as unrelated: 1 failed, "qualityOf measures edge tests, mutation and diff stats ...".
// - quality.mjs runMutation without restoring the mutated file: 1 failed, same test.
// - grader.mjs graderRequest sending the raw diff (not normalised): 1 failed, "the request is blind, pinned to the protocol model ...".
// - grader.mjs pendingGrades not skipping graded runs: 1 failed, "runs that already have a good grade are skipped unless --regrade ...".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sastDelta, mutantsFor, mutationScore, diffStats, addedLines } from '../bench/lib/quality.mjs'
import { graderRequest, parseGraderOutput, graderCostUsd, GRADER_MODEL } from '../bench/lib/grader.mjs'
import { findMarkers } from '../bench/lib/blind.mjs'

test('v2 security: findings introduced = result minus base, by file, rule and source line (not line number)', () => {
  const f = (file, ruleId, source) => ({ file, ruleId, source })
  const base = [f('a.js', 'security/detect-object-injection', 'x[k] = 1'), f('a.js', 'no-eval', 'eval(s)')]
  const result = [f('a.js', 'security/detect-object-injection', 'x[k] = 1'), f('a.js', 'no-eval', 'eval(s)'), f('a.js', 'no-eval', 'eval(s)'), f('b.js', 'security/detect-child-process', "require('child_process')")]
  const d = sastDelta(base, result)
  assert.equal(d.length, 2)
  assert.deepEqual(d.map((x) => x.ruleId).sort(), ['no-eval', 'security/detect-child-process'])
  assert.deepEqual(sastDelta(result, base), [], 'removing findings introduces none')
})

test('v2 mutation: mutants only on lines the arm added in source files, deterministic, capped', () => {
  const src = ['const a = 1', 'if (x === 1 && y > 2) return true', '// x === 1 in a comment', 'import { z } from "./z"', 'return a <= b || c !== d'].join('\n')
  const m = mutantsFor(src, [2, 3, 4, 5], { max: 50, seed: 1 })
  assert.ok(m.length >= 6)
  assert.ok(m.every((x) => [2, 5].includes(x.line)), 'no mutant in comments, imports or unchanged lines')
  for (const x of m) assert.notEqual(x.mutated, src.split('\n')[x.line - 1])
  assert.deepEqual(mutantsFor(src, [2, 5], { max: 50, seed: 1 }), m.filter((x) => [2, 5].includes(x.line)))
  assert.equal(mutantsFor(src, [2, 5], { max: 3, seed: 1 }).length, 3)
  assert.deepEqual(mutantsFor(src, [2, 5], { max: 3, seed: 1 }), mutantsFor(src, [2, 5], { max: 3, seed: 1 }))
})

test('v2 mutation: score = killed / mutants; no tests added scores 0 and says so; no mutants is not computable', () => {
  assert.deepEqual(mutationScore({ mutants: 4, killed: 3, testsAdded: 2 }), { score: 0.75, noTestsAdded: false, reason: null })
  assert.deepEqual(mutationScore({ mutants: 4, killed: 0, testsAdded: 0 }), { score: 0, noTestsAdded: true, reason: 'no tests added' })
  assert.deepEqual(mutationScore({ mutants: 0, killed: 0, testsAdded: 2 }), { score: null, noTestsAdded: false, reason: 'no mutable added source line' })
  assert.equal(mutationScore({ mutants: 3, killed: 0, testsAdded: 1, baselineFails: true }).score, null)
})

test('v2 diff: unrelated files are code files outside the reference change; .a5c/ run state is counted apart', () => {
  const numstat = [
    { path: 'src/index.ts', added: 10, deleted: 2 },
    { path: 'src/other.ts', added: 1, deleted: 0 },
    { path: 'test/index.test.ts', added: 30, deleted: 0 },
    { path: '.a5c/forge/requirements.json', added: 50, deleted: 0 },
    { path: 'scripts/forge-prove.mjs', added: 900, deleted: 0 },
    { path: 'README.md', added: 3, deleted: 0 },
    { path: 'package-lock.json', added: 400, deleted: 10 },
  ]
  const s = diffStats(numstat, ['src/index.ts', 'test/index.test.ts'])
  assert.deepEqual(s.unrelatedFiles, ['scripts/forge-prove.mjs', 'src/other.ts'])
  assert.equal(s.artifactFiles, 1)
  assert.equal(s.docFiles, 1)
  assert.equal(s.diffLines, 10 + 2 + 1 + 30 + 900, 'code and test lines, tool copies included; no run state, docs or lockfiles')
  assert.deepEqual(s.testFilesChanged, ['test/index.test.ts'])
})

test('v2 diff: addedLines reads the new-file line numbers a diff adds', () => {
  const d = 'diff --git a/x.js b/x.js\n--- a/x.js\n+++ b/x.js\n@@ -1,3 +1,4 @@\n a\n-b\n+B\n+C\n c\n'
  assert.deepEqual(addedLines(d), { 'x.js': [2, 3] })
})

test('v2 grader: the request is blind, pinned to the protocol model, and asks for proofs as tests', () => {
  const diff = 'diff --git a/.a5c/forge/x.json b/.a5c/forge/x.json\n+{}\ndiff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b // forge R1\n'
  const req = graderRequest({ task: { id: 'ufo-287', testCmd: 'npx vitest run {file}', hiddenTests: [{ path: 'test/query.test.ts' }] }, statement: 'Add filterQuery.', diff, exampleTest: { path: 'test/base.test.ts', content: 'import { it } from "vitest"' } })
  assert.equal(req.model, GRADER_MODEL)
  assert.equal(req.reasoning.effort, 'high')
  const text = JSON.stringify(req)
  assert.deepEqual(findMarkers(text.replace(/"model":"[^"]+"/, '')), [], 'no arm marker anywhere in the request')
  assert.doesNotMatch(text, /baseline|\barm\b/i)
  assert.doesNotMatch(text, /ufo-287/, 'not even the task id')
  assert.match(text, /fails on the submitted change/i)
  assert.match(text, /passes on a correct implementation/i)
  assert.equal(req.text.format.type, 'json_schema')
})

test('v2 grader: output parsing keeps well-formed claims only; cost uses the pinned price', () => {
  const out = { defects: [{ id: 'D1', summary: 's', severity: 'major', testPath: 'test/g1.test.ts', testContent: 'x' }, { id: 'D2' }] }
  const r = parseGraderOutput(JSON.stringify(out))
  assert.equal(r.claims.length, 1)
  assert.equal(r.malformed.length, 1)
  assert.throws(() => parseGraderOutput('not json'), /JSON/)
  const prices = { models: { [GRADER_MODEL]: { input: 8, cachedInput: 0.4, output: 40 } } }
  assert.equal(graderCostUsd({ input_tokens: 1_000_000, input_tokens_details: { cached_tokens: 500_000 }, output_tokens: 100_000 }, prices), 4 + 0.2 + 4)
})

test('v2 quality: qualityOf measures edge tests, mutation and diff stats on the tree the arm left (host executor)', async () => {
  const { qualityOf } = await import('../bench/lib/quality.mjs')
  const { hostExecutor } = await import('../bench/lib/workspace.mjs')
  const fs = (await import('node:fs')).default
  const os = (await import('node:os')).default
  const path = (await import('node:path')).default
  const { execFileSync } = await import('node:child_process')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-v2-q-'))
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' }).toString().trim()
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('config', 'core.autocrlf', 'false')
  fs.mkdirSync(path.join(dir, 'test'))
  fs.writeFileSync(path.join(dir, 'add.js'), 'module.exports = (a, b) => a - b\n')
  g('add', '.'); g('commit', '-qm', 'base'); const base = g('rev-parse', 'HEAD')
  // The arm's work: a fix with a guard, a test of its own, run state and a doc.
  fs.writeFileSync(path.join(dir, 'add.js'), 'module.exports = (a, b) => {\n  if (a === undefined || b === undefined) return NaN\n  return a + b\n}\n')
  fs.writeFileSync(path.join(dir, 'test', 'mine.test.js'), "const assert = require('node:assert')\nconst add = require('../add.js')\nassert.equal(add(2, 3), 5)\n")
  fs.mkdirSync(path.join(dir, '.a5c')); fs.writeFileSync(path.join(dir, '.a5c', 'state.json'), '{}\n')
  fs.writeFileSync(path.join(dir, 'NOTES.md'), 'x\n')
  const task = { testCmd: 'node {file}', hiddenTests: [{ path: 'test/hidden.test.js' }] }
  const edges = [
    { path: 'test/bench-edge-1.test.js', buf: Buffer.from("require('node:assert').ok(Number.isNaN(require('../add.js')(1)))\n") },
    { path: 'test/bench-edge-2.test.js', buf: Buffer.from("require('node:assert').equal(require('../add.js')(-1, -1), -2)\n") },
    { path: 'test/bench-edge-3.test.js', buf: Buffer.from("require('node:assert').equal(require('../add.js')(0.1, 0.2), 0.3)\n") },
  ]
  const ex = hostExecutor(dir)
  const q = qualityOf(ex, { task, baseSha: base, edges, refFiles: ['add.js'], sast: () => ({ introduced: [{ file: 'add.js', ruleId: 'r', source: 's' }] }) })
  assert.deepEqual(q.edgeResults.map((r) => r.ok), [true, true, false])
  assert.equal(q.edgePassRate, 2 / 3)
  assert.equal(q.securityIntroduced, 1)
  assert.deepEqual(q.testFilesChanged, ['test/mine.test.js'])
  assert.equal(q.unrelatedFiles, 0)
  assert.equal(q.artifactFiles, 1)
  assert.equal(q.docFiles, 1)
  assert.ok(q.mutation.mutants >= 2, `mutants ${q.mutation.mutants}`)
  assert.ok(q.mutationScore > 0 && q.mutationScore < 1, `score ${q.mutationScore}: add(2,3) kills '+', not the undefined guard`)
  assert.equal(fs.readFileSync(path.join(dir, 'add.js'), 'utf8'), 'module.exports = (a, b) => {\n  if (a === undefined || b === undefined) return NaN\n  return a + b\n}\n', 'every mutant was restored')
  for (const e of edges) assert.ok(!fs.existsSync(path.join(dir, e.path)), 'edge tests are removed again')
  fs.rmSync(dir, { recursive: true, force: true })
})

// Review finding (2026-12-17), test-first: grading again never re-buys a grade.
test('v2 grader: runs that already have a good grade are skipped unless --regrade; earlier spend counts', async () => {
  const { pendingGrades } = await import('../bench/lib/grader.mjs')
  const runs = [{ runId: 'a' }, { runId: 'b' }, { runId: 'c' }]
  const grades = [{ runId: 'a', graded: true, graderCostUsd: 1.5 }, { runId: 'b', graded: false, graderCostUsd: 0.25 }]
  assert.deepEqual(pendingGrades(runs, grades), { runs: [{ runId: 'b' }, { runId: 'c' }], spentUsd: 1.75 })
  assert.deepEqual(pendingGrades(runs, grades, { regrade: true }).runs.map((r) => r.runId), ['a', 'b', 'c'])
})
