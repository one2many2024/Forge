// Item 2: classify() details beyond the rule tables, moved unchanged from tests/forge-guard.test.mjs
// to keep that file under the 800-line ceiling. Zero dependencies, node:test; explicit ctx values,
// so it passes on Linux and Windows (D1, D2).
//
// Test names start with "R4: ", "R5: " or "R15: " so evidence.json can select them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classify } from '../scripts/forge-guard.mjs'

const P = { repoRoot: '/home/u/repo', home: '/home/u', unattended: false, platform: 'linux', branch: 'feat/x' }
const U = { ...P, unattended: true }

// ── classify: details beyond the table ───────────────────────────────────────
test('R4: G88 classify works with the spec 3-key ctx (D5 keys are optional)', () => {
  const r = classify('git reset --hard', { repoRoot: '/home/u/repo', home: '/home/u', unattended: false })
  assert.equal(r.decision, 'ask')
  assert.equal(classify('rm -rf node_modules', { repoRoot: '/home/u/repo', home: '/home/u', unattended: false }).decision, 'allow')
})

test('R4: ctx.cwd resolves relative rm targets (D5)', () => {
  const ctx = { ...P, cwd: '/home/u/repo/sub' }
  assert.equal(classify('rm -rf ..', ctx).rule, 'rm-rf-repo-root')
  assert.equal(classify('rm -rf ../..', ctx).decision, 'deny')
  assert.equal(classify('rm -rf dist', ctx).decision, 'allow')
})

test('R4: classify never throws on malformed input', () => {
  for (const cmd of ['', '   ', '"', "'", '`', '$(', '<<', 'rm -rf $(', 'rm -rf `', '))))', 'rm', 'git', 'rm -rf \\']) {
    assert.doesNotThrow(() => classify(cmd, P), JSON.stringify(cmd))
  }
  assert.equal(classify('', P).decision, 'allow')
})

test('R4: a command with no rule keyword is allowed with rule "none"', () => {
  const r = classify('ls -la', P)
  assert.deepEqual([r.decision, r.rule], ['allow', 'none'])
})

test('R15: rm -r without -f says "recursive rm" in the reason', () => {
  assert.match(classify('rm -r ~', P).reason, /recursive rm/i)
})

test('R5: unattended reason carries the documented prefix', () => {
  const r = classify('git reset --hard', U)
  assert.ok(r.reason.startsWith('unattended run (.a5c/forge/unattended is fresh): '), r.reason)
})

test('R5: an unattended ask is deny but an unattended allow stays allow', () => {
  assert.equal(classify('git reset --hard', { ...P, unattended: false }).decision, 'ask')
  assert.equal(classify('git reset --hard', { ...P, unattended: true }).decision, 'deny')
  assert.equal(classify('ls', { ...P, unattended: true }).decision, 'allow')
})
