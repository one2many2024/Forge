// Protocol v2 (owner decision 2026-12-17) — the human check: five blinded pairs for the owner,
// "which would you merge, and why". The owner's verdicts are their own, labelled metric and are never
// pooled with the grader's.
//
// @mutation-verified: see the block at the end of this header once recorded.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exportPairs, recordVerdict, humanSummary, HUMAN_QUESTION } from '../bench/lib/human.mjs'
import { analyze, renderMarkdown } from '../bench/analyze.mjs'
import { findMarkers } from '../bench/lib/blind.mjs'

const forgeDiff = 'diff --git a/.a5c/forge/x.json b/.a5c/forge/x.json\n+{}\ndiff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b // forge R1\n'
const baseDiff = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+c\n'
const pairs = Array.from({ length: 8 }, (_, i) => ({ task: `t${i}`, statement: `Task ${i}`, forgeDiff, baselineDiff: baseDiff }))

test('v2 human: the export is 5 pairs, blinded (A/B in seeded random order), with the question, and a separate key', () => {
  const ex = exportPairs({ pairs, n: 5, seed: 7 })
  assert.equal(ex.items.length, 5)
  assert.equal(HUMAN_QUESTION, 'Which would you merge, and why?')
  for (const it of ex.items) {
    assert.ok(it.A && it.B && it.statement && it.question === HUMAN_QUESTION)
    assert.deepEqual(findMarkers(it.A), [], 'A is normalised')
    assert.deepEqual(findMarkers(it.B), [])
    assert.equal(JSON.stringify(it).match(/forge|baseline/gi), null, 'no arm name in an item')
    assert.deepEqual(Object.values(ex.key[it.pairId]).sort(), ['baseline', 'forge'])
  }
  const sides = ex.items.map((it) => ex.key[it.pairId].A)
  assert.ok(sides.includes('forge') && sides.includes('baseline'), 'the side is randomised, not fixed')
  assert.deepEqual(exportPairs({ pairs, n: 5, seed: 7 }), ex, 'reproducible')
})

test('v2 human: a verdict is A, B, both or neither with a reason; anything else is refused; recording returns a new list', () => {
  const v0 = []
  const v1 = recordVerdict(v0, { pairId: 'p1', choice: 'A', why: 'smaller and handles the empty case' })
  assert.equal(v0.length, 0, 'not mutated')
  assert.equal(v1.length, 1)
  assert.throws(() => recordVerdict(v1, { pairId: 'p2', choice: 'forge', why: 'x' }), /choice/)
  assert.throws(() => recordVerdict(v1, { pairId: 'p2', choice: 'B', why: '' }), /why/)
  assert.throws(() => recordVerdict(v1, { pairId: 'p1', choice: 'B', why: 'again' }), /already/)
})

test('v2 human: verdicts are unblinded only in the summary, as their own counts', () => {
  const key = { p1: { A: 'forge', B: 'baseline' }, p2: { A: 'baseline', B: 'forge' }, p3: { A: 'forge', B: 'baseline' } }
  let v = recordVerdict([], { pairId: 'p1', choice: 'A', why: 'x' })
  v = recordVerdict(v, { pairId: 'p2', choice: 'A', why: 'y' })
  v = recordVerdict(v, { pairId: 'p3', choice: 'neither', why: 'z' })
  assert.deepEqual(humanSummary(v, key), { label: "Owner's verdicts (human, 3 pairs; a separate metric, never pooled with the grader)", pairs: 3, wouldMergeForge: 1, wouldMergeBaseline: 1, both: 0, neither: 1 })
})

test('v2 human: verdicts never change a grader metric and are rendered in their own labelled section', () => {
  const base = { protocolHash: 'h', protocolVersion: 2, size: 'S', type: 'bugfix', status: 'completed', graded: true, costUsd: 1, timeMs: 1 }
  const runs = []
  for (let i = 0; i < 5; i++) runs.push({ ...base, task: `t${i}`, arm: 'baseline', provenDefects: 1 }, { ...base, task: `t${i}`, arm: 'forge', provenDefects: 0 })
  const human = humanSummary(recordVerdict([], { pairId: 'p1', choice: 'A', why: 'x' }), { p1: { A: 'baseline', B: 'forge' } })
  const a = analyze(runs, { protocolHash: 'h', resamples: 100 })
  const b = analyze(runs, { protocolHash: 'h', resamples: 100, human })
  assert.deepEqual(b.overall, a.overall)
  assert.deepEqual(b.human, human)
  assert.equal(a.human, null)
  const md = renderMarkdown(b)
  const at = md.indexOf("## Owner's verdicts (human)")
  assert.ok(at > md.indexOf('## Overall'), 'a section of its own, after the grader tables')
  assert.doesNotMatch(md.slice(md.indexOf('## Overall'), at), /Owner|human/i, 'no verdict inside the grader tables')
})
