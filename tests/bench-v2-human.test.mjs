// Protocol v2 (owner decision 2026-12-17) — the human check: five blinded pairs for the owner,
// "which would you merge, and why". The owner's verdicts are their own, labelled metric and are never
// pooled with the grader's.
//
// @mutation-verified (2026-12-17, Windows; each mutation applied alone, this file run, then restored and re-run: 0 fail)
// - human.mjs humanSummary counting 'both' as a Forge merge: survived at first (no 'both' verdict in the test); a 'both' verdict was added, then 1 failed, "verdicts are unblinded only in the summary ...".
// - analyze.mjs rendering an owner line above the grader tables: survived at first (the check looked only between Overall and the owner's section); the check now covers everything before that section, then 1 failed, "verdicts never change a grader metric ...".
// - human.mjs exportPairs always putting Forge on side A: 1 failed, "the export is 5 pairs, blinded ...".
// - analyze.mjs attaching the verdicts to the overall table: 1 failed, "verdicts never change a grader metric ...".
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
  const key = { p1: { A: 'forge', B: 'baseline' }, p2: { A: 'baseline', B: 'forge' }, p3: { A: 'forge', B: 'baseline' }, p4: { A: 'baseline', B: 'forge' } }
  let v = recordVerdict([], { pairId: 'p1', choice: 'A', why: 'x' })
  v = recordVerdict(v, { pairId: 'p2', choice: 'A', why: 'y' })
  v = recordVerdict(v, { pairId: 'p3', choice: 'neither', why: 'z' })
  v = recordVerdict(v, { pairId: 'p4', choice: 'both', why: 'w' })
  assert.deepEqual(humanSummary(v, key), { label: "Owner's verdicts (human, 4 pairs; a separate metric, never pooled with the grader)", pairs: 4, wouldMergeForge: 1, wouldMergeBaseline: 1, both: 1, neither: 1 })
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
  assert.doesNotMatch(md.slice(0, at), /Owner|human|would merge/i, 'no verdict anywhere before its own section: not in the headline, not in the grader tables')
})
