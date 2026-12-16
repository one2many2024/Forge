// WS-II1 (0.9.0) — proven findings: scripts/forge-prove.mjs, the pure helpers and the CLI.
//
// The method is adapted from anthropics/claude-quickstarts pr-review-crew/GUIDE.md (MIT,
// e8af19b80b483eb805b54e1559a3498a32006535), sections "Prove each bug", "The skeptic", "Fix the
// code", "Review the fix" and "Repair a failed fix". No prompt or code was copied.
//
// Requirement ids: R5 (which findings get proved, the cap), R6/R13 (prove: twice-failing → proven,
// flaky → not reproduced, import error → invalid, failing control → invalid, CRLF output), R7/R15
// (worth fixing, minScore at its boundary), R75 (the assertion tied to the finding, the control
// at the base commit, runs isolated from the host environment), R11/R18 (the summary line).
// Zero dependencies, no network: every repo below is a temp git repo, every test run is node --test.
//
// @mutation-verified (2026-12-16, Windows; each mutation applied alone to scripts/forge-prove.mjs, this file run, restored)
// - worthFixing `score >= min` -> `score > min`: "R15: worthFixing — a score at minScore is fixed…" failed.
// - classOf checks the marker before runner-level setup errors: "R13: classifyRun — a loader or runner
//   setup error is "setup" even when the marker shows up…" failed.
// - classOf ignores the generic SyntaxError/ImportError pattern: "R13: classifyRun — a SyntaxError or
//   ImportError is "setup" without the marker…" failed.
// - the flaky check (`h[0] !== h[1]`) disabled: "R13: decideProof — flaky…" and "R6: run — a flaky test…" failed.
// - the base-fails-on-the-marker branch disabled (falls to the sanity case): "R13: decideProof — a test
//   that fails on its marker at the base too is a failing control…" failed.
// - scrubbedEnv keeps every variable: "R75: run — the proof test runs without the host's secrets…" and
//   "review: the env scrub drops *_PAT…" failed.
// - no merge base -> base = null (silent sanity fallback): "review: a base run that cannot be set up is
//   "control unavailable"…" failed.
// - no parking of a test that will not be fixed: "R75: run — code new on the branch…" and "review: a
//   set-aside or not-proven proof test is moved out…" failed.
// - config --reset keeps findings.json: "review: config --reset clears…" failed.
// - loadLedger joins a record by id alone: "review: a stale proof record…" failed.
// - isFixed ignores `uncommitted`: "review: check-fix on an uncommitted fix…" failed.
// - loadLedger builds entries from records when the index is missing: "review: proof records without a
//   ledger index…" and "review: a ledger recorded on another branch…" failed.
// - (second review round) run without testPathProblem: "review: run refuses a proof test that is a
//   directory, ignored…" and "review: run rejects a proof test tracked at HEAD…" failed.
// - resetLedger without the symbolic-link refusal: "review: config --reset refuses a prove dir that is a
//   symbolic link" failed.
// - a validation-rejected test not parked: "review: a proof test rejected at validation … is still
//   parked…" failed.
// - loadLedger without the since check: "review: the ledger index records when and at which commit…" failed.
// Restored after each; the file passes again.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = path.join(ROOT, 'scripts', 'forge-prove.mjs')
const P = await import(pathToFileURL(SCRIPT).href)
const NODE = process.execPath

// ── classifyRun: what one run of the proof test says ─────────────────────────
test('R13: classifyRun — exit 0 is a pass', () => {
  assert.equal(P.classifyRun({ code: 0, stdout: 'ok 1 - x', stderr: '' }, 'FORGE-PROOF:F1'), 'pass')
})

test('R13: classifyRun — a failure whose output carries the finding\'s marker is an assertion failure', () => {
  const out = 'not ok 1 - add sums\n  error: \'FORGE-PROOF:F1 add must sum\'\n'
  assert.equal(P.classifyRun({ code: 1, stdout: out, stderr: '' }, 'FORGE-PROOF:F1'), 'assertion')
})

test('R13: classifyRun — CRLF output is classified exactly like LF output', () => {
  const lf = 'not ok 1 - add sums\n  error: \'FORGE-PROOF:F1 add must sum\'\n'
  assert.equal(P.classifyRun({ code: 1, stdout: lf.replace(/\n/g, '\r\n'), stderr: '' }, 'FORGE-PROOF:F1'), 'assertion')
  const setup = 'Error [ERR_MODULE_NOT_FOUND]: Cannot find module \'/r/lib.mjs\'\n'
  assert.equal(P.classifyRun({ code: 1, stdout: '', stderr: setup.replace(/\n/g, '\r\n') }, 'FORGE-PROOF:F1'), 'setup')
})

test('R13: classifyRun — a loader or runner setup error is "setup" even when the marker shows up in a code frame', () => {
  for (const stderr of [
    'Error [ERR_MODULE_NOT_FOUND]: Cannot find module \'/r/missing.mjs\'',
    'Error: Cannot find module \'./missing\'',
    '● Test suite failed to run\n\n  > 4 | assert.equal(x, 1, "FORGE-PROOF:F1")',
    'ImportError while importing test module \'/r/tests/test_x.py\'.',
    'error TS2307: Cannot find module \'./x\'',
  ]) {
    assert.equal(P.classifyRun({ code: 1, stdout: 'FORGE-PROOF:F1', stderr }, 'FORGE-PROOF:F1'), 'setup', stderr)
  }
})

// Review finding (code and JS lenses): SyntaxError / ImportError / ModuleNotFoundError can be the bug
// itself (a parser that throws on valid input). Without the marker they are a setup error; with the
// marker in an assertion they are the proof.
test('R13: classifyRun — a SyntaxError or ImportError is "setup" without the marker and an assertion failure with it', () => {
  for (const stderr of ['SyntaxError: Unexpected token \'}\'', 'ModuleNotFoundError: No module named \'app\'', 'ImportError: cannot import name \'x\'']) {
    assert.equal(P.classifyRun({ code: 1, stdout: 'not ok 1 - x', stderr }, 'FORGE-PROOF:F1'), 'setup', stderr)
    assert.equal(P.classifyRun({ code: 1, stdout: 'error: \'FORGE-PROOF:F1 parse must not throw\'', stderr }, 'FORGE-PROOF:F1'), 'assertion', stderr)
  }
})

test('R75: classifyRun — a failure without the finding\'s own marker is "other", never an assertion failure', () => {
  assert.equal(P.classifyRun({ code: 1, stdout: 'not ok 1 - x\n  error: boom', stderr: '' }, 'FORGE-PROOF:F1'), 'other')
  // F1's marker must not match F10's output.
  assert.equal(P.classifyRun({ code: 1, stdout: 'error: FORGE-PROOF:F10 wrong', stderr: '' }, 'FORGE-PROOF:F1'), 'other')
})

test('R13: classifyRun — a spawn error or timeout is "error"', () => {
  assert.equal(P.classifyRun({ code: null, error: 'timed out after 300s', stdout: '', stderr: '' }, 'FORGE-PROOF:F1'), 'error')
})

test('R75: proofMarker is FORGE-PROOF:<id>', () => {
  assert.equal(P.proofMarker('F3'), 'FORGE-PROOF:F3')
})

// ── decideProof: proven / not reproduced / invalid ───────────────────────────
const D = (head, base, sanity) => P.decideProof({ head, base, sanity })

test('R13: decideProof — twice-failing on the head with a passing control at base → proven (control base)', () => {
  const r = D(['assertion', 'assertion'], 'pass', null)
  assert.equal(r.status, 'proven')
  assert.equal(r.control, 'base')
})

test('R13: decideProof — flaky (one assertion failure, one pass) → not reproduced', () => {
  for (const head of [['assertion', 'pass'], ['pass', 'assertion']]) {
    const r = D(head, 'pass', null)
    assert.equal(r.status, 'not-reproduced')
    assert.match(r.reason, /flaky/)
  }
  assert.equal(D(['pass', 'pass'], 'pass', null).status, 'not-reproduced')
})

test('R13: decideProof — an import or setup error on the head → invalid test', () => {
  for (const head of [['setup', 'setup'], ['assertion', 'setup'], ['setup', 'assertion']]) {
    const r = D(head, 'pass', null)
    assert.equal(r.status, 'invalid')
    assert.match(r.reason, /import or setup/)
  }
})

test('R13: decideProof — a failure without the marker, an error or a timeout on the head → invalid test', () => {
  assert.equal(D(['other', 'other'], 'pass', null).status, 'invalid')
  assert.equal(D(['assertion', 'error'], 'pass', null).status, 'invalid')
})

test('R13: decideProof — a failing control → invalid test', () => {
  for (const base of ['assertion', 'other', 'error']) {
    const r = D(['assertion', 'assertion'], base, null)
    assert.equal(r.status, 'invalid', base)
    assert.match(r.reason, /control/)
  }
  // New code: base cannot load the test, so the sanity case is the control — and it fails.
  const r = D(['assertion', 'assertion'], 'setup', 'assertion')
  assert.equal(r.status, 'invalid')
  assert.match(r.reason, /control/)
})

test('R13: decideProof — a test that fails on its marker at the base too is a failing control, even with a passing sanity case', () => {
  const r = D(['assertion', 'assertion'], 'assertion', 'pass')
  assert.equal(r.status, 'invalid')
  assert.match(r.reason, /failing control/)
  assert.equal(D(['assertion', 'assertion'], 'other', 'pass').status, 'proven', 'a base run that fails without the marker is new code: the sanity case decides')
  assert.equal(D(['assertion', 'assertion'], 'error', 'pass').status, 'invalid', 'a base run that could not be set up is never replaced by the sanity case')
})

test('R75: decideProof — new code (absent at base) proves only with a passing sanity case at the head', () => {
  const ok = D(['assertion', 'assertion'], 'setup', 'pass')
  assert.equal(ok.status, 'proven')
  assert.equal(ok.control, 'sanity')
  const none = D(['assertion', 'assertion'], null, null)
  assert.equal(none.status, 'invalid')
  assert.match(none.reason, /no control/)
})

// ── worthFixing: minScore at its boundary ────────────────────────────────────
test('R15: worthFixing — a score at minScore is fixed, one below is set aside (proven, low value)', () => {
  assert.equal(P.worthFixing(3, 3).decision, 'fix')
  assert.equal(P.worthFixing(2, 3).decision, 'set-aside')
  assert.equal(P.worthFixing(5, 5).decision, 'fix')
  assert.equal(P.worthFixing(4, 5).decision, 'set-aside')
  assert.equal(P.worthFixing(1, 1).decision, 'fix')
})

test('R7: worthFixing — a missing or out-of-range score never sets a proven bug aside', () => {
  for (const s of [undefined, null, 0, 6, 2.5, '4']) {
    const r = P.worthFixing(s, 3)
    assert.equal(r.decision, 'fix', String(s))
    assert.match(r.note, /no valid score/)
  }
})

// ── config ───────────────────────────────────────────────────────────────────
test('R74: parseProveConfig — defaults are enabled, max 8, minScore 3', () => {
  assert.deepEqual(P.parseProveConfig({}), { enabled: true, max: 8, minScore: 3, warnings: [] })
  assert.deepEqual(P.parseProveConfig(null), { enabled: true, max: 8, minScore: 3, warnings: [] })
})

test('R74: parseProveConfig — reads prove.enabled / max / minScore and warns on bad values', () => {
  assert.deepEqual(P.parseProveConfig({ prove: { enabled: false, max: 2, minScore: 4 } }),
    { enabled: false, max: 2, minScore: 4, warnings: [] })
  const bad = P.parseProveConfig({ prove: { enabled: 'yes', max: -1, minScore: 9 } })
  assert.equal(bad.enabled, true)
  assert.equal(bad.max, 8)
  assert.equal(bad.minScore, 3)
  assert.equal(bad.warnings.length, 3)
})

// ── selection: which findings get proved, the cap and the order ──────────────
const F = (severity, reviewer, n) => ({ severity, reviewer, file: `src/${reviewer}.ts`, line: n, summary: `${severity} ${n}` })

test('R5: selectForProof — only CRITICAL/HIGH/MEDIUM from the bug-class reviewers are proved; the rest are voted', () => {
  const list = [
    F('HIGH', 'code-reviewer', 1), F('MEDIUM', 'security-reviewer', 2), F('HIGH', 'typescript-reviewer', 3),
    F('CRITICAL', 'silent-failure-hunter', 4), F('MEDIUM', 'database-reviewer', 5), F('HIGH', 'ui-reviewer', 6),
    F('HIGH', 'performance-optimizer', 7), F('HIGH', 'refactor-cleaner', 8), F('HIGH', 'codex-reviewer', 9),
    F('LOW', 'code-reviewer', 10),
  ]
  const s = P.selectForProof(list, 8)
  assert.deepEqual(s.prove.map((f) => f.line).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6])
  assert.deepEqual(s.vote.map((f) => f.line), [7, 8, 9, 10])
  assert.deepEqual(s.overCap, [])
})

test('R14: selectForProof — the cap keeps the top-N by severity in a stable order; the rest are "not proved (over cap)"', () => {
  const list = [
    F('MEDIUM', 'code-reviewer', 1), F('HIGH', 'code-reviewer', 2), F('CRITICAL', 'security-reviewer', 3),
    F('HIGH', 'typescript-reviewer', 4), F('MEDIUM', 'silent-failure-hunter', 5),
  ]
  const s = P.selectForProof(list, 3)
  assert.deepEqual(s.prove.map((f) => f.line), [3, 2, 4])
  assert.deepEqual(s.overCap.map((f) => f.line), [1, 5])
  assert.deepEqual(s.vote, [])
  assert.deepEqual(P.selectForProof(list, 0).prove, [])
  assert.equal(P.selectForProof(list, 0).overCap.length, 5)
})

// ── the summary line ─────────────────────────────────────────────────────────
test('R18: findingsLine — no ledger is "not recorded"', () => {
  assert.equal(P.findingsLine(null), 'Findings: not recorded')
})

test('R18: findingsLine — zero proven is printed as 0, never left out', () => {
  const ledger = [
    { id: 'F1', path: 'vote', votes: 2, real: true },
    { id: 'F2', path: 'vote', votes: 1, real: false },
    { id: 'F3', path: 'vote', votes: 0, real: false },
  ]
  assert.equal(P.findingsLine(ledger), 'Findings: 3 raised · 0 proven · 0 fixed · 0 set aside · 2 voted (1 refuted)')
})

// ── the CLI, end to end in temp git repos ────────────────────────────────────
let tmp
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-prove-test-')) })
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

const w = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text) }
const gitIn = (dir) => (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe', encoding: 'utf8' }).trim()
function cli(dir, ...a) {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const out = execFileSync(NODE, [SCRIPT, ...a, '--cwd', dir], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] })
  return JSON.parse(out.trim().split('\n').pop())
}
const proofTest = (fn, expected, id = 'F1', from = '../lib.mjs') =>
  `import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { ${fn} } from '${from}'\n` +
  `test('${fn} works', () => { assert.equal(${fn}(2, 3), ${expected}, 'FORGE-PROOF:${id} ${fn} is wrong') })\n`

// A repo whose base has a correct add() and whose head breaks it.
function repoWithBug(name, { baseBody = 'a + b', headBody = 'a - b' } = {}) {
  const dir = path.join(tmp, name)
  fs.mkdirSync(dir)
  const g = gitIn(dir)
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('config', 'commit.gpgsign', 'false'); g('config', 'core.hooksPath', '.forge-no-hooks'); g('config', 'core.autocrlf', 'false')
  w(dir, 'package.json', '{ "type": "module", "scripts": { "test": "node --test" } }\n')
  w(dir, 'lib.mjs', `export const add = (a, b) => ${baseBody}\n`)
  g('add', '.'); g('commit', '-qm', 'base')
  g('checkout', '-qb', 'feat/x')
  w(dir, 'lib.mjs', `export const add = (a, b) => ${headBody}\n`)
  g('commit', '-qam', 'head')
  return { dir, g }
}
const input = (dir, obj) => { const p = path.join(dir, '.a5c', 'forge', 'prove', `${obj.id}.input.json`); w(dir, path.relative(dir, p), JSON.stringify(obj)); return p }
const finding = { severity: 'HIGH', file: 'lib.mjs', line: 1, summary: 'add subtracts', reviewer: 'code-reviewer' }
const cmd = (file) => [NODE, '--test', file]

test('R6: run — a test that fails twice on the head for its marker and passes at base is proven; the ledger records it', () => {
  const { dir } = repoWithBug('proven')
  w(dir, 'test/add.proof.test.mjs', proofTest('add', 5))
  const inp = input(dir, { id: 'F1', finding, test: { file: 'test/add.proof.test.mjs', name: 'add works' }, cmd: cmd('test/add.proof.test.mjs'), score: 4, scoreReason: 'wrong sums for every caller' })
  const r = cli(dir, 'run', '--input', inp, '--base', 'main')
  assert.equal(r.status, 'proven', r.reason)
  assert.equal(r.control, 'base')
  assert.equal(r.decision, 'fix')
  const rec = JSON.parse(fs.readFileSync(path.join(dir, '.a5c', 'forge', 'prove', 'F1.json'), 'utf8'))
  assert.equal(rec.id, 'F1')
  assert.equal(rec.proof.status, 'proven')
  assert.deepEqual(rec.proof.runs.head.map((x) => x.class), ['assertion', 'assertion'])
  assert.equal(rec.proof.runs.base.class, 'pass')
  assert.match(rec.test.sha256, /^[0-9a-f]{64}$/)
  assert.ok(!fs.existsSync(inp), 'the input file under .a5c/forge/prove is consumed')
  assert.equal(gitIn(dir)('worktree', 'list').split(/\r?\n/).length, 1, 'the base worktree is removed')
})

test('R6: run — a flaky test (fails, then passes) is not reproduced', () => {
  const { dir } = repoWithBug('flaky')
  const counter = path.join(tmp, 'flaky-counter').replace(/\\/g, '/')
  w(dir, 'test/flaky.test.mjs', `import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport fs from 'node:fs'\n` +
    `test('flaky', () => { let n = 0; try { n = Number(fs.readFileSync('${counter}', 'utf8')) } catch {}\n` +
    `fs.writeFileSync('${counter}', String(n + 1)); assert.ok(n % 2 === 1, 'FORGE-PROOF:F2 flaky') })\n`)
  const inp = input(dir, { id: 'F2', finding, test: { file: 'test/flaky.test.mjs', name: 'flaky' }, cmd: cmd('test/flaky.test.mjs') })
  const r = cli(dir, 'run', '--input', inp, '--base', 'main')
  assert.equal(r.status, 'not-reproduced', r.reason)
})

test('R6: run — a test that cannot import is an invalid test', () => {
  const { dir } = repoWithBug('import')
  w(dir, 'test/bad.test.mjs', proofTest('add', 5, 'F3', '../missing.mjs'))
  const inp = input(dir, { id: 'F3', finding, test: { file: 'test/bad.test.mjs', name: 'add works' }, cmd: cmd('test/bad.test.mjs') })
  const r = cli(dir, 'run', '--input', inp, '--base', 'main')
  assert.equal(r.status, 'invalid')
  assert.match(r.reason, /import or setup/)
})

test('R6: run — a control that fails at the base commit makes the test invalid', () => {
  const { dir } = repoWithBug('control', { baseBody: 'a * b', headBody: 'a - b' })
  w(dir, 'test/add.proof.test.mjs', proofTest('add', 5, 'F4'))
  const inp = input(dir, { id: 'F4', finding, test: { file: 'test/add.proof.test.mjs', name: 'add works' }, cmd: cmd('test/add.proof.test.mjs') })
  const r = cli(dir, 'run', '--input', inp, '--base', 'main')
  assert.equal(r.status, 'invalid')
  assert.match(r.reason, /control/)
})

test('R75: run — code new on the branch uses the sanity case at the head as its control', () => {
  const { dir, g } = repoWithBug('newcode')
  w(dir, 'mul.mjs', 'export const mul = (a, b) => a + b\n')
  g('add', 'mul.mjs'); g('commit', '-qm', 'add mul')
  w(dir, 'test/mul.proof.test.mjs', proofTest('mul', 6, 'F5', '../mul.mjs'))
  w(dir, 'test/mul.sanity.test.mjs', `import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { mul } from '../mul.mjs'\ntest('mul returns a number', () => { assert.equal(typeof mul(1, 1), 'number') })\n`)
  const f = { ...finding, file: 'mul.mjs' }
  const noSanity = cli(dir, 'run', '--input', input(dir, { id: 'F5', finding: f, test: { file: 'test/mul.proof.test.mjs', name: 'mul works' }, cmd: cmd('test/mul.proof.test.mjs') }), '--base', 'main')
  assert.equal(noSanity.status, 'invalid')
  assert.match(noSanity.reason, /no control/)
  assert.ok(!fs.existsSync(path.join(dir, 'test/mul.proof.test.mjs')), 'the invalid proof test was parked')
  w(dir, 'test/mul.proof.test.mjs', proofTest('mul', 6, 'F5', '../mul.mjs')) // the verifier writes it again
  const r = cli(dir, 'run', '--input', input(dir, { id: 'F5', finding: f, test: { file: 'test/mul.proof.test.mjs', name: 'mul works' }, cmd: cmd('test/mul.proof.test.mjs'), sanityCmd: cmd('test/mul.sanity.test.mjs') }), '--base', 'main')
  assert.equal(r.status, 'proven', r.reason)
  assert.equal(r.control, 'sanity')
})

test('R75: run — the proof test runs without the host\'s secrets in its environment', () => {
  const { dir } = repoWithBug('isolated')
  w(dir, 'test/env.test.mjs', `import { test } from 'node:test'\nimport assert from 'node:assert/strict'\n` +
    `test('env', () => { assert.equal(process.env.FORGE_TEST_API_KEY ?? 'absent', 'present', 'FORGE-PROOF:F6 secret visible') })\n`)
  const env = { ...process.env, FORGE_TEST_API_KEY: 'present', GITHUB_TOKEN: 'present' }
  delete env.NODE_TEST_CONTEXT
  const inp = input(dir, { id: 'F6', finding, test: { file: 'test/env.test.mjs', name: 'env' }, cmd: cmd('test/env.test.mjs') })
  const out = execFileSync(NODE, [SCRIPT, 'run', '--input', inp, '--base', 'main', '--cwd', dir], { encoding: 'utf8', env })
  const r = JSON.parse(out.trim().split('\n').pop())
  // The secret is scrubbed, so the assertion fails on the head (and at base): a failing control.
  assert.equal(r.status, 'invalid')
  const rec = JSON.parse(fs.readFileSync(path.join(dir, '.a5c', 'forge', 'prove', 'F6.json'), 'utf8'))
  assert.equal(rec.proof.runs.head[0].class, 'assertion', 'the secret was not visible to the test')
})

test('R6: run — a score below minScore sets a proven finding aside (proven, low value)', () => {
  const { dir } = repoWithBug('setaside')
  w(dir, '.a5c/forge.json', JSON.stringify({ prove: { minScore: 4 } }))
  w(dir, 'test/add.proof.test.mjs', proofTest('add', 5, 'F7'))
  const inp = input(dir, { id: 'F7', finding, test: { file: 'test/add.proof.test.mjs', name: 'add works' }, cmd: cmd('test/add.proof.test.mjs'), score: 3, scoreReason: 'cosmetic' })
  const r = cli(dir, 'run', '--input', inp, '--base', 'main')
  assert.equal(r.status, 'proven')
  assert.equal(r.decision, 'set-aside')
})

test('R6: run — rejects an input whose test path leaves the repo or whose command is not an argv array', () => {
  const { dir } = repoWithBug('reject')
  const bad1 = cli(dir, 'run', '--input', input(dir, { id: 'F8', finding, test: { file: '../outside.test.mjs', name: 'x' }, cmd: cmd('x') }), '--base', 'main')
  assert.equal(bad1.status, 'invalid')
  assert.match(bad1.reason, /input/)
  const bad2 = cli(dir, 'run', '--input', input(dir, { id: 'F9', finding, test: { file: 'test/a.test.mjs', name: 'x' }, cmd: 'node --test test/a.test.mjs' }), '--base', 'main')
  assert.equal(bad2.status, 'invalid')
  assert.match(bad2.reason, /argv/)
})

test('R8: check-fix — after the fix the proof test passes: fixed, with the fix commit; an edited proof test is never "fixed"', () => {
  const { dir, g } = repoWithBug('checkfix')
  w(dir, 'test/add.proof.test.mjs', proofTest('add', 5, 'F1'))
  const inp = input(dir, { id: 'F1', finding, test: { file: 'test/add.proof.test.mjs', name: 'add works' }, cmd: cmd('test/add.proof.test.mjs'), score: 5 })
  assert.equal(cli(dir, 'run', '--input', inp, '--base', 'main').status, 'proven')
  assert.equal(cli(dir, 'check-fix', '--id', 'F1').status, 'not-fixed')
  w(dir, 'lib.mjs', 'export const add = (a, b) => a + b\n')
  g('add', 'lib.mjs', 'test/add.proof.test.mjs'); g('commit', '-qm', 'fix: add sums (proof F1)')
  const fixed = cli(dir, 'check-fix', '--id', 'F1')
  assert.equal(fixed.status, 'fixed')
  assert.equal(fixed.commit, g('rev-parse', 'HEAD'))
  w(dir, 'test/add.proof.test.mjs', proofTest('add', 5, 'F1') + '// weakened\n')
  assert.equal(cli(dir, 'check-fix', '--id', 'F1').status, 'test-changed')
})

test('R8: check-fix — an unproven finding is never reported fixed', () => {
  const { dir } = repoWithBug('unproven')
  assert.equal(cli(dir, 'check-fix', '--id', 'F1').status, 'not-proven')
})

test('R11: record + line — votes come from the record input; proof and fix fields in it are ignored', () => {
  const { dir } = repoWithBug('record')
  w(dir, 'test/add.proof.test.mjs', proofTest('add', 5, 'F1'))
  cli(dir, 'run', '--input', input(dir, { id: 'F1', finding, test: { file: 'test/add.proof.test.mjs', name: 'add works' }, cmd: cmd('test/add.proof.test.mjs'), score: 4 }), '--base', 'main')
  const rec = path.join(dir, '.a5c', 'forge', 'prove', 'record.input.json')
  fs.writeFileSync(rec, JSON.stringify({ findings: [
    { id: 'F1', ...finding, path: 'prove' },
    { id: 'F2', ...finding, line: 9, path: 'vote', votes: 2, real: true, proof: { status: 'proven' }, fix: { status: 'fixed' } },
    { id: 'F3', ...finding, line: 10, path: 'over-cap', votes: 1, real: false },
  ] }))
  const r = cli(dir, 'record', '--input', rec)
  assert.equal(r.ok, true)
  assert.equal(r.line, 'Findings: 3 raised · 1 proven · 0 fixed · 0 set aside · 2 voted (1 refuted)')
  const line = execFileSync(NODE, [SCRIPT, 'line', '--cwd', dir], { encoding: 'utf8' }).trim()
  assert.equal(line, r.line)
})

test('R74: config — prints the prove block of .a5c/forge.json with its defaults', () => {
  const { dir } = repoWithBug('config')
  assert.deepEqual(cli(dir, 'config'), { enabled: true, max: 8, minScore: 3, warnings: [] })
  w(dir, '.a5c/forge.json', JSON.stringify({ prove: { enabled: false } }))
  assert.equal(cli(dir, 'config').enabled, false)
})

// ── review-battery findings (code, security, silent-failure, JS lenses) ──────
test('review: config --reset clears an earlier run\'s ledger and records, and nothing else', () => {
  const { dir } = repoWithBug('reset')
  for (const f of ['prove/F1.json', 'prove/F1.input.json', 'prove/record.input.json', 'findings.json', 'prove/F2.parked/test/x.test.mjs']) w(dir, `.a5c/forge/${f}`, '{}')
  w(dir, '.a5c/forge/requirements.json', '{}')
  w(dir, '.a5c/forge/prove/notes.txt', 'keep')
  const r = cli(dir, 'config', '--reset')
  assert.equal(r.enabled, true)
  assert.equal(r.reset, 5)
  for (const f of ['prove/F1.json', 'prove/F1.input.json', 'prove/record.input.json', 'findings.json', 'prove/F2.parked']) assert.ok(!fs.existsSync(path.join(dir, '.a5c/forge', f)), f)
  assert.ok(fs.existsSync(path.join(dir, '.a5c/forge/requirements.json')), 'requirements.json is kept')
  assert.ok(fs.existsSync(path.join(dir, '.a5c/forge/prove/notes.txt')), 'other files are kept')
})

test('review: a base run that cannot be set up is "control unavailable", never a silent switch to the sanity case', () => {
  const { dir } = repoWithBug('nobase')
  w(dir, 'test/add.proof.test.mjs', proofTest('add', 5, 'F1'))
  w(dir, 'test/add.sanity.test.mjs', `import { test } from 'node:test'\nimport { add } from '../lib.mjs'\ntest('ok', () => { add(1, 1) })\n`)
  const r = cli(dir, 'run', '--input', input(dir, { id: 'F1', finding, test: { file: 'test/add.proof.test.mjs', name: 'add works' }, cmd: cmd('test/add.proof.test.mjs'), sanityCmd: cmd('test/add.sanity.test.mjs') }), '--base', 'no-such-ref')
  assert.equal(r.status, 'invalid')
  assert.match(r.reason, /control unavailable/)
})

test('review: new code in an existing file — a base run that fails without the marker uses the sanity case', () => {
  const { dir, g } = repoWithBug('newfn')
  w(dir, 'lib.mjs', 'export const add = (a, b) => a - b\nexport const sub = (a, b) => a + b\n')
  g('commit', '-qam', 'add sub')
  const nsTest = (name, body) => `import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport * as lib from '../lib.mjs'\ntest('${name}', () => { ${body} })\n`
  w(dir, 'test/sub.proof.test.mjs', nsTest('sub works', "assert.equal(lib.sub(5, 3), 2, 'FORGE-PROOF:F2 sub adds')"))
  w(dir, 'test/sub.sanity.test.mjs', nsTest('sub returns a number', "assert.equal(typeof lib.sub(1, 1), 'number')"))
  const f2 = { ...finding, summary: 'sub adds' }
  const r = cli(dir, 'run', '--input', input(dir, { id: 'F2', finding: f2, test: { file: 'test/sub.proof.test.mjs', name: 'sub works' }, cmd: cmd('test/sub.proof.test.mjs'), sanityCmd: cmd('test/sub.sanity.test.mjs') }), '--base', 'main')
  assert.equal(r.status, 'proven', r.reason)
  assert.equal(r.control, 'sanity')
})

test('review: run rejects a proof test tracked at HEAD, an input file named for another id, and a cmd that does not name the test', () => {
  const { dir, g } = repoWithBug('rejects2')
  w(dir, 'test/old.test.mjs', proofTest('add', 5, 'F1'))
  g('add', 'test/old.test.mjs'); g('commit', '-qm', 'old test')
  const tracked = cli(dir, 'run', '--input', input(dir, { id: 'F1', finding, test: { file: 'test/old.test.mjs', name: 'add works' }, cmd: cmd('test/old.test.mjs') }), '--base', 'main')
  assert.equal(tracked.status, 'invalid')
  assert.match(tracked.reason, /new file/)
  w(dir, 'test/n.proof.test.mjs', proofTest('add', 5, 'F2'))
  const p = path.join(dir, '.a5c', 'forge', 'prove', 'F3.input.json')
  fs.writeFileSync(p, JSON.stringify({ id: 'F2', finding, test: { file: 'test/n.proof.test.mjs', name: 'add works' }, cmd: cmd('test/n.proof.test.mjs') }))
  const misnamed = cli(dir, 'run', '--input', p, '--base', 'main')
  assert.equal(misnamed.status, 'invalid')
  assert.match(misnamed.reason, /F3\.input\.json|file name/)
  const nocmd = cli(dir, 'run', '--input', input(dir, { id: 'F2', finding, test: { file: 'test/n.proof.test.mjs', name: 'add works' }, cmd: [NODE, '-e', '0'] }), '--base', 'main')
  assert.equal(nocmd.status, 'invalid')
  assert.match(nocmd.reason, /name the proof test/)
})

test('review: a set-aside or not-proven proof test is moved out of the working tree into the prove dir', () => {
  const { dir } = repoWithBug('parked')
  w(dir, '.a5c/forge.json', JSON.stringify({ prove: { minScore: 5 } }))
  w(dir, 'test/add.proof.test.mjs', proofTest('add', 5, 'F1'))
  const r = cli(dir, 'run', '--input', input(dir, { id: 'F1', finding, test: { file: 'test/add.proof.test.mjs', name: 'add works' }, cmd: cmd('test/add.proof.test.mjs'), score: 2 }), '--base', 'main')
  assert.equal(r.decision, 'set-aside')
  assert.ok(!fs.existsSync(path.join(dir, 'test/add.proof.test.mjs')), 'the failing test no longer sits in the tree (the gate stays green)')
  assert.ok(fs.existsSync(path.join(dir, '.a5c/forge/prove/F1.parked/test/add.proof.test.mjs.parked')), 'it is kept under the prove dir, renamed so no test or lint glob picks it up')
  w(dir, 'test/pass.test.mjs', proofTest('add', -1, 'F2'))
  const nr = cli(dir, 'run', '--input', input(dir, { id: 'F2', finding, test: { file: 'test/pass.test.mjs', name: 'add works' }, cmd: cmd('test/pass.test.mjs') }), '--base', 'main')
  assert.equal(nr.status, 'not-reproduced')
  assert.ok(!fs.existsSync(path.join(dir, 'test/pass.test.mjs')))
  assert.ok(fs.existsSync(path.join(dir, '.a5c/forge/prove/F2.parked/test/pass.test.mjs.parked')))
})

test('review: check-fix on an uncommitted fix records it, and the summary line does not count it as fixed', () => {
  const { dir } = repoWithBug('uncommitted')
  w(dir, 'test/add.proof.test.mjs', proofTest('add', 5, 'F1'))
  cli(dir, 'run', '--input', input(dir, { id: 'F1', finding, test: { file: 'test/add.proof.test.mjs', name: 'add works' }, cmd: cmd('test/add.proof.test.mjs'), score: 4 }), '--base', 'main')
  w(dir, 'lib.mjs', 'export const add = (a, b) => a + b\n')
  const r = cli(dir, 'check-fix', '--id', 'F1')
  assert.equal(r.status, 'fixed')
  assert.match(r.reason, /not committed/)
  const idx = path.join(dir, '.a5c', 'forge', 'prove', 'record.input.json')
  fs.writeFileSync(idx, JSON.stringify({ findings: [{ id: 'F1', ...finding, path: 'prove' }] }))
  cli(dir, 'record', '--input', idx)
  const line = execFileSync(NODE, [SCRIPT, 'line', '--cwd', dir], { encoding: 'utf8' }).trim()
  assert.match(line, /1 proven · 0 fixed/)
})

const rec = (over = {}) => ({ schema: 1, id: 'F1', finding, branch: 'feat/x', test: { file: 'test/a.test.mjs', name: 'a', sha256: 'x' }, cmd: [NODE, '--test', 'test/a.test.mjs'],
  proof: { runs: { head: [{ code: 1, markerSeen: true }, { code: 1, markerSeen: true }], base: { code: 0 }, sanity: null } }, score: 4, minScore: 3, ...over })
function ledgerDir(name, { index, records = [] }) {
  const d = path.join(tmp, name, '.a5c', 'forge')
  fs.mkdirSync(path.join(d, 'prove'), { recursive: true })
  if (index) fs.writeFileSync(path.join(d, 'findings.json'), JSON.stringify(index))
  for (const r of records) fs.writeFileSync(path.join(d, 'prove', `${r.id}.json`), JSON.stringify(r))
  return d
}

test('review: a stale proof record that does not match its index entry is ignored and reported', () => {
  const d = ledgerDir('stale', { index: { branch: 'feat/x', findings: [{ id: 'F1', severity: 'HIGH', file: 'other.mjs', line: 9, summary: 'x', reviewer: 'code-reviewer', path: 'vote', votes: 1, real: false }] }, records: [rec(), rec({ id: 'F7' })] })
  const l = P.loadLedger(d, { branch: 'feat/x' })
  assert.equal(l.entries.length, 1)
  assert.equal(l.entries[0].record, null, 'F1\'s record names another finding')
  assert.ok(l.warnings.some((x) => /stale/.test(x)))
  assert.match(P.findingsLine(l), /^Findings: 1 raised · 0 proven · 0 fixed · 0 set aside · 1 voted \(1 refuted\) \(⚠️ .*stale/)
})

test('review: proof records without a ledger index are "not recorded", never a smaller raised count', () => {
  const d = ledgerDir('noindex', { records: [rec()] })
  assert.equal(P.findingsLine(P.loadLedger(d, { branch: 'feat/x' })), 'Findings: not recorded (no ledger index; 1 proof record(s) on disk)')
})

test('review: a ledger recorded on another branch is ignored', () => {
  const d = ledgerDir('otherbranch', { index: { branch: 'feat/old', findings: [{ id: 'F1', file: 'lib.mjs', line: 1, path: 'prove' }] }, records: [rec({ branch: 'feat/old' })] })
  assert.match(P.findingsLine(P.loadLedger(d, { branch: 'feat/x' })), /^Findings: not recorded \(.*feat\/old/)
})

test('review: the env scrub drops *_PAT / *_CERT / *_SIGNING names and keeps PATH', () => {
  const e = P.scrubbedEnv({ PATH: '/bin', GITHUB_PAT: 'x', CLIENT_CERT: 'x', GPG_SIGNING_KEY: 'x', HOME: '/h', PATCH_LEVEL: '1' })
  assert.equal(e.PATH, '/bin')
  assert.equal(e.HOME, '/h')
  assert.equal(e.PATCH_LEVEL, '1')
  for (const k of ['GITHUB_PAT', 'CLIENT_CERT', 'GPG_SIGNING_KEY']) assert.ok(!(k in e), k)
})

test('review: rerunProof and gradeFinding never throw on a malformed record; the command must name the proof test', () => {
  assert.equal(P.rerunProof({ id: 'F1', cmd: 'node --test x', test: { file: 'x' } }, { cwd: tmp }), 'error')
  assert.equal(P.rerunProof({ id: 'F1', cmd: [NODE, '-e', '0'], test: { file: 'test/a.test.mjs' } }, { cwd: tmp }), 'error')
})

test('review: run refuses a proof test that is a directory, ignored, inside .git, node_modules or the ledger dir — and moves nothing', () => {
  const { dir } = repoWithBug('unsafe')
  w(dir, '.gitignore', '/.env\n')
  w(dir, '.env', 'SECRET=1\n')
  w(dir, 'node_modules/pkg/x.test.mjs', '// not a proof\n')
  w(dir, '.a5c/forge/findings.json', '{}')
  w(dir, 'test/sub/a.test.mjs', '// a file inside a directory\n')
  for (const [file, why] of [['.env', /ignored/], ['node_modules/pkg/x.test.mjs', /node_modules|\.git|ledger/], ['.a5c/forge/findings.json', /node_modules|\.git|ledger/], ['test/sub', /regular file/]]) {
    const r = cli(dir, 'run', '--input', input(dir, { id: 'F1', finding, test: { file, name: 'x' }, cmd: [NODE, '-e', '0', file] }), '--base', 'main')
    assert.equal(r.status, 'invalid', file)
    assert.match(r.reason, why, file)
    assert.ok(fs.existsSync(path.join(dir, file)), `${file} was not moved`)
  }
  assert.ok(!fs.existsSync(path.join(dir, '.a5c/forge/prove/F1.parked')), 'nothing was parked')
})

test('review: config --reset refuses a prove dir that is a symbolic link', () => {
  const { dir } = repoWithBug('resetlink')
  const outside = path.join(tmp, 'resetlink-outside')
  fs.mkdirSync(outside, { recursive: true })
  fs.writeFileSync(path.join(outside, 'F1.json'), '{}')
  fs.mkdirSync(path.join(dir, '.a5c', 'forge'), { recursive: true })
  fs.symlinkSync(outside, path.join(dir, '.a5c', 'forge', 'prove'), process.platform === 'win32' ? 'junction' : 'dir')
  const r = cli(dir, 'config', '--reset')
  assert.match(String(r.resetError || ''), /link/)
  assert.ok(r.warnings.some((w) => /reset refused.*link/.test(w)), 'the refusal reaches the warnings the prove:config agent forwards')
  assert.ok(fs.existsSync(path.join(outside, 'F1.json')), 'nothing outside the repo was deleted')
})

test('review: a proof test rejected at validation (cmd or input name) is still parked, never left failing in the tree', () => {
  const { dir } = repoWithBug('parkinvalid')
  w(dir, 'test/a.proof.test.mjs', proofTest('add', 5, 'F1'))
  const r = cli(dir, 'run', '--input', input(dir, { id: 'F1', finding, test: { file: 'test/a.proof.test.mjs', name: 'add works' }, cmd: [NODE, '-e', '0'] }), '--base', 'main')
  assert.equal(r.status, 'invalid')
  assert.ok(!fs.existsSync(path.join(dir, 'test/a.proof.test.mjs')), 'the rejected test left the tree')
  assert.ok(fs.existsSync(path.join(dir, '.a5c/forge/prove/F1.parked/test/a.proof.test.mjs.parked')))
})

test('review: the ledger index records when and at which commit it was written, and the summary of a later run does not claim it', () => {
  const { dir, g } = repoWithBug('stamp')
  w(dir, 'test/add.proof.test.mjs', proofTest('add', 5, 'F1'))
  cli(dir, 'run', '--input', input(dir, { id: 'F1', finding, test: { file: 'test/add.proof.test.mjs', name: 'add works' }, cmd: cmd('test/add.proof.test.mjs'), score: 4 }), '--base', 'main')
  const idx = path.join(dir, '.a5c', 'forge', 'prove', 'record.input.json')
  fs.writeFileSync(idx, JSON.stringify({ findings: [{ id: 'F1', ...finding, path: 'prove' }] }))
  cli(dir, 'record', '--input', idx)
  const j = JSON.parse(fs.readFileSync(path.join(dir, '.a5c/forge/findings.json'), 'utf8'))
  assert.equal(j.head, g('rev-parse', 'HEAD'))
  assert.match(j.recordedAt, /^\d{4}-\d\d-\d\dT/)
  const later = new Date(Date.parse(j.recordedAt) + 60000).toISOString()
  assert.match(P.findingsLine(P.loadLedger(path.join(dir, '.a5c/forge'), { branch: 'feat/x', since: later })), /^Findings: not recorded in this run \(the ledger on disk was recorded /)
  assert.match(P.findingsLine(P.loadLedger(path.join(dir, '.a5c/forge'), { branch: 'feat/x', since: j.recordedAt })), /^Findings: 1 raised/)
})
