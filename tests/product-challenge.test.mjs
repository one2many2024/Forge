// Item 3: the product challenge. Text contracts only, on commands/build.md PHASE A,
// commands/ship.md and workflows/forge-auto.js. Nothing here executes a challenge.
//
// Contract: PHASE A states taskKind (+ one-line reason, + new user-facing surfaces for a
// feature), and a step 5b runs the challenge after the cross-model challenge (step 5) and
// before the requirements freeze (step 6). It is never part of /forge:ship or forge-auto.js.
//
// Test names start with "R6: " so evidence.json can select them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

const BUILD = read('commands/build.md')
const PHASE_A_START = BUILD.indexOf('## PHASE A')
const PHASE_B_START = BUILD.indexOf('## PHASE B')
const PHASE_A = PHASE_A_START >= 0 && PHASE_B_START > PHASE_A_START ? BUILD.slice(PHASE_A_START, PHASE_B_START) : ''

// The 5b step: from "5b." up to the next top-level numbered step ("6." at line start).
function step5b() {
  const i = PHASE_A.indexOf('5b.')
  if (i < 0) return ''
  const rest = PHASE_A.slice(i)
  const m = rest.search(/\n6\. /)
  return m < 0 ? rest : rest.slice(0, m)
}
// Step 7 (Present): from "7. " to the end of PHASE A.
function step7() {
  const m = PHASE_A.search(/\n7\. /)
  return m < 0 ? '' : PHASE_A.slice(m)
}

test('R6: build.md has a PHASE A section to test', () => {
  assert.ok(PHASE_A_START >= 0, 'build.md has "## PHASE A"')
  assert.ok(PHASE_B_START > PHASE_A_START, 'build.md has "## PHASE B" after PHASE A')
})

test('R6: PHASE A states the taskKind rule with its five kinds, a one-line reason and the surfaces', () => {
  assert.match(PHASE_A, /taskKind: feature \| fix \| refactor \| docs \| chore/)
  assert.match(PHASE_A, /one-line reason/i)
  assert.match(PHASE_A, /new user-facing surfaces/i)
  for (const s of ['route', 'page', 'table', 'agent', 'command', 'setting']) {
    assert.ok(PHASE_A.includes(s), `surface kind "${s}" is named`)
  }
})

test('R6: PHASE A has step 5b, "Product challenge", the 5-point cap and the off switch', () => {
  const s = step5b()
  assert.ok(s, 'PHASE A contains "5b."')
  assert.match(s, /Product challenge/)
  assert.match(s, /at most 5 points/i)
  assert.match(s, /FORGE_PRODUCT_CHALLENGE/)
  assert.match(s, /FORGE_PRODUCT_CHALLENGE=off|FORGE_PRODUCT_CHALLENGE`? is not `?off/)
})

test('R6: step 5b runs only for taskKind feature with a listed new surface', () => {
  const s = step5b()
  assert.ok(s, 'PHASE A contains "5b."')
  assert.match(s, /taskKind`? is `?feature/)
  assert.match(s, /at least one new surface/i)
})

test('R6: step 5b prints the "Product challenge skipped: <reason>" line', () => {
  const s = step5b()
  assert.ok(s, 'PHASE A contains "5b."')
  assert.ok(s.includes('Product challenge skipped: <reason>'))
})

test('R6: step 5b never blocks and never auto-approves', () => {
  const s = step5b()
  assert.ok(s, 'PHASE A contains "5b."')
  assert.match(s, /never blocks/i)
  assert.match(s, /never auto-approves/i)
})

test('R6: step 5b uses a fresh subagent that did not write the plan and asks the three questions', () => {
  const s = step5b()
  assert.ok(s, 'PHASE A contains "5b."')
  assert.match(s, /fresh\s+subagent/i)
  assert.match(s, /did not write the plan/i)
  assert.match(s, /only the task/i)
  assert.match(s, /right problem/i)
  assert.match(s, /simpler version/i)
  assert.match(s, /riskiest assumption/i)
  assert.match(s, /claim/i)
  assert.match(s, /why it matters/i)
  assert.match(s, /what would change in the plan/i)
})

test('R6: step 5b comes after the cross-model challenge and before the requirements freeze', () => {
  const cross = PHASE_A.search(/\n5\. \*\*Cross-model/)
  const p5b = PHASE_A.indexOf('5b.')
  const freeze = PHASE_A.indexOf('forge-evidence.mjs freeze')
  assert.ok(cross >= 0, 'step 5 (cross-model plan challenge) is present')
  assert.ok(p5b >= 0, 'step 5b is present')
  assert.ok(freeze >= 0, 'the freeze command is present')
  assert.ok(cross < p5b, 'cross-model step precedes 5b')
  assert.ok(p5b < freeze, '5b precedes the freeze')
})

test('R6: the 5b text sits inside PHASE A, before PHASE B', () => {
  const p5b = BUILD.indexOf('5b.')
  assert.ok(p5b > PHASE_A_START && p5b < PHASE_B_START)
  assert.equal(BUILD.slice(PHASE_B_START).includes('5b.'), false, 'no 5b step after PHASE B starts')
})

test('R6: the approval step shows the Product challenge block and the taskKind override', () => {
  const s = step7()
  assert.ok(s, 'PHASE A has a step 7')
  assert.match(s, /Product challenge/)
  assert.match(s, /taskKind/)
  assert.match(s, /override/i)
})

test('R6: ship.md contains no product challenge step', () => {
  const ship = read('commands/ship.md')
  assert.doesNotMatch(ship, /product[ -]challenge/i)
  assert.doesNotMatch(ship, /FORGE_PRODUCT_CHALLENGE/i)
})

test('R6: forge-auto.js contains no product challenge step', () => {
  const auto = read('workflows/forge-auto.js')
  assert.doesNotMatch(auto, /product[ -]challenge/i)
  assert.doesNotMatch(auto, /FORGE_PRODUCT_CHALLENGE/i)
})
