// Evidence type `qa` in scripts/forge-evidence.mjs, plus the SKIPPED.md open-item helper
// (`forge-qa.mjs open-items`). forge-evidence.mjs runs on import and exports nothing, so every
// case spawns it on a throwaway git repo, like tests/forge-evidence.test.mjs.
//
// The contract under test (qa.result.json from forge-qa-findings.mjs):
//   proof { type:'qa', route, viewport } is graded from .a5c/forge/qa.result.json by the SCRIPT:
//   pass | pass · n refuted | fail | open. An agent-written status is discarded, and the repo's
//   own verify:acceptance report never replaces a qa row. A screenshot a row cites must be a
//   committed file under docs/pr/<branch-slug>/qa/ (git cat-file -e HEAD:<path>).
//
// @mutation-verified
//   Each mutation was applied by hand, this file run, then restored and re-run (31 pass).
//   - forge-evidence.mjs: the qa branch skipped when the repo verifier has a map (the verifier
//     overrides qa rows): "R6: the repo verifier (verify:acceptance) never replaces a qa status" failed.
//   - forge-evidence.mjs render: refuted passes rendered as plain "✅ pass": "R11: every remaining
//     finding refuted renders ..." and "R11: two refuted findings are counted ..." failed.
//   - qaPrItems returned [] instead of the skip line (the skip open item dropped): the four R4
//     tests "QA enabled and skipped puts ...", "with a gaps.md present ...", "the skip line
//     replaces Nothing ..." and "QA enabled but qa.result.json missing, or from another branch ..." failed.
//   - loadQa graded a skipped result as ran: "R4: skipped QA is ⚠️ open ..." and the three skip
//     open-item tests above failed.
//   - The screenshot check removed (noShot never opens): the three R6 screenshot tests failed.
//   - isFindingFailing ignored refuted: "R11: every remaining finding refuted ...", "R11: two
//     refuted findings ..." and "R11: one unrefuted finding next to a refuted one ..." failed.
//   - strictThirdParty forced false: "R11: strictThirdParty makes the same third-party finding fail" failed.
//   - The branch check removed: "R4: a qa.result.json from another branch ..." and "R4: QA enabled
//     but qa.result.json missing, or from another branch ..." failed.
//   - refutedQaLines returned []: "R11: pr-body.md lists each refuted finding ..." failed.
//   - addOpenItem's duplicate check removed: "R4: forge-qa.mjs open-items adds one ... idempotently" failed.
//   - open[] dropped from qaPrItems: "R4: open[] and notCovered[] entries of a ran result ..." failed.
//   - The row lookup took rows[0]: "R4: no row for the route × viewport ..." failed.
//   - The proof route/viewport check removed: "R4: a qa proof without route or viewport ..." failed.
//   - open-items wrote for any status: "R4: forge-qa.mjs open-items adds nothing for a ran result" failed.
//   - The MISSING note changed: "R4: a missing qa.result.json is ⚠️ open ..." failed.
//   - The "preview: <source>" strength dropped: "R6: a clean row with a committed screenshot ..." failed.
//   - forge-evidence.mjs took the agent's status for qa rows: "R6: an agent-written status on a
//     qa proof is ignored, in both directions" failed.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const EVIDENCE = path.join(ROOT, 'scripts', 'forge-evidence.mjs')
const QA_CLI = path.join(ROOT, 'scripts', 'forge-qa.mjs')
const NODE = process.execPath

const SHA = '0123456789abcdef0123456789abcdef01234567'
const URL_ = 'https://myapp-1hlb29aad-acme.vercel.app'
const SLUG_DIR = 'docs/pr/feat-x/qa'
const SHOT = `${SLUG_DIR}/settings-mobile.png`
const UNCOMMITTED_SHOT = `${SLUG_DIR}/uncommitted-mobile.png`
const OTHER_SLUG_SHOT = 'docs/pr/other-branch/qa/settings-mobile.png'
const NESTED_SHOT = `${SLUG_DIR}/sub/settings-mobile.png`
const QA_PROOF = { type: 'qa', route: '/settings', viewport: 'mobile' }
const NODE_OK = { type: 'command', run: [NODE, '-e', '1'] }

let tmp, repo
const w = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text) }
const gitIn = (dir) => (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe', encoding: 'utf8' })

const REQS = {
  frozenAt: '2026-11-01T00:00:00.000Z', frozenCommit: null, source: 'task-prompt',
  requirements: [
    { id: 'R1', text: 'settings page works on mobile', origin: 'prompt' },
    { id: 'R2', text: 'a plain command requirement', origin: 'prompt' },
  ],
}

function makeRepo(dir, { packageJson } = {}) {
  fs.mkdirSync(dir, { recursive: true })
  const g = gitIn(dir)
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('config', 'core.autocrlf', 'false')
  w(dir, 'package.json', JSON.stringify(packageJson ?? { type: 'module', scripts: { test: 'node --test' } }, null, 2))
  w(dir, 'src/a.js', 'export const a = 1\n')
  g('add', '.'); g('commit', '-qm', 'init')
  g('checkout', '-qb', 'feat/x')
  w(dir, '.a5c/forge/requirements.json', JSON.stringify(REQS, null, 2))
  w(dir, SHOT, 'png-bytes')
  w(dir, OTHER_SLUG_SHOT, 'png-bytes')
  w(dir, NESTED_SHOT, 'png-bytes')
  g('add', '.'); g('commit', '-qm', 'test: qa fixtures')
  w(dir, UNCOMMITTED_SHOT, 'png-bytes') // on disk, never committed
}

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-evidence-qa-test-'))
  repo = path.join(tmp, 'repo')
  makeRepo(repo)
})
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

// ── fixtures for qa.result.json ──────────────────────────────────────────────
const finding = (over = {}) => ({
  id: 'settings-mobile-1', signature: `console-error|${URL_}|TypeError: x is undefined`,
  type: 'console-error', severity: 'MEDIUM', origin: URL_, thirdParty: false,
  message: 'TypeError: x is undefined', selector: null, screenshot: SHOT, ...over,
})
const REFUTED = { reason: 'hydration warning from the dev toolbar', evidence: 'src/app/settings/page.tsx:12', votes: '2/3' }
const qaRow = (over = {}) => ({ route: '/settings', viewport: 'mobile', httpStatus: 200, screenshot: SHOT, findings: [], ...over })
const qaResult = (over = {}) => ({
  schema: 1, status: 'ran', reason: null, configured: true, branch: 'feat/x', testedSha: SHA, sha: SHA,
  url: URL_, origin: URL_, source: 'deployment', generatedAt: '2026-12-04T19:00:00.000Z',
  strictThirdParty: false, viewports: ['desktop', 'mobile'], routes: ['/settings'],
  open: [], notCovered: [], screenshotsDir: SLUG_DIR, rows: [qaRow()], refutations: [],
  counts: { rows: 1, findings: 0, failing: 0, refuted: 0, thirdParty: 0, ignored: 0 }, ...over,
})
const skippedResult = (reason) => qaResult({ status: 'skipped', reason, rows: [], testedSha: null, url: null, origin: null, source: null, routes: [] })

// Writes the scenario's files, runs `forge-evidence report`, returns what it produced.
// `result: null` removes qa.result.json; `enabled: undefined` removes .a5c/forge.json.
function grade({ dir = repo, result, proof = QA_PROOF, enabled, gaps, corrupt = false } = {}) {
  const rm = (rel) => fs.rmSync(path.join(dir, rel), { force: true })
  for (const f of ['evidence.result.json', 'evidence.md', 'pr-body.md', 'gaps.md', 'qa.result.json']) rm(`.a5c/forge/${f}`)
  rm('.a5c/forge.json')
  if (result) w(dir, '.a5c/forge/qa.result.json', corrupt ? '{not json' : JSON.stringify(result, null, 2))
  if (enabled !== undefined) w(dir, '.a5c/forge.json', JSON.stringify({ qa: { enabled } }))
  if (gaps) w(dir, '.a5c/forge/gaps.md', gaps)
  w(dir, '.a5c/forge/evidence.json', JSON.stringify({ R1: proof, R2: NODE_OK }))
  execFileSync(NODE, [EVIDENCE, 'report', '--cwd', dir, '--base', 'main', '--no-ci'], { encoding: 'utf8' })
  const read = (f) => fs.readFileSync(path.join(dir, '.a5c/forge', f), 'utf8')
  const res = JSON.parse(read('evidence.result.json'))
  const md = read('evidence.md')
  const body = read('pr-body.md')
  const mdLine = (id) => md.split('\n').find((l) => l.startsWith(`| ${id} |`)) ?? ''
  return { res, md, body, row: (id) => res.rows.find((r) => r.id === id), mdLine }
}

const section = (text, heading) => {
  const i = text.indexOf(heading)
  if (i < 0) return ''
  const rest = text.slice(i + heading.length)
  const j = rest.search(/\n### /)
  return j < 0 ? rest : rest.slice(0, j)
}

// ── R6 / R11: grading ────────────────────────────────────────────────────────
test('R6: a clean row with a committed screenshot is ✅ pass, with its proof, screenshot link and strength', () => {
  const { row, mdLine } = grade({ result: qaResult() })
  assert.equal(row('R1').status, 'pass')
  assert.deepEqual(row('R1').strength, ['qa', 'preview: deployment'])
  const line = mdLine('R1')
  assert.ok(line.includes('QA `/settings` × mobile'), line)
  assert.ok(line.includes(`[screenshot](${SHOT})`), line)
  assert.match(line, /qa · preview: deployment \| ✅ pass \|$/, 'a plain pass has no refuted suffix')
})

test('R11: every remaining finding refuted renders "✅ pass · 1 refuted: <reason>", never a plain pass', () => {
  const { row, mdLine } = grade({ result: qaResult({ rows: [qaRow({ findings: [finding({ refuted: REFUTED })] })] }) })
  assert.equal(row('R1').status, 'pass')
  const line = mdLine('R1')
  assert.ok(line.includes(`✅ pass · 1 refuted: ${REFUTED.reason}`), line)
  assert.doesNotMatch(line, /✅ pass \|\s*$/)
})

test('R11: two refuted findings are counted and both reasons are listed', () => {
  const second = finding({ id: 'settings-mobile-2', message: 'Failed to load /x.js', type: 'request-failed', refuted: { ...REFUTED, reason: 'asset served only on prod' } })
  const { mdLine } = grade({ result: qaResult({ rows: [qaRow({ findings: [finding({ refuted: REFUTED }), second] })] }) })
  const line = mdLine('R1')
  assert.ok(line.includes(`✅ pass · 2 refuted: ${REFUTED.reason}; asset served only on prod`), line)
})

test('R11: an unrefuted finding is ❌ fail with the count, its type and its message', () => {
  const { row, mdLine } = grade({ result: qaResult({ rows: [qaRow({ findings: [finding()] })] }) })
  assert.equal(row('R1').status, 'fail')
  assert.match(row('R1').note, /1 finding\(s\): console-error TypeError: x is undefined/)
  assert.match(mdLine('R1'), /❌ fail: 1 finding\(s\): console-error TypeError: x is undefined/)
})

test('R11: one unrefuted finding next to a refuted one still fails, counting only the unrefuted', () => {
  const second = finding({ id: 'settings-mobile-2', message: 'other error', refuted: REFUTED })
  const { row } = grade({ result: qaResult({ rows: [qaRow({ findings: [finding(), second] })] }) })
  assert.equal(row('R1').status, 'fail')
  assert.match(row('R1').note, /^1 finding\(s\)/)
})

test('R11: a third-party finding alone does not fail the row (non-strict) and is not counted as refuted', () => {
  const tp = finding({ origin: 'https://cdn.other.example', thirdParty: true, severity: 'LOW', message: 'script blocked' })
  const { row, mdLine } = grade({ result: qaResult({ rows: [qaRow({ findings: [tp] })] }) })
  assert.equal(row('R1').status, 'pass')
  assert.doesNotMatch(mdLine('R1'), /refuted/)
})

test('R11: strictThirdParty makes the same third-party finding fail the row', () => {
  const tp = finding({ origin: 'https://cdn.other.example', thirdParty: true, severity: 'LOW', message: 'script blocked' })
  const { row } = grade({ result: qaResult({ strictThirdParty: true, rows: [qaRow({ findings: [tp] })] }) })
  assert.equal(row('R1').status, 'fail')
  assert.match(row('R1').note, /script blocked/)
})

test('R4: skipped QA is ⚠️ open with the reason, never a pass, whatever rows the file carries', () => {
  const reason = 'preview is protected; set VERCEL_AUTOMATION_BYPASS_SECRET'
  const { res, row, mdLine } = grade({ result: skippedResult(reason) })
  assert.equal(row('R1').status, 'open')
  assert.equal(row('R1').note, `QA skipped — ${reason}`)
  assert.match(mdLine('R1'), /⚠️ open: QA skipped — preview is protected/)
  assert.equal(res.counts.pass, 1, 'only the plain command row passes')
  // A skip that (wrongly) still carries a clean row must not read as a pass.
  const sneaky = { ...skippedResult(reason), rows: [qaRow()] }
  assert.equal(grade({ result: sneaky }).row('R1').status, 'open')
})

test('R4: a missing qa.result.json is ⚠️ open: "QA did not run (qa.result.json missing)"', () => {
  const { row } = grade({ result: null })
  assert.equal(row('R1').status, 'open')
  assert.equal(row('R1').note, 'QA did not run (qa.result.json missing)')
})

test('R4: an unreadable qa.result.json is ⚠️ open, not a crash and not a pass', () => {
  const { row } = grade({ result: qaResult(), corrupt: true })
  assert.equal(row('R1').status, 'open')
  assert.match(row('R1').note, /QA did not run/)
})

test('R4: a qa.result.json from another branch is ⚠️ open: "qa.result.json is from branch <b>"', () => {
  const { row } = grade({ result: qaResult({ branch: 'feat/other' }) })
  assert.equal(row('R1').status, 'open')
  assert.equal(row('R1').note, 'qa.result.json is from branch feat/other')
})

test('R4: no row for the route × viewport is ⚠️ open: "no QA row for /settings × mobile"', () => {
  const { row } = grade({ result: qaResult({ rows: [qaRow({ route: '/', viewport: 'desktop' })] }) })
  assert.equal(row('R1').status, 'open')
  assert.equal(row('R1').note, 'no QA row for /settings × mobile')
})

test('R4: a qa proof without route or viewport is ⚠️ open: "qa proof needs route and viewport"', () => {
  assert.equal(grade({ result: qaResult(), proof: { type: 'qa', route: '/settings' } }).row('R1').note, 'qa proof needs route and viewport')
  assert.equal(grade({ result: qaResult(), proof: { type: 'qa', viewport: 'mobile' } }).row('R1').status, 'open')
})

// ── R6: committed screenshots ────────────────────────────────────────────────
const SHOT_NOTE = /screenshot not committed under docs\/pr\/.*\/qa\//

test('R6: a screenshot that exists on disk but is not committed is ⚠️ open', () => {
  const { row } = grade({ result: qaResult({ rows: [qaRow({ screenshot: UNCOMMITTED_SHOT })] }) })
  assert.equal(row('R1').status, 'open')
  assert.match(row('R1').note, SHOT_NOTE)
})

test('R6: a row without a screenshot (null) is ⚠️ open', () => {
  const { row } = grade({ result: qaResult({ rows: [qaRow({ screenshot: null })] }) })
  assert.equal(row('R1').status, 'open')
  assert.match(row('R1').note, SHOT_NOTE)
})

test('R6: a committed screenshot outside docs/pr/<branch-slug>/qa/ is ⚠️ open (another slug, a sub-folder, a non-png)', () => {
  for (const screenshot of [OTHER_SLUG_SHOT, NESTED_SHOT, `${SLUG_DIR}/settings-mobile.jpg`, 'src/a.js', `../${SHOT}`]) {
    const { row } = grade({ result: qaResult({ rows: [qaRow({ screenshot })] }) })
    assert.equal(row('R1').status, 'open', screenshot)
    assert.match(row('R1').note, SHOT_NOTE, screenshot)
  }
})

test('R6: a finding fails the row even when its screenshot is missing (failing is checked first)', () => {
  const { row } = grade({ result: qaResult({ rows: [qaRow({ screenshot: null, findings: [finding({ screenshot: null })] })] }) })
  assert.equal(row('R1').status, 'fail')
})

test('R6: an agent-written status on a qa proof is ignored, in both directions', () => {
  const lies = { ...QA_PROOF, status: 'pass', passed: true, result: 'pass' }
  const failing = qaResult({ rows: [qaRow({ findings: [finding()] })] })
  assert.equal(grade({ result: failing, proof: lies }).row('R1').status, 'fail', 'the agent said pass; the findings say fail')
  assert.equal(grade({ result: skippedResult('Playwright not installed in target repo'), proof: lies }).row('R1').status, 'open')
  const honest = { ...QA_PROOF, status: 'fail', passed: false, result: 'fail' }
  assert.equal(grade({ result: qaResult(), proof: honest }).row('R1').status, 'pass', 'the agent said fail; the clean row says pass')
})

test('R6: the repo verifier (verify:acceptance) never replaces a qa status', () => {
  const vrepo = path.join(tmp, 'vrepo')
  makeRepo(vrepo, { packageJson: { type: 'module', scripts: { 'verify:acceptance': 'node verify.mjs' } } })
  const verifier = (report) => w(vrepo, 'verify.mjs', `console.log(${JSON.stringify(JSON.stringify(report))})\n`)
  // The verifier says fail/fail; the clean qa row must still pass, the command row takes the verifier's word.
  verifier({ R1: 'fail', R2: 'fail' })
  const clean = grade({ dir: vrepo, result: qaResult() })
  assert.equal(clean.row('R2').status, 'fail', 'the override is active for non-qa proofs')
  assert.equal(clean.row('R1').status, 'pass', 'the qa row is computed from qa.result.json')
  // The verifier says pass; a failing qa row must still fail.
  verifier({ R1: 'pass', R2: 'pass' })
  const dirty = grade({ dir: vrepo, result: qaResult({ rows: [qaRow({ findings: [finding()] })] }) })
  assert.equal(dirty.row('R1').status, 'fail')
  assert.match(dirty.row('R1').note, /TypeError: x is undefined/)
})

// ── R11: the PR body's Refuted QA findings list ──────────────────────────────
test('R11: pr-body.md lists each refuted finding with reason, evidence and votes, after "Not covered"', () => {
  const { body } = grade({ enabled: true, result: qaResult({ rows: [qaRow({ findings: [finding({ refuted: REFUTED })] })] }) })
  const list = section(body, '### Refuted QA findings')
  assert.ok(list, 'the section exists')
  assert.ok(list.includes(`- /settings × mobile — console-error (${URL_}) "TypeError: x is undefined" — refuted: ${REFUTED.reason} · evidence: ${REFUTED.evidence} · votes 2/3`), list)
  assert.ok(body.indexOf('### Refuted QA findings') > body.indexOf('### Not covered by this PR'), 'placed after Not covered')
})

test('R11: no Refuted QA findings section when nothing is refuted', () => {
  const clean = grade({ enabled: true, result: qaResult() })
  assert.ok(!clean.body.includes('Refuted QA findings'))
  const failing = grade({ enabled: true, result: qaResult({ rows: [qaRow({ findings: [finding()] })] }) })
  assert.ok(!failing.body.includes('Refuted QA findings'))
})

// ── R4: open items and "Not covered by this PR" ──────────────────────────────
const SKIP_REASON = 'URL never ready within 600s'
const skipLine = `Preview QA ⚠️ skipped — ${SKIP_REASON}`

test('R4: QA enabled and skipped puts "Preview QA ⚠️ skipped — <reason>" in Open items and in Not covered by this PR', () => {
  const { res, md } = grade({ enabled: true, result: skippedResult(SKIP_REASON) })
  assert.ok(res.openItems.includes(skipLine), JSON.stringify(res.openItems))
  assert.ok(section(md, '### Open items').includes(`- [ ] ${skipLine}`))
  assert.ok(section(md, '### Not covered by this PR').includes(skipLine))
})

test('R4: with a gaps.md present the skip line is appended after its content, not instead of it', () => {
  const { md } = grade({ enabled: true, result: skippedResult(SKIP_REASON), gaps: '- G1 — rtl layout is untested\n' })
  const covered = section(md, '### Not covered by this PR')
  assert.ok(covered.includes('- G1 — rtl layout is untested'))
  assert.ok(covered.includes(skipLine))
  assert.ok(covered.indexOf(skipLine) > covered.indexOf('G1'))
})

test('R4: the skip line replaces "Nothing: ..." when it would be the only content of Not covered', () => {
  // R1 and R2 both have passing non-qa proofs, so without QA the section would say "Nothing".
  const { md } = grade({ enabled: true, result: skippedResult(SKIP_REASON), proof: NODE_OK })
  const covered = section(md, '### Not covered by this PR')
  assert.ok(covered.includes(skipLine))
  assert.doesNotMatch(covered, /Nothing:/)
})

test('R4: QA enabled but qa.result.json missing, or from another branch, is also a Preview QA ⚠️ skipped item', () => {
  for (const result of [null, qaResult({ branch: 'feat/other' })]) {
    const { res, md } = grade({ enabled: true, result, proof: NODE_OK })
    assert.ok(res.openItems.some((o) => /^Preview QA ⚠️ skipped — /.test(o)), JSON.stringify(res.openItems))
    assert.match(section(md, '### Not covered by this PR'), /Preview QA ⚠️ skipped — /)
  }
})

test('R4: "not configured" adds nothing: no forge.json, qa.enabled false, a stale skipped file or none', () => {
  for (const [enabled, result] of [[undefined, null], [undefined, skippedResult(SKIP_REASON)], [false, skippedResult(SKIP_REASON)], [false, qaResult()]]) {
    const { res, md, body } = grade({ enabled, result, proof: NODE_OK })
    assert.ok(!md.includes('Preview QA'), `enabled=${enabled}`)
    assert.ok(!body.includes('Preview QA'))
    assert.ok(!res.openItems.some((o) => o.includes('Preview QA')))
    assert.match(section(md, '### Not covered by this PR'), /Nothing:/)
  }
})

test('R4: open[] and notCovered[] entries of a ran result appear in Open items and Not covered by this PR', () => {
  const openEntry = 'dynamic route /users/[id] not visited (app/users/[id]/page.tsx)'
  const { res, md } = grade({ enabled: true, proof: NODE_OK, result: qaResult({ open: [openEntry], notCovered: ['components/Nav.tsx'] }) })
  const covered = section(md, '### Not covered by this PR')
  for (const line of [openEntry, 'Not covered by preview QA: components/Nav.tsx']) {
    assert.ok(res.openItems.includes(line), line)
    assert.ok(covered.includes(line), line)
  }
  assert.ok(!res.openItems.some((o) => o.startsWith('Preview QA ⚠️ skipped')), 'a ran result is not a skip')
})

test('R4: open[] and notCovered[] are ignored when QA is not enabled', () => {
  const { md } = grade({ enabled: false, proof: NODE_OK, result: qaResult({ open: ['dynamic route /x/[id] not visited (app/x/[id]/page.tsx)'], notCovered: ['components/Nav.tsx'] }) })
  assert.ok(!md.includes('components/Nav.tsx'))
})

// ── R4: forge-qa.mjs open-items writes SKIPPED.md, only for a skip ───────────
const SKIPPED_BASE = '# Skipped\n\n| Suite | Reason |\n|---|---|\n| Playwright | does not exist in this repo |\n'
function openItems(dir, result) {
  if (result) w(dir, '.a5c/forge/qa.result.json', JSON.stringify(result))
  const out = execFileSync(NODE, [QA_CLI, 'open-items', '--cwd', dir], { encoding: 'utf8' })
  return { out, json: JSON.parse(out.trim().split('\n').pop()), text: fs.readFileSync(path.join(dir, 'SKIPPED.md'), 'utf8') }
}

test('R4: forge-qa.mjs open-items adds one "- [ ]" line under "## Open items" for a skip, idempotently', () => {
  const dir = path.join(tmp, 'open-items-skip')
  fs.mkdirSync(dir, { recursive: true })
  w(dir, 'SKIPPED.md', SKIPPED_BASE)
  const reason = 'preview is protected; set VERCEL_AUTOMATION_BYPASS_SECRET'
  const line = `- [ ] Preview QA ⚠️ skipped — ${reason} (0123456)`
  const first = openItems(dir, skippedResult(reason))
  assert.equal(first.json.added.length, 1)
  assert.ok(first.json.added[0].includes(`Preview QA ⚠️ skipped — ${reason} (0123456)`), first.json.added[0])
  assert.ok(first.text.includes(SKIPPED_BASE.trim()), 'the existing content is kept')
  const lines = first.text.split('\n')
  const at = lines.indexOf('## Open items')
  assert.ok(at >= 0, 'the section is created')
  assert.ok(lines.indexOf(line) > at, 'the line sits under the heading')
  const second = openItems(dir)
  assert.deepEqual(second.json.added, [], 'an identical line is not re-added')
  assert.equal(second.text.split('\n').filter((l) => l === line).length, 1)
})

test('R4: forge-qa.mjs open-items keeps an existing "## Open items" section and its items', () => {
  const dir = path.join(tmp, 'open-items-existing')
  fs.mkdirSync(dir, { recursive: true })
  w(dir, 'SKIPPED.md', `${SKIPPED_BASE}\n## Open items\n\n- [ ] interactive flows are out of scope\n`)
  const { text } = openItems(dir, skippedResult('Playwright not installed in target repo'))
  const lines = text.split('\n')
  assert.equal(lines.filter((l) => l === '## Open items').length, 1, 'no second section')
  assert.ok(lines.includes('- [ ] interactive flows are out of scope'))
  assert.ok(lines.some((l) => l === '- [ ] Preview QA ⚠️ skipped — Playwright not installed in target repo (0123456)'))
})

test('R4: forge-qa.mjs open-items adds nothing for a ran result', () => {
  const dir = path.join(tmp, 'open-items-ran')
  fs.mkdirSync(dir, { recursive: true })
  w(dir, 'SKIPPED.md', SKIPPED_BASE)
  const { json, text } = openItems(dir, qaResult({ notCovered: ['components/Nav.tsx'] }))
  assert.deepEqual(json.added, [])
  assert.ok(!text.includes('Preview QA'), 'a ran-with-not-covered result stays in the PR body, not SKIPPED.md')
})
