// Protocol v2 (owner decision 2026-12-17) — the grader is blinded: it sees a normalised diff that
// carries nothing revealing which arm produced it.
//
// Fixtures: tests/fixtures/bench-v2/*.diff are the real final diffs of the 2026-12-17 fixture-app
// runs (both arms of fx-bugfix and fx-migration; each file section cut to 60 lines). The Forge ones
// carry what Forge leaves in a repository: .a5c/ run state, requirement tables, copies of its own
// scripts (scripts/forge-*.mjs) and tests of those scripts, "FORGE-PROOF" markers.
//
// @mutation-verified (2026-12-17, Windows; each mutation applied alone, this file run, then restored and re-run: 0 fail)
// - blind.mjs classifyPath without the artifact and tooling rules: 1 failed, "only code reaches the grader ...".
// - blind.mjs scrub without the R/F id rule: 1 failed, "after normalisation neither arm's diff contains any arm-identifying marker".
// - blind.mjs scrub without the tool-name rule: survived at first (the fixtures' remaining code had no tool name); the synthetic diff gained a line naming the tools, and the mutation then failed "commit messages, branch names, ... never survive".
// - blind.mjs normaliseDiff without the graded-path filter: 1 failed, "only code reaches the grader ...".
// - blind.mjs replacing R/F ids with an 'ID' placeholder: 1 failed, "scrubbing removes markers without leaving placeholders behind".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseDiff, classifyPath, normaliseDiff, findMarkers, ARM_MARKERS } from '../bench/lib/blind.mjs'

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'bench-v2')
const read = (f) => fs.readFileSync(path.join(FIX, f), 'utf8')
const PAIRS = [['forge-fx-bugfix.diff', 'baseline-fx-bugfix.diff'], ['forge-fx-migration.diff', 'baseline-fx-migration.diff']]

test('v2 blind: the fixtures really carry arm markers before normalisation (the test would be vacuous otherwise)', () => {
  for (const [f] of PAIRS) assert.ok(findMarkers(read(f)).length > 0, f)
})

test('v2 blind: after normalisation neither arm\'s diff contains any arm-identifying marker', () => {
  for (const pair of PAIRS) {
    for (const f of pair) {
      const n = normaliseDiff(read(f))
      assert.ok(n.length > 0, `${f} still has graded content`)
      assert.deepEqual(findMarkers(n), [], `${f}: ${findMarkers(n).slice(0, 5).join(' | ')}`)
    }
  }
})

test('v2 blind: the marker list covers the tool names, its run state, trailers, commit metadata and requirement tags', () => {
  const must = ['forge', '/forge:ship', 'Forge', 'babysitter', '.a5c/', 'Claude', 'Co-Authored-By: x', 'Claude-Session: y', 'Generated with', 'FORGE-PROOF:F6', "test('R3: x'", 'F12', 'requirements.json', 'findings.json']
  for (const s of must) assert.ok(ARM_MARKERS.some((re) => re.test(s)), `no marker matches ${s}`)
  assert.ok(!ARM_MARKERS.some((re) => re.test('export function purgeArchivedNotes(db, days) { return 1 }')), 'ordinary code is not a marker')
})

test('v2 blind: only code reaches the grader — run state, tool copies, docs and lockfiles are dropped, by the same rule for both arms', () => {
  assert.equal(classifyPath('.a5c/forge/requirements.json'), 'artifact')
  assert.equal(classifyPath('.claude/settings.json'), 'artifact')
  assert.equal(classifyPath('scripts/forge-prove.mjs'), 'tooling')
  assert.equal(classifyPath('tests/forge-scope-F6.test.ts'), 'tooling')
  assert.equal(classifyPath('scripts/gate-summary.sh'), 'tooling')
  assert.equal(classifyPath('README.md'), 'doc')
  assert.equal(classifyPath('History.md'), 'doc')
  assert.equal(classifyPath('package-lock.json'), 'lockfile')
  assert.equal(classifyPath('src/index.ts'), 'source')
  assert.equal(classifyPath('test/res.location.js'), 'test')
  assert.equal(classifyPath('package.json'), 'source')
  const kept = (f) => parseDiff(normaliseDiff(read(f))).map((s) => s.path)
  const forge = kept('forge-fx-migration.diff')
  assert.ok(forge.every((p) => ['source', 'test'].includes(classifyPath(p))), forge.join(', '))
  assert.ok(forge.includes('lib/notes.ts') && forge.includes('supabase/migrations/0005_note_titles.sql'))
  assert.ok(!forge.includes('README.md'), 'the Forge arm\'s README edit is a non-code artifact')
})

test('v2 blind: commit messages, branch names, authors, trailers and index hashes never survive', () => {
  const raw = [
    'From 1234567890abcdef Mon Sep 17 00:00:00 2001',
    'From: Someone <s@example.test>',
    'Subject: [PATCH] feat: add titles (forge R1)',
    '',
    'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>',
    '---',
    'diff --git a/lib/x.ts b/lib/x.ts',
    'index 0123abc..4567def 100644',
    '--- a/lib/x.ts',
    '+++ b/lib/x.ts',
    '@@ -1,2 +1,3 @@',
    ' export const a = 1',
    '+// branch feat/forge-titles, see /forge:ship run',
    '+export const b = 2 // Claude-Session: https://claude.ai/code/session_x',
    "+export const label = 'made by Forge with babysitter (Claude), state in .a5c'",
    '',
  ].join('\n')
  const n = normaliseDiff(raw)
  assert.doesNotMatch(n, /^(From|Subject|Co-Authored-By)/m)
  assert.doesNotMatch(n, /^index /m)
  assert.doesNotMatch(n, /forge|claude|session_x|feat\//i)
  assert.match(n, /\+export const b = 2/)
  assert.deepEqual(findMarkers(n), [])
})

test('v2 blind: normalisation is deterministic and order-independent (files sorted by path)', () => {
  const d = read('baseline-fx-migration.diff')
  const sections = d.split(/(?=^diff --git )/m).filter(Boolean)
  assert.equal(normaliseDiff(d), normaliseDiff([...sections].reverse().join('')))
  assert.equal(normaliseDiff(d), normaliseDiff(normaliseDiff(d)))
})

// Review finding (2026-12-17), test-first: scrubbing must not leave a placeholder only one arm produces.
test('v2 blind: scrubbing removes markers without leaving placeholders behind', () => {
  const placeholders = /\b(tool|ID|branch|notes)\b/g
  for (const pair of PAIRS) {
    for (const f of pair) {
      const raw = read(f)
      const n = normaliseDiff(raw)
      const kept = parseDiff(raw).filter((s) => ['source', 'test'].includes(classifyPath(s.path))).map((s) => s.text).join('')
      assert.ok((n.match(placeholders) || []).length <= (kept.match(placeholders) || []).length, `${f}: placeholder tokens introduced`)
    }
  }
  const n = normaliseDiff("diff --git a/t.test.ts b/t.test.ts\n--- a/t.test.ts\n+++ b/t.test.ts\n@@ -0,0 +1,2 @@\n+it('R3: keeps the hash', () => {})\n+// Forge F6 proof\n")
  assert.match(n, /it\('keeps the hash'/)
  assert.doesNotMatch(n, /\b(tool|ID)\b/)
})
