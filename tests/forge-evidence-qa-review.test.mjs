// Review findings for item 3 of Forge 0.8.0 (the `qa` evidence type: forge-qa-evidence.mjs,
// forge-evidence.mjs, forge-summary.mjs). Each test pins one confirmed finding: commit freshness
// (testedSha vs HEAD through verifyHead), re-validated refutations, the qa.result.json shape,
// markdown/mention/HTML neutralisation of page-controlled text, the shared screenshot pattern,
// open-items on another branch, a ran result with no rows, and the summary's refuted count.
// Freshness runs against a throwaway git repo; everything else is pure or spawns the scripts.
//
// @mutation-verified
//   Each mutation was applied, this file run, then restored and re-run (26 pass).
//   - loadQa's `await headCheck(...)` replaced by {}: "R4: a source change after the tested
//     commit ...", "R4: a missing testedSha ...", "R4: verifyHead is injectable ..." and
//     "R4: forge-evidence report grades ... end to end" failed; restored, they passed.
//   - refutationProblem returned null (every refutation accepted): the five "R11: a refutation
//     with ... counts as failing" tests and "R11: a malformed refutation is not listed ..." failed.
//     Dropping withCheckedRefutations in loadQa failed the same six.
//   - The rows shape check removed from loadQa: the three "R4: rows:[null] ..." tests failed
//     (forge-summary threw on rows:[null]); restored, they passed.
//   - mdInline returned its input unchanged: the four "R11: page-controlled ..." tests and
//     "R11: mdInline ..." failed; restored, they passed.
//   - Returned `shot` unconditionally in the fail branch: "R6: a failing row cites its
//     screenshot only when ..." failed; restored, it passed.
//   - Widened screenshotPattern's class back to [^/]: "R6: one screenshot pattern ..." failed;
//     restored, it passed.
//   - Removed the branch check in cmdOpenItems: "R4: open-items does nothing for a result from
//     another branch" failed; restored, it passed.
//   - Removed the zero-rows check: "R4: a ran result with zero rows ..." failed; restored, passed.
//   - Counted refuted with countFindings (every truthy refuted) in qaSummaryLine: "R11: the
//     summary's refuted count uses the same rule as rowStatus" failed; restored, it passed.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const EVIDENCE = path.join(ROOT, 'scripts', 'forge-evidence.mjs')
const SUMMARY = path.join(ROOT, 'scripts', 'forge-summary.mjs')
const mod = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'forge-qa-evidence.mjs')).href)
const findings = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'forge-qa-findings.mjs')).href)
const NODE = process.execPath

const URL_ = 'https://myapp-1hlb29aad-acme.vercel.app'
const BRANCH = 'feat/x'
const SHOT = 'docs/pr/feat-x/qa/settings-mobile.png'
const PROOF = { type: 'qa', route: '/settings', viewport: 'mobile' }
const ENABLED = { qa: { enabled: true } }

let tmp, repo, testedSha
const w = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text) }
const gitIn = (dir) => (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe', encoding: 'utf8' }).trim()
const runGit = (dir) => (args) => { const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' }); return { code: r.status ?? 1, stdout: r.stdout ?? '' } }

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-evidence-qa-review-'))
  repo = path.join(tmp, 'repo')
  fs.mkdirSync(repo)
  const g = gitIn(repo)
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('config', 'core.autocrlf', 'false')
  w(repo, 'src/a.js', 'export const a = 1\n'); g('add', '.'); g('commit', '-qm', 'init')
  g('checkout', '-qb', BRANCH)
  w(repo, SHOT, 'png'); g('add', '.'); g('commit', '-qm', 'qa fixtures')
  testedSha = g('rev-parse', 'HEAD')
})
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

const finding = (over = {}) => ({
  id: 'settings-mobile-1', signature: `console-error|${URL_}|boom`, type: 'console-error', severity: 'MEDIUM',
  origin: URL_, thirdParty: false, message: 'boom', selector: null, screenshot: null, ...over,
})
const VALID = { reason: 'dev toolbar only', evidence: 'src/a.js:1', votes: '2/3' }
const row = (over = {}) => ({ route: '/settings', viewport: 'mobile', httpStatus: 200, screenshot: SHOT, findings: [], ...over })
const result = (over = {}) => ({
  schema: 1, status: 'ran', reason: null, branch: BRANCH, testedSha, sha: testedSha, url: URL_, origin: URL_,
  source: 'deployment', strictThirdParty: false, viewports: ['mobile'], routes: ['/settings'],
  open: [], notCovered: [], rows: [row()], refutations: [], ...over,
})
const OK_VERIFY = async () => ({ ok: true, changed: [] })
async function load(r, opts = {}) {
  const { loadQa } = await mod()
  return loadQa({ forgeJson: ENABLED, resultText: JSON.stringify(r), branch: BRANCH, git: runGit(repo), verify: OK_VERIFY, ...opts })
}
async function grade(r, opts) {
  const { gradeQaProof } = await mod()
  return gradeQaProof(PROOF, await load(r, opts), { committed: () => true })
}

// ── R4: commit freshness ─────────────────────────────────────────────────────
test('R4: a result whose tested commit is HEAD (real verifyHead) grades normally', async () => {
  const { loadQa, gradeQaProof } = await mod()
  const qa = await loadQa({ forgeJson: ENABLED, resultText: JSON.stringify(result()), branch: BRANCH, git: runGit(repo) })
  assert.equal(qa.problem, null)
  assert.equal(gradeQaProof(PROOF, qa, { committed: () => true }).status, 'pass')
})

test('R4: a source change after the tested commit makes the qa row ⚠️ open: "QA tested <sha7>; HEAD changed since: <paths>"', async () => {
  const dir = path.join(tmp, 'stale')
  fs.cpSync(repo, dir, { recursive: true })
  w(dir, 'src/a.js', 'export const a = 2\n'); gitIn(dir)('commit', '-qam', 'fix after qa')
  const { loadQa, gradeQaProof, qaPrItems, qaSummaryLine } = await mod()
  const qa = await loadQa({ forgeJson: ENABLED, resultText: JSON.stringify(result()), branch: BRANCH, git: runGit(dir) })
  const g = gradeQaProof(PROOF, qa, { committed: () => true })
  assert.equal(g.status, 'open')
  assert.equal(g.note, `QA tested ${testedSha.slice(0, 7)}; HEAD changed since: src/a.js`)
  assert.deepEqual(qaPrItems(qa), [`Preview QA ⚠️ open — QA tested ${testedSha.slice(0, 7)}; HEAD changed since: src/a.js`])
  assert.equal(qaSummaryLine(qa), `QA: ⚠️ open — QA tested ${testedSha.slice(0, 7)}; HEAD changed since: src/a.js`)
})

test('R4: only QA artifacts changed since the tested commit keeps the row gradable', async () => {
  const dir = path.join(tmp, 'artifacts-only')
  fs.cpSync(repo, dir, { recursive: true })
  w(dir, 'docs/pr/feat-x/qa/home-desktop.png', 'png'); w(dir, '.a5c/forge/pr-body.md', 'x')
  const g = gitIn(dir); g('add', '.'); g('commit', '-qm', 'qa artifacts')
  const { loadQa, gradeQaProof } = await mod()
  const qa = await loadQa({ forgeJson: ENABLED, resultText: JSON.stringify(result()), branch: BRANCH, git: runGit(dir) })
  assert.equal(gradeQaProof(PROOF, qa, { committed: () => true }).status, 'pass')
})

test('R4: a missing testedSha makes the row ⚠️ open, never a pass', async () => {
  for (const testedSha of [null, undefined, '', 'not-a-sha']) {
    const g = await grade(result({ testedSha }))
    assert.equal(g.status, 'open', String(testedSha))
    assert.match(g.note, /^QA tested .*; HEAD changed since: /)
  }
})

test('R4: verifyHead is injectable: a not-ok verdict opens the row with its reason, a clean summary line is never printed', async () => {
  const verify = async () => ({ ok: false, reason: `tested ${testedSha.slice(0, 7)} is not an ancestor of HEAD`, offending: [] })
  const qa = await load(result(), { verify })
  const { gradeQaProof, qaSummaryLine } = await mod()
  const g = gradeQaProof(PROOF, qa, { committed: () => true })
  assert.equal(g.status, 'open')
  assert.equal(g.note, `QA tested ${testedSha.slice(0, 7)}; HEAD changed since: tested ${testedSha.slice(0, 7)} is not an ancestor of HEAD`)
  assert.doesNotMatch(qaSummaryLine(qa), /^QA: \d+×\d+/)
})

test('R4: forge-evidence report grades a stale qa.result.json ⚠️ open end to end', () => {
  const dir = path.join(tmp, 'stale-e2e')
  fs.cpSync(repo, dir, { recursive: true })
  w(dir, 'src/a.js', 'export const a = 3\n'); gitIn(dir)('commit', '-qam', 'fix after qa')
  w(dir, '.a5c/forge/requirements.json', JSON.stringify({ frozenAt: 'x', source: 'task-prompt', requirements: [{ id: 'R1', text: 't', origin: 'prompt' }] }))
  w(dir, '.a5c/forge/evidence.json', JSON.stringify({ R1: PROOF }))
  w(dir, '.a5c/forge.json', JSON.stringify(ENABLED))
  w(dir, '.a5c/forge/qa.result.json', JSON.stringify(result()))
  execFileSync(NODE, [EVIDENCE, 'report', '--cwd', dir, '--base', 'main', '--no-ci'], { encoding: 'utf8' })
  const res = JSON.parse(fs.readFileSync(path.join(dir, '.a5c/forge/evidence.result.json'), 'utf8'))
  const r1 = res.rows.find((r) => r.id === 'R1')
  assert.equal(r1.status, 'open')
  assert.match(r1.note, /HEAD changed since: src\/a\.js/)
  assert.ok(res.openItems.some((o) => o.startsWith('Preview QA ⚠️ open — QA tested')), JSON.stringify(res.openItems))
})

// ── R4: shape of qa.result.json ──────────────────────────────────────────────
test('R4: rows:[null], a row without findings, a non-string route or a null finding is unreadable (skip-style open item)', async () => {
  const { gradeQaProof, qaPrItems } = await mod()
  for (const rows of [[null], [{ route: '/settings', viewport: 'mobile' }], [row({ route: 1 })], [row({ findings: [null] })], ['x']]) {
    const qa = await load(result({ rows }))
    assert.equal(qa.problem, 'QA did not run (qa.result.json unreadable)', JSON.stringify(rows))
    assert.equal(gradeQaProof(PROOF, qa, { committed: () => true }).status, 'open')
    assert.deepEqual(qaPrItems(qa), ['Preview QA ⚠️ skipped — QA did not run (qa.result.json unreadable)'])
  }
})

test('R4: rows:[null] gives forge-summary a QA line, not a throw', () => {
  const dir = path.join(tmp, 'summary-null')
  fs.cpSync(repo, dir, { recursive: true })
  w(dir, '.a5c/forge.json', JSON.stringify(ENABLED))
  w(dir, '.a5c/forge/qa.result.json', JSON.stringify(result({ rows: [null] })))
  const session = path.join(tmp, 'session.jsonl')
  fs.writeFileSync(session, `${JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { usage: { output_tokens: 1 } } })}\n`)
  const out = execFileSync(NODE, [SUMMARY, '--session', session, '--cwd', dir, '--base', 'main'], { encoding: 'utf8' })
  assert.match(out.split('\n').find((l) => l.startsWith('QA:')) ?? '', /^QA: ⚠️ skipped — QA did not run \(qa\.result\.json unreadable\)$/)
})

test('R4: rows:[null] gives forge-evidence an open qa row, not a crash', () => {
  const dir = path.join(tmp, 'evidence-null')
  fs.cpSync(repo, dir, { recursive: true })
  w(dir, '.a5c/forge/requirements.json', JSON.stringify({ frozenAt: 'x', source: 'task-prompt', requirements: [{ id: 'R1', text: 't', origin: 'prompt' }] }))
  w(dir, '.a5c/forge/evidence.json', JSON.stringify({ R1: PROOF }))
  w(dir, '.a5c/forge/qa.result.json', JSON.stringify(result({ rows: [null] })))
  execFileSync(NODE, [EVIDENCE, 'report', '--cwd', dir, '--base', 'main', '--no-ci'], { encoding: 'utf8' })
  const res = JSON.parse(fs.readFileSync(path.join(dir, '.a5c/forge/evidence.result.json'), 'utf8'))
  assert.equal(res.error, undefined)
  assert.equal(res.rows[0].status, 'open')
  assert.match(res.rows[0].note, /unreadable/)
})

test('R4: a ran result with zero rows is a problem: "QA ran but recorded no rows"', async () => {
  const { gradeQaProof, qaSummaryLine, qaPrItems } = await mod()
  const qa = await load(result({ rows: [] }))
  assert.equal(qa.problem, 'QA ran but recorded no rows')
  assert.equal(gradeQaProof(PROOF, qa, { committed: () => true }).note, 'QA ran but recorded no rows')
  assert.equal(qaSummaryLine(qa), 'QA: ⚠️ open — QA ran but recorded no rows')
  assert.deepEqual(qaPrItems(qa), ['Preview QA ⚠️ open — QA ran but recorded no rows'])
})

// ── R4: open-items only for this branch ──────────────────────────────────────
test('R4: open-items does nothing for a result from another branch', async () => {
  const { cmdOpenItems } = await mod()
  const writes = []
  const emitted = []
  const io = {
    readJson: () => ({ status: 'skipped', reason: 'URL never ready', branch: 'feat/other', sha: testedSha }),
    readText: () => '# Skipped\n', writeText: (rel, text) => { writes.push([rel, text]); return null },
    inside: () => true, emit: (o) => emitted.push(o),
  }
  cmdOpenItems({ skipped: null, branch: BRANCH }, io)
  assert.deepEqual(writes, [])
  assert.deepEqual(emitted[0].added, [])
  cmdOpenItems({ skipped: null, branch: 'feat/other' }, io)
  assert.equal(writes.length, 1, 'the same result on its own branch is written')
})

// ── R11: refutations are re-validated at grade time ──────────────────────────
for (const [what, refuted] of [
  ['an empty reason', { ...VALID, reason: '  ' }],
  ['a minority vote', { ...VALID, votes: '1/3' }],
  ['unparseable votes', { ...VALID, votes: 'all of them' }],
  ['a malformed evidence ref', { ...VALID, evidence: '../outside.js:1' }],
  ['a non-object refutation', true],
]) {
  test(`R11: a refutation with ${what} counts as failing, noted "malformed refutation"`, async () => {
    const g = await grade(result({ rows: [row({ findings: [finding({ refuted })] })] }))
    assert.equal(g.status, 'fail')
    assert.match(g.note, /malformed refutation/)
  })
}

test('R11: a well-formed refutation still passes · 1 refuted, and the summary counts it', async () => {
  const qa = await load(result({ rows: [row({ findings: [finding({ refuted: VALID })] })] }))
  const { gradeQaProof, qaSummaryLine, refutedQaLines } = await mod()
  const g = gradeQaProof(PROOF, qa, { committed: () => true })
  assert.equal(g.status, 'pass')
  assert.equal(g.refuted, 1)
  assert.equal(qaSummaryLine(qa), 'QA: 1×1, 0 findings (1 refuted, 0 third-party)')
  assert.equal(refutedQaLines(qa).length, 1)
})

test('R11: a malformed refutation is not listed as refuted and is counted as failing in the summary', async () => {
  const qa = await load(result({ rows: [row({ findings: [finding({ refuted: { ...VALID, votes: '1/3' } })] })] }))
  const { qaSummaryLine, refutedQaLines } = await mod()
  assert.deepEqual(refutedQaLines(qa), [])
  assert.equal(qaSummaryLine(qa), 'QA: 1×1, 1 findings')
})

test('R11: the summary\'s refuted count uses the same rule as rowStatus (a non-strict third-party refutation is not counted)', async () => {
  const third = finding({ origin: 'https://cdn.other.example', thirdParty: true, refuted: VALID })
  const qa = await load(result({ rows: [row({ findings: [third] })] }))
  const { qaSummaryLine } = await mod()
  assert.equal(qaSummaryLine(qa), 'QA: 1×1, 0 findings (0 refuted, 1 third-party)')
})

// ── R11: page-controlled text is neutralised in markdown ─────────────────────
const HOSTILE = [
  ['a link', 'click [here](https://evil.example/login) to fix'],
  ['an @mention', 'ping @acme/security now'],
  ['an image', '![ok](https://evil.example/pass.png)'],
  ['an HTML tag', '<img src=x onerror=alert(1)> broke'],
]
// Outside code spans, nothing may remain that GitHub would render as a link, image, tag or mention.
const outsideCode = (s) => s.replace(/(`+)[\s\S]*?\1/g, '')
const assertInert = (s, label) => {
  const rest = outsideCode(s)
  assert.doesNotMatch(rest, /\]\(|<[a-z]|@[a-z]|!\[/i, `${label}: ${s}`)
}

for (const [what, message] of HOSTILE) {
  test(`R11: page-controlled text with ${what} is inert in the fail note, refuted list and open items`, async () => {
    const { gradeQaProof, refutedQaLines, qaPrItems } = await mod()
    const failing = await load(result({ rows: [row({ findings: [finding({ message, type: message })] })] }))
    assertInert(gradeQaProof(PROOF, failing, { committed: () => true }).note, 'fail note')
    const refuted = await load(result({ rows: [row({ findings: [finding({ message, origin: message, refuted: { ...VALID, reason: message } })] })] }))
    for (const l of refutedQaLines(refuted)) assertInert(l, 'refuted line')
    assertInert(gradeQaProof(PROOF, refuted, { committed: () => true }).note, 'refuted note')
    const items = await load(result({ open: [message], notCovered: [message] }))
    for (const l of qaPrItems(items)) assertInert(l, 'open item')
  })
}

test('R11: mdInline keeps one line, fences past any backtick run, and leaves plain text alone', async () => {
  const { mdInline } = await mod()
  assert.equal(mdInline('TypeError: x is undefined'), 'TypeError: x is undefined')
  const out = mdInline('a ``` b\n[x](https://evil.example)')
  assert.ok(!out.includes('\n'))
  assert.match(out, /^````[^`]/)
  assert.match(out, /[^`]````$/)
  assert.equal(mdInline('`edge`'), '`` `edge` ``')
})

// ── R6: screenshots ──────────────────────────────────────────────────────────
test('R6: a failing row cites its screenshot only when it is a committed file under docs/pr/<slug>/qa/', async () => {
  const { gradeQaProof } = await mod()
  for (const screenshot of ['https://evil.example/x.png)', 'javascript:alert(1)', 'docs/pr/other/qa/a.png']) {
    const qa = await load(result({ rows: [row({ screenshot, findings: [finding()] })] }))
    const g = gradeQaProof(PROOF, qa, { committed: () => true })
    assert.equal(g.status, 'fail')
    assert.equal(g.screenshot, null, screenshot)
  }
  const qa = await load(result({ rows: [row({ findings: [finding()] })] }))
  assert.equal(gradeQaProof(PROOF, qa, { committed: () => true }).screenshot, SHOT)
})

test('R6: one screenshot pattern for refute evidence and graded screenshots (no backslash names)', async () => {
  const { screenshotPattern, validateEvidenceRef } = await findings()
  const re = screenshotPattern('feat-x')
  assert.ok(re.test(SHOT))
  assert.ok(!re.test('docs/pr/feat-x/qa/a\\b.png'))
  assert.equal(validateEvidenceRef('docs/pr/feat-x/qa/a\\b.png', { exists: () => true, slug: 'feat-x' }), false)
  assert.equal(validateEvidenceRef(SHOT, { exists: () => true, slug: 'feat-x' }), true)
})
