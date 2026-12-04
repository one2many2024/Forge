// The run summary's QA line (scripts/forge-summary.mjs), placed right after the Evidence line:
//   QA: not configured                     qa.enabled is not true in .a5c/forge.json
//   QA: ⚠️ skipped — <reason>              enabled, qa.result.json says skipped
//   QA: ⚠️ skipped — QA is enabled but did not run on this branch
//                                          enabled, the file is missing or from another branch
//   QA: <routes>×<viewports>, <n> findings [ (<k> refuted, <t> third-party)]
//
// @mutation-verified
//   Each mutation was applied by hand, this file run, then restored and re-run (10 pass).
//   - forge-summary.mjs: `L.push(qa)` removed (no QA line): all 10 tests failed.
//   - qaSummaryLine's skip reason replaced by a constant: "R4: the QA line is right after the
//     Evidence line when an evidence.result.json exists too" and "R4: enabled and skipped ..." failed.
//   - DID_NOT_RUN_HERE changed: "R4: enabled with no qa.result.json ..." and "R4: enabled with a
//     qa.result.json from another branch ..." failed.
//   - findings counted instead of failing findings: "R11: a ran result is ..." failed.
//   - the parenthesis always printed: "R11: a clean ran result is "QA: 1×2, 0 findings" ..." failed.
//   - Not caught alone: removing forge-summary.mjs's own qa.enabled guard left every test green,
//     because qaSummaryLine checks qa.enabled again. Two layers; each alone is not pinned here.
import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const SUMMARY = path.join(ROOT, 'scripts', 'forge-summary.mjs')
let tmp, repo, session

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-summary-qa-test-'))
  repo = path.join(tmp, 'repo')
  fs.mkdirSync(repo)
  const g = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' })
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't')
  fs.writeFileSync(path.join(repo, 'a.js'), '1\n'); g('add', '.'); g('commit', '-qm', 'init')
  g('checkout', '-qb', 'feat/x'); fs.writeFileSync(path.join(repo, 'a.js'), '2\n'); g('commit', '-qam', 'x')
  const now = new Date().toISOString()
  session = path.join(tmp, 'session.jsonl')
  fs.writeFileSync(session, [
    JSON.stringify({ type: 'assistant', timestamp: now, message: { usage: { output_tokens: 1200, input_tokens: 10 } } }),
    JSON.stringify({ type: 'user', timestamp: now, message: { content: '<task-notification><task-id>t1</task-id>Agent "review:code-reviewer" finished<usage><subagent_tokens>3400</subagent_tokens></usage></task-notification>' } }),
  ].join('\n') + '\n')
})
after(() => fs.rmSync(tmp, { recursive: true, force: true }))
beforeEach(() => fs.rmSync(path.join(repo, '.a5c'), { recursive: true, force: true }))

const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); fs.writeFileSync(path.join(repo, rel), typeof text === 'string' ? text : JSON.stringify(text)) }
const summary = (...extra) => execFileSync(process.execPath, [SUMMARY, '--session', session, '--cwd', repo, '--base', 'main', ...extra], { encoding: 'utf-8' })
const lines = (out) => out.split('\n')
const qaLine = (out) => lines(out).find((l) => l.startsWith('QA:'))
const enable = (enabled = true) => w('.a5c/forge.json', { qa: { enabled } })

const URL_ = 'https://myapp-1hlb29aad-acme.vercel.app'
const finding = (over = {}) => ({
  id: 'x-1', signature: `console-error|${URL_}|boom`, type: 'console-error', severity: 'MEDIUM',
  origin: URL_, thirdParty: false, message: 'boom', selector: null, screenshot: null, ...over,
})
const row = (route, viewport, findings = []) => ({ route, viewport, httpStatus: 200, screenshot: null, findings })
const result = (over = {}) => ({
  schema: 1, status: 'ran', reason: null, configured: true, branch: 'feat/x',
  testedSha: '0123456789abcdef0123456789abcdef01234567', url: URL_, origin: URL_, source: 'deployment',
  strictThirdParty: false, viewports: ['desktop', 'mobile'], routes: ['/', '/settings'],
  open: [], notCovered: [], rows: [], refutations: [], counts: { rows: 0, findings: 0, failing: 0, refuted: 0, thirdParty: 0, ignored: 0 }, ...over,
})
const writeResult = (r) => w('.a5c/forge/qa.result.json', r)

test('R4: without a qa config the line is "QA: not configured", right after the Evidence line', () => {
  const out = summary()
  assert.equal(qaLine(out), 'QA: not configured')
  const l = lines(out)
  const at = l.findIndex((x) => x.startsWith('Evidence:'))
  assert.ok(at >= 0, 'the Evidence line exists')
  assert.equal(l[at + 1], 'QA: not configured')
})

test('R4: "not configured" also holds for qa.enabled false and for a non-boolean enabled, whatever file is on disk', () => {
  writeResult(result({ status: 'skipped', reason: 'Playwright not installed in target repo' }))
  enable(false)
  assert.equal(qaLine(summary()), 'QA: not configured')
  w('.a5c/forge.json', { qa: { enabled: 'true' } })
  assert.equal(qaLine(summary()), 'QA: not configured')
})

test('R4: the QA line is right after the Evidence line when an evidence.result.json exists too', () => {
  enable()
  w('.a5c/forge/evidence.result.json', { counts: { pass: 1, fail: 0, open: 0, skipped: 0 }, ci: { ran: true }, drift: null })
  writeResult(result({ status: 'skipped', reason: 'URL never ready within 600s', rows: [] }))
  const l = lines(summary())
  const at = l.findIndex((x) => x.startsWith('Evidence:'))
  assert.equal(l[at], 'Evidence: 1✅ 0❌ 0⚠️ 0⏭')
  assert.equal(l[at + 1], 'QA: ⚠️ skipped — URL never ready within 600s')
})

test('R4: enabled and skipped is "QA: ⚠️ skipped — <reason>"', () => {
  enable()
  writeResult(result({ status: 'skipped', reason: 'preview is protected; set VERCEL_AUTOMATION_BYPASS_SECRET', rows: [], testedSha: null }))
  assert.equal(qaLine(summary()), 'QA: ⚠️ skipped — preview is protected; set VERCEL_AUTOMATION_BYPASS_SECRET')
})

test('R4: enabled with no qa.result.json is "QA: ⚠️ skipped — QA is enabled but did not run on this branch"', () => {
  enable()
  assert.equal(qaLine(summary()), 'QA: ⚠️ skipped — QA is enabled but did not run on this branch')
})

test('R4: enabled with a qa.result.json from another branch says the same, never a count', () => {
  enable()
  writeResult(result({ branch: 'feat/other', rows: [row('/', 'desktop')] }))
  assert.equal(qaLine(summary()), 'QA: ⚠️ skipped — QA is enabled but did not run on this branch')
})

test('R4: enabled with an unreadable qa.result.json is a skip line, not a crash', () => {
  enable()
  w('.a5c/forge/qa.result.json', '{not json')
  assert.match(qaLine(summary()), /^QA: ⚠️ skipped — /)
})

test('R11: a ran result is "QA: <routes>×<viewports>, <n> findings (<k> refuted, <t> third-party)"', () => {
  enable()
  const failing = finding({ id: 'settings-mobile-1' })
  const refuted = finding({ id: 'settings-desktop-1', message: 'dev toolbar', refuted: { reason: 'dev only', evidence: 'src/a.js:1', votes: '2/3' } })
  const third = finding({ id: 'root-mobile-1', origin: 'https://cdn.other.example', thirdParty: true, severity: 'LOW', message: 'blocked' })
  writeResult(result({
    rows: [row('/', 'desktop'), row('/', 'mobile', [third]), row('/settings', 'desktop', [refuted]), row('/settings', 'mobile', [failing])],
    counts: { rows: 4, findings: 3, failing: 1, refuted: 1, thirdParty: 1, ignored: 0 },
  }))
  assert.equal(qaLine(summary()), 'QA: 2×2, 1 findings (1 refuted, 1 third-party)')
})

test('R11: a clean ran result is "QA: 1×2, 0 findings" with no parenthesis', () => {
  enable()
  writeResult(result({ routes: ['/'], rows: [row('/', 'desktop'), row('/', 'mobile')] }))
  assert.equal(qaLine(summary()), 'QA: 1×2, 0 findings')
})

test('R11: n counts failing findings only: with strictThirdParty a third-party finding is counted', () => {
  enable()
  const third = finding({ origin: 'https://cdn.other.example', thirdParty: true, severity: 'LOW', message: 'blocked' })
  writeResult(result({ strictThirdParty: true, routes: ['/'], rows: [row('/', 'desktop', [third]), row('/', 'mobile')] }))
  assert.match(qaLine(summary()), /^QA: 1×2, 1 findings/)
})
