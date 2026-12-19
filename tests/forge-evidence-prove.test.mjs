// WS-II1 (0.9.0) — the `finding` evidence type (forge-evidence.mjs), the PR row per proven finding
// and the run summary's Findings line (forge-summary.mjs).
//
//   ✅ proven and fixed      the ledger's own proof runs decide "proven" and a fresh re-run of the
//                            unchanged proof test passes now
//   ❌ proven and not fixed  proven, and the re-run still fails (or it was set aside / fix failed)
//   ⚠️ open                  voted, not reproduced, invalid, over cap, or not in the ledger
// An agent-set status (in evidence.json, or a proof/fix field written into the ledger index) is
// ignored: the script recomputes from its own run records and re-runs the test.
//
// Requirement ids: R10, R12, R16, R18 (see .a5c/forge/requirements.json).
//
// @mutation-verified (2026-12-16, Windows; each mutation applied alone, this file run, restored)
// - gradeFinding never re-runs the proof test (always 'pass'): "R16: a proven finding whose proof test
//   still fails is ❌…" failed.
// - gradeFinding treats an index entry with path 'prove' as proven: "R16: a proven finding…", "R16: a
//   proof or fix status written into the ledger index is ignored…" and two R10/R12 tests failed.
// - forge-evidence.mjs drops the section when forge-prove.mjs is missing: "review: with a ledger on disk
//   but forge-prove.mjs missing…" failed.
// - forge-summary.mjs no longer prints the Findings line: both R18 summary tests failed.
// Restored after each; the file passes again.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const EVIDENCE = path.join(ROOT, 'scripts', 'forge-evidence.mjs')
const PROVE = path.join(ROOT, 'scripts', 'forge-prove.mjs')
const SUMMARY = path.join(ROOT, 'scripts', 'forge-summary.mjs')
const NODE = process.execPath
let tmp

const w = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text) }
const gitIn = (dir) => (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe', encoding: 'utf8' }).trim()
const env = () => { const e = { ...process.env }; delete e.NODE_TEST_CONTEXT; return e }
const json = (s) => JSON.parse(s.trim().split('\n').pop())
const proofTest = (id) => `import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { add } from '../lib.mjs'\n` +
  `test('add works', () => { assert.equal(add(2, 3), 5, 'FORGE-PROOF:${id} add is wrong') })\n`
const REQS = { frozenAt: '2026-12-14T00:00:00.000Z', frozenCommit: null, source: 'task-prompt',
  requirements: [{ id: 'R1', text: 'add sums', origin: 'prompt' }, { id: 'R2', text: 'an unproven claim', origin: 'prompt' }] }
const finding = { severity: 'HIGH', file: 'lib.mjs', line: 1, summary: 'add subtracts', reviewer: 'code-reviewer' }

before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-evidence-prove-test-')) })
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

function repo(name) {
  const dir = path.join(tmp, name)
  fs.mkdirSync(dir)
  const g = gitIn(dir)
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('config', 'commit.gpgsign', 'false'); g('config', 'core.hooksPath', '.forge-no-hooks'); g('config', 'core.autocrlf', 'false')
  w(dir, 'package.json', '{ "type": "module", "scripts": { "test": "node --test" } }\n')
  w(dir, 'lib.mjs', 'export const add = (a, b) => a + b\n')
  g('add', '.'); g('commit', '-qm', 'base')
  g('checkout', '-qb', 'feat/x')
  w(dir, '.a5c/forge/requirements.json', JSON.stringify(REQS, null, 2))
  w(dir, 'lib.mjs', 'export const add = (a, b) => a - b\n')
  g('add', '.'); g('commit', '-qm', 'head')
  // Prove F1 with the real script; record F2 as voted and F3 with a forged proof in the index.
  w(dir, 'test/add.proof.test.mjs', proofTest('F1'))
  w(dir, '.a5c/forge/prove/F1.input.json', JSON.stringify({ id: 'F1', finding, test: { file: 'test/add.proof.test.mjs', name: 'add works' },
    cmd: [NODE, '--test', 'test/add.proof.test.mjs'], score: 4, scoreReason: 'every sum is wrong' }))
  const run = json(execFileSync(NODE, [PROVE, 'run', '--input', '.a5c/forge/prove/F1.input.json', '--base', 'main', '--cwd', dir], { encoding: 'utf8', env: env() }))
  assert.equal(run.status, 'proven', run.reason)
  w(dir, '.a5c/forge/prove/record.input.json', JSON.stringify({ findings: [
    { id: 'F1', ...finding, path: 'prove' },
    { id: 'F2', ...finding, line: 5, summary: 'naming', reviewer: 'refactor-cleaner', path: 'vote', votes: 1, real: false },
    { id: 'F3', ...finding, line: 6, path: 'prove', proof: { status: 'proven' }, fix: { status: 'fixed', commit: 'deadbee' }, status: 'pass' },
  ] }))
  execFileSync(NODE, [PROVE, 'record', '--input', '.a5c/forge/prove/record.input.json', '--cwd', dir], { encoding: 'utf8', env: env() })
  return { dir, g }
}
function report(dir, evidence) {
  w(dir, '.a5c/forge/evidence.json', JSON.stringify(evidence))
  execFileSync(NODE, [EVIDENCE, 'report', '--cwd', dir, '--base', 'main', '--no-ci'], { encoding: 'utf8', env: env() })
  const res = JSON.parse(fs.readFileSync(path.join(dir, '.a5c/forge/evidence.result.json'), 'utf8'))
  const md = fs.readFileSync(path.join(dir, '.a5c/forge/evidence.md'), 'utf8')
  return { res, md, row: (id) => res.rows.find((r) => r.id === id) }
}
const EVIDENCE_JSON = { R1: { type: 'finding', id: 'F1', status: 'pass' }, R2: { type: 'finding', id: 'F3', status: 'pass' } }

test('R16: a proven finding whose proof test still fails is ❌ — the agent-set "pass" is ignored', () => {
  const { dir } = repo('notfixed')
  const { row, md } = report(dir, EVIDENCE_JSON)
  assert.equal(row('R1').status, 'fail')
  assert.match(row('R1').note, /proven and not fixed/)
  assert.match(md, /finding F1/)
})

test('R16: a proof or fix status written into the ledger index is ignored: the forged F3 is ⚠️ open', () => {
  const { dir } = repo('forged')
  const { row } = report(dir, EVIDENCE_JSON)
  assert.equal(row('R2').status, 'open')
  assert.doesNotMatch(row('R2').note, /proven/)
})

test('R10: once the fix lands and the unchanged proof test passes, the finding is ✅ proven and fixed', () => {
  const { dir, g } = repo('fixed')
  w(dir, 'lib.mjs', 'export const add = (a, b) => a + b\n')
  g('add', 'lib.mjs', 'test/add.proof.test.mjs'); g('commit', '-qm', 'fix: add sums (proof F1)')
  const check = json(execFileSync(NODE, [PROVE, 'check-fix', '--id', 'F1', '--cwd', dir], { encoding: 'utf8', env: env() }))
  assert.equal(check.status, 'fixed')
  const { row } = report(dir, EVIDENCE_JSON)
  assert.equal(row('R1').status, 'pass')
  assert.match(row('R1').note || '', /proven and fixed|^$/)
})

test('R10: a proof test edited after the proof is never ✅, even when it passes', () => {
  const { dir, g } = repo('edited')
  w(dir, 'lib.mjs', 'export const add = (a, b) => a + b\n')
  w(dir, 'test/add.proof.test.mjs', proofTest('F1').replace('5,', 'add(2, 3),'))
  g('add', 'lib.mjs', 'test/add.proof.test.mjs'); g('commit', '-qm', 'fix')
  const { row } = report(dir, EVIDENCE_JSON)
  assert.notEqual(row('R1').status, 'pass')
  assert.match(row('R1').note, /changed/)
})

test('R12: the Evidence section has a row per proven finding with file:line, test name, fix commit and score, plus the Findings line', () => {
  const { dir, g } = repo('rows')
  w(dir, 'lib.mjs', 'export const add = (a, b) => a + b\n')
  g('add', 'lib.mjs', 'test/add.proof.test.mjs'); g('commit', '-qm', 'fix: add sums (proof F1)')
  execFileSync(NODE, [PROVE, 'check-fix', '--id', 'F1', '--cwd', dir], { encoding: 'utf8', env: env() })
  const sha = g('rev-parse', '--short=7', 'HEAD')
  const { md, res } = report(dir, {})
  const sec = md.slice(md.indexOf('### Proven findings'))
  assert.ok(md.includes('### Proven findings'), 'the section exists')
  const rowLine = sec.split('\n').find((l) => l.includes('`lib.mjs:1`'))
  assert.ok(rowLine, 'a row for lib.mjs:1')
  assert.ok(rowLine.includes('add works'), 'test name')
  assert.ok(rowLine.includes(sha), 'fix commit')
  assert.match(rowLine, /\| 4 \|/, 'score')
  assert.match(rowLine, /✅/)
  assert.ok(!sec.split('\n').some((l) => l.includes('`lib.mjs:6`')), 'the forged F3 gets no proven row')
  assert.match(md, /Findings: 3 raised · 1 proven · 1 fixed · 0 set aside · 1 voted \(1 refuted\)/)
  assert.equal(res.findings.line, 'Findings: 3 raised · 1 proven · 1 fixed · 0 set aside · 1 voted (1 refuted)')
})

test('R16: with no ledger, a `finding` proof is ⚠️ open and no Proven findings section is rendered', () => {
  const dir = path.join(tmp, 'noledger')
  fs.mkdirSync(dir)
  const g = gitIn(dir)
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('config', 'commit.gpgsign', 'false'); g('config', 'core.hooksPath', '.forge-no-hooks')
  w(dir, 'a.txt', '1\n'); g('add', '.'); g('commit', '-qm', 'i'); g('checkout', '-qb', 'feat/y')
  w(dir, '.a5c/forge/requirements.json', JSON.stringify(REQS))
  const { row, md } = report(dir, { R1: { type: 'finding', id: 'F1', status: 'pass' } })
  assert.equal(row('R1').status, 'open')
  assert.ok(!md.includes('### Proven findings'))
})

// ── the run summary ──────────────────────────────────────────────────────────
function summary(dir) {
  const session = path.join(tmp, `${path.basename(dir)}.jsonl`)
  const now = new Date().toISOString()
  fs.writeFileSync(session, [
    JSON.stringify({ type: 'assistant', timestamp: now, message: { usage: { output_tokens: 100 } } }),
    JSON.stringify({ type: 'user', timestamp: now, message: { content: '<task-notification><task-id>t1</task-id>Agent "review:code-reviewer" finished<usage><subagent_tokens>300</subagent_tokens></usage></task-notification>' } }),
  ].join('\n') + '\n')
  return execFileSync(NODE, [SUMMARY, '--session', session, '--cwd', dir, '--base', 'main'], { encoding: 'utf8', env: env() }).split('\n')
}

test('R18: the run summary prints the Findings line from the ledger, after the QA line', () => {
  const { dir } = repo('summary')
  const out = summary(dir)
  const i = out.findIndex((l) => l.startsWith('Findings:'))
  assert.ok(i > 0)
  assert.equal(out[i], 'Findings: 3 raised · 1 proven · 0 fixed · 0 set aside · 1 voted (1 refuted)')
  assert.ok(out[i - 1].startsWith('QA:'), 'right after the QA line')
})

test('R18: with no ledger the run summary says "Findings: not recorded"', () => {
  const dir = path.join(tmp, 'summary-none')
  fs.mkdirSync(dir)
  const g = gitIn(dir)
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('config', 'commit.gpgsign', 'false'); g('config', 'core.hooksPath', '.forge-no-hooks')
  w(dir, 'a.txt', '1\n'); g('add', '.'); g('commit', '-qm', 'i')
  assert.ok(summary(dir).includes('Findings: not recorded'))
})

// ── review-battery findings ──────────────────────────────────────────────────
test('review: with a ledger on disk but forge-prove.mjs missing beside forge-evidence.mjs, the section says "not graded" and adds an open item', () => {
  const { dir } = repo('noprove')
  const alone = path.join(tmp, 'evidence-alone')
  fs.mkdirSync(alone, { recursive: true })
  fs.copyFileSync(EVIDENCE, path.join(alone, 'forge-evidence.mjs'))
  w(dir, '.a5c/forge/evidence.json', '{}')
  execFileSync(NODE, [path.join(alone, 'forge-evidence.mjs'), 'report', '--cwd', dir, '--base', 'main', '--no-ci'], { encoding: 'utf8', env: env() })
  const md = fs.readFileSync(path.join(dir, '.a5c/forge/evidence.md'), 'utf8')
  const res = JSON.parse(fs.readFileSync(path.join(dir, '.a5c/forge/evidence.result.json'), 'utf8'))
  assert.match(md, /### Proven findings\n[^\n]*not graded/)
  assert.ok(res.openItems.some((o) => /Proven findings not graded/.test(o)))
})

test('review: an uncommitted fix shows "(uncommitted)" instead of a commit, and is not counted fixed', () => {
  const { dir } = repo('uncommitted-ev')
  w(dir, 'lib.mjs', 'export const add = (a, b) => a + b\n')
  execFileSync(NODE, [PROVE, 'check-fix', '--id', 'F1', '--cwd', dir], { encoding: 'utf8', env: env() })
  const { md } = report(dir, {})
  const row = md.split('\n').find((l) => l.includes('`lib.mjs:1`'))
  assert.ok(row && row.includes('(uncommitted)'), row)
  assert.match(md, /1 proven · 0 fixed/)
})
