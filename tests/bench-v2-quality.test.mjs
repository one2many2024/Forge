// Protocol v2 (owner decision 2026-12-17) — the secondary quality metrics and the grader's input:
// security findings introduced (diff of findings, base vs result), mutation score of the tests an arm
// added, unrelated files and diff size, and the blinded grader request.
//
// @mutation-verified: see the block at the end of this header once recorded.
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
