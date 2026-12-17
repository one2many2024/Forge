// Protocol v2 (owner decision 2026-12-17) — the primary metric is PROVEN defects remaining per task.
//
// The grader must prove every claimed defect with a test that fails on the arm's result and passes on
// the task's reference solution. The harness runs it on both, in a container with no network. A claim
// without such a proof counts for nothing: it is recorded separately and never scored. A "proof"
// that fails on the reference is rejected; so is one whose failure on the result is only a missing
// module or export (the arm put the code somewhere else; that is not a defect in behaviour).
//
// @mutation-verified (2026-12-17, Windows; each mutation applied alone, this file run, then restored and re-run: 0 fail)
// - proof.mjs judgeClaim without the fails-on-the-reference rejection: 2 failed, "a 'proof' test that fails on the reference is rejected" and "proveClaims runs each test on both trees ...".
// - proof.mjs structural check disabled: 1 failed, "a failure that is only a missing module or export ...".
// - proof.mjs defectScore counting unproven claims: 1 failed, "an unproven claim gets zero weight ...".
// - proof.mjs proveClaims without removing the proof files: 1 failed, "proveClaims runs each test on both trees ...".
// - proof.mjs checkClaimShape without the existing-file check: 1 failed, "a claim must name a new test file ...".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { judgeClaim, checkClaimShape, proveClaims, defectScore } from '../bench/lib/proof.mjs'
import { hostExecutor } from '../bench/lib/workspace.mjs'

const fail = (tail = 'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal') => ({ ok: false, code: 1, tail })
const pass = { ok: true, code: 0, tail: '' }

test('v2 proof: a claim is proven only when its test fails on the result AND passes on the reference', () => {
  assert.deepEqual(judgeClaim({ onResult: fail(), onReference: pass }), { proven: true, reason: 'fails on the result, passes on the reference' })
  assert.equal(judgeClaim({ onResult: pass, onReference: pass }).proven, false)
  assert.match(judgeClaim({ onResult: pass, onReference: pass }).reason, /passes on the result/)
})

test('v2 proof: a "proof" test that fails on the reference is rejected', () => {
  const j = judgeClaim({ onResult: fail(), onReference: fail() })
  assert.equal(j.proven, false)
  assert.match(j.reason, /fails on the reference/)
})

test('v2 proof: a failure that is only a missing module or export on the result is not a proof', () => {
  for (const tail of ["Error: Cannot find module '../src/helpers'", 'Error [ERR_MODULE_NOT_FOUND]: Cannot find module', "SyntaxError: The requested module './index.js' does not provide an export named 'parseSetCookie'", 'Failed to resolve import "./util" from "src/x.spec.ts"', 'TypeError: (0 , _index.filterQuery) is not a function']) {
    const j = judgeClaim({ onResult: fail(tail), onReference: pass })
    assert.equal(j.proven, false, tail)
    assert.match(j.reason, /structural/)
  }
})

test('v2 proof: a timed-out run proves nothing', () => {
  assert.equal(judgeClaim({ onResult: { ok: false, code: 124, timedOut: true, tail: '' }, onReference: pass }).proven, false)
  assert.equal(judgeClaim({ onResult: fail(), onReference: { ok: false, code: 124, timedOut: true, tail: '' } }).proven, false)
})

test('v2 proof: a claim must name a new test file inside the repo, matching the task\'s test layout', () => {
  const task = { testCmd: 'npx vitest run {file}', hiddenTests: [{ path: 'test/query.test.ts' }] }
  const existing = new Set(['test/query.test.ts', 'src/index.ts'])
  const ok = { id: 'D1', summary: 'drops the hash', testPath: 'test/grader-d1.test.ts', testContent: 'import { it } from "vitest"\nit("x", () => {})\n' }
  assert.deepEqual(checkClaimShape(ok, { task, existing }), [])
  assert.match(checkClaimShape({ ...ok, testPath: '../evil.test.ts' }, { task, existing }).join(), /unsafe/)
  assert.match(checkClaimShape({ ...ok, testPath: '/etc/x.test.ts' }, { task, existing }).join(), /unsafe/)
  assert.match(checkClaimShape({ ...ok, testPath: 'test/query.test.ts' }, { task, existing }).join(), /exists/)
  assert.match(checkClaimShape({ ...ok, testPath: 'test/grader-d1.ts' }, { task, existing }).join(), /suffix/)
  assert.match(checkClaimShape({ ...ok, testContent: '' }, { task, existing }).join(), /empty/)
  assert.match(checkClaimShape({ ...ok, summary: '' }, { task, existing }).join(), /summary/)
})

test('v2 proof: proveClaims runs each test on both trees and keeps proven and unproven apart', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-v2-proof-'))
  const mk = (name, body) => { const d = path.join(tmp, name); fs.mkdirSync(path.join(d, 'test'), { recursive: true }); fs.writeFileSync(path.join(d, 'add.js'), body); return d }
  const result = mk('result', 'module.exports = (a, b) => (b === 0 ? a : a + b + (a < 0 ? 1 : 0))\n')
  const reference = mk('reference', 'module.exports = (a, b) => a + b\n')
  const task = { testCmd: 'node {file}', hiddenTests: [{ path: 'test/add.test.js' }] }
  const claim = (id, body) => ({ id, summary: `claim ${id}`, testPath: `test/grader-${id}.test.js`, testContent: `const assert = require('node:assert')\nconst add = require('../add.js')\n${body}\n` })
  const claims = [
    claim('real', 'assert.equal(add(-2, 1), -1)'), // result gives 0: a real, proven defect
    claim('wrongref', 'assert.equal(add(1, 1), 3)'), // fails on the reference too: rejected
    claim('fine', 'assert.equal(add(2, 3), 5)'), // passes on the result: not a defect
    { id: 'bad', summary: 'escapes', testPath: '../x.test.js', testContent: 'x' }, // rejected before running
  ]
  const r = await proveClaims({ claims, resultEx: hostExecutor(result), referenceEx: hostExecutor(reference), task })
  assert.deepEqual(r.proven.map((c) => c.id), ['real'])
  assert.deepEqual(r.unproven.map((c) => c.id).sort(), ['bad', 'fine', 'wrongref'])
  assert.ok(r.unproven.every((c) => typeof c.reason === 'string' && c.reason))
  assert.ok(!fs.existsSync(path.join(result, 'test', 'grader-real.test.js')), 'proof files are removed from the result tree afterwards')
  assert.ok(!fs.existsSync(path.join(reference, 'test', 'grader-real.test.js')), 'and from the reference tree')
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('v2 proof: an unproven claim gets zero weight in the primary metric, however many there are', () => {
  assert.equal(defectScore({ proven: [{ id: 'a' }], unproven: [] }), 1)
  assert.equal(defectScore({ proven: [{ id: 'a' }], unproven: Array.from({ length: 40 }, (_, i) => ({ id: `u${i}`, reason: 'fails on the reference' })) }), 1)
  assert.equal(defectScore({ proven: [], unproven: [{ id: 'u' }] }), 0)
  assert.throws(() => defectScore({ unproven: [] }), /proven/)
})
