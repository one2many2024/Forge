// Item 4 (flow wiring), engine half: workflows/forge-auto.js driven by mocked Workflow globals.
// Owner decision G2: the engine learns qa.enabled from a CONFIG AGENT (label `qa:config`, inside
// phase('Ship'), immediately before the `ship` agent, on every run). Only {enabled:true} enables QA;
// null / 'ok' / a throw / unparseable text mean disabled, with a logged reason. With QA disabled the
// phase() sequence equals 0.7.0's and every other prompt is byte-identical to 0.7.0.
//
// @mutation-verified
//   Each mutation was applied to workflows/forge-auto.js, this file was run, and the file restored
//   (all 22 pass again after each restore):
//   - Replaced "open the PR as a DRAFT." with "open the PR." and dropped "stays a DRAFT" from
//     QA_SHIP_NOTE: "R2: every QA agent runs after ship…" failed.
//   - Moved the qa:artifacts call after the verify-head call in checkHead (artifacts no longer
//     before verify-head): "R7: qa:artifacts, then qa:verify-head…" and "R7: verify-head not ok
//     with no re-run used…" failed.
//   - Let the re-run happen twice (`qa.reruns < 1` -> `< 2`): "R7: verify-head not ok with the
//     re-run already used…" failed (qa:run-2 ran twice).
//   - Added "run forge-qa.mjs refute" to the resolve:qa prompt: SURVIVED. The only test that
//     scans every prompt for refute is the all-refuted one, where resolve:qa never runs. The same
//     text added to the qa:run prompt instead made "R3: a refuted finding is refuted by a
//     qa-refute agent…" fail. Gap: the resolve:qa prompt is not covered by the refute scan.
//   - Let any truthy enabled enable QA (`v.enabled !== true` -> `!v.enabled`): "R1: a qa:config
//     result of anything but {enabled:true}…" failed (enabled:1 enabled QA).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { unplugPrompt } from './helpers/plugin-root-parity.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = fs.readFileSync(path.join(ROOT, 'workflows', 'forge-auto.js'), 'utf8').replace(/\r\n/g, '\n')
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const BASE_SHA = '3e02168'
const HEAD40 = 'a'.repeat(40)
const NONE = { TOUCHES_DB: false, TOUCHES_API: false, TOUCHES_AUTH: false, TOUCHES_PERF: false, TOUCHES_UI: false }

function baseSource() {
  try {
    return execFileSync('git', ['show', `${BASE_SHA}:workflows/forge-auto.js`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n')
  } catch { return null }
}

// The 0.7.0 contract, pinned literally (R1).
const V070_LABELS = ['plan', 'freeze', 'implement', 'scope', 'review:code-reviewer', 'review:security-reviewer',
  'review:typescript-reviewer', 'review:silent-failure-hunter', 'review:refactor-cleaner', 'gate:fast-0', 'evidence', 'ship', 'gap-audit']
const V070_PHASES = ['Plan', 'Implement', 'Review', 'Verify', 'Resolve', 'Gate', 'Evidence', 'Ship', 'Gap-audit']
const withConfig = (labels) => { const a = [...labels]; a.splice(a.indexOf('ship'), 0, 'qa:config'); return a }

const finding = (o = {}) => ({
  id: 'settings-mobile-1', severity: 'MEDIUM', type: 'console-error', route: '/settings', viewport: 'mobile',
  origin: 'https://myapp-1hlb29aad-acme.vercel.app', thirdParty: false, message: 'TypeError: x is undefined',
  screenshot: 'docs/pr/feat-x/qa/settings-mobile.png', ...o,
})
const ranResult = (findings = [], testedSha = HEAD40) => ({ status: 'ran', reason: null, testedSha, rows: 4, findings })
const RESOLVED = { url: 'https://myapp-1hlb29aad-acme.vercel.app', sha: HEAD40, source: 'deployment', skipped: false, reason: '' }
const ENABLED = { enabled: true }

// qaConfig: a value, or a function (may throw) — what the `qa:config` agent returns.
async function runEngine({ src = SRC, qaConfig = 'ok', gateGreen = true, run1 = ranResult(), run2 = ranResult(),
  resolve1 = RESOLVED, resolve2 = RESOLVED, verdict = () => ({ real: true, reason: 'reproduced', evidence: 'src/app/settings/page.tsx:12' }),
  verifyHead1 = { ok: true }, verifyHead2 = { ok: true } } = {}) {
  const calls = []
  const logs = []
  const phases = []
  let cur = null
  const agent = async (prompt, opts) => {
    const l = opts.label
    calls.push({ label: l, prompt, phase: cur, optsPhase: opts.phase })
    if (l === 'plan') return 'PLAN: add a users table'
    if (l === 'freeze') return { frozen: true, source: 'task-prompt', ids: ['R1'] }
    if (l === 'scope') return { files: ['src/a.ts'], flags: NONE, trivial: false, branch: 'feat/x' }
    if (l.startsWith('review:')) return { findings: [] }
    if (l.startsWith('gate:fast')) return { green: gateGreen, summary: gateGreen ? 'PASS' : 'FAIL lint', branch: 'feat/x' }
    if (l === 'evidence' || l === 'evidence:post-qa') return { branch: 'feat/x', counts: { pass: 2, fail: 0, open: 0, skipped: 0 }, ciRan: true }
    if (l === 'ship') return 'https://github.com/o/r/pull/1'
    if (l === 'qa:config') return typeof qaConfig === 'function' ? qaConfig() : qaConfig
    if (l === 'qa:resolve') return resolve1
    if (l === 'qa:resolve-2') return resolve2
    if (l === 'qa:run') return run1
    if (l === 'qa:run-2') return run2
    if (l.startsWith('verify-qa:') || l.startsWith('verify-qa-2:')) return verdict(l, prompt)
    if (l === 'qa:verify-head') return verifyHead1
    if (l === 'qa:verify-head-2') return verifyHead2
    if (l === 'gap-audit') return 'audit table'
    return 'ok'
  }
  const fn = new AsyncFunction('args', 'budget', 'agent', 'parallel', 'phase', 'log', src.replace(/^export /gm, ''))
  const result = await fn({ task: 'add users table', baseBranch: 'main', codex: 'off' }, { total: 0, spent: () => 0 }, agent,
    async (f) => Promise.all(f.map((x) => x())), (t) => { cur = t; phases.push(t) }, (m) => logs.push(String(m)))
  const labels = calls.map((c) => c.label)
  return { result, calls, labels, logs, phases, at: (l) => labels.indexOf(l), prompt: (l) => (calls.find((c) => c.label === l) || {}).prompt || '' }
}
const qaOn = (o = {}) => runEngine({ qaConfig: ENABLED, ...o })

// ── R1: disabled == 0.7.0 ────────────────────────────────────────────────────
test('R1: QA disabled — phase() calls equal 0.7.0\'s and agent labels+prompts match once qa:config is removed', async (t) => {
  const old = baseSource()
  if (!old) return t.skip(`git show ${BASE_SHA}:workflows/forge-auto.js unavailable`)
  const a = await runEngine({ src: old })
  const b = await runEngine({ qaConfig: 'ok' })
  assert.deepEqual(b.phases, a.phases)
  // Disclosed (0.10.0 plugin-root fix): prompts compared through unplugPrompt (tests/helpers/plugin-root-parity.mjs).
  const strip = (r) => r.calls.filter((c) => c.label !== 'qa:config').map((c) => ({ label: c.label, prompt: unplugPrompt(c.prompt) }))
  assert.deepEqual(strip(b), strip(a))
  assert.equal(b.calls.filter((c) => c.label === 'qa:config').length, 1, 'exactly one config agent')
})

test('R1: QA disabled — label list is the pinned 0.7.0 list with qa:config immediately before ship; phases unchanged', async () => {
  const { labels, phases, calls } = await runEngine({ qaConfig: 'ok' })
  assert.deepEqual(labels, withConfig(V070_LABELS))
  assert.deepEqual(phases, V070_PHASES)
  assert.equal(calls.find((c) => c.label === 'qa:config').phase, 'Ship', 'qa:config runs inside phase(Ship)')
  assert.equal(labels.indexOf('qa:config') + 1, labels.indexOf('ship'))
})

test('R1: the qa:config agent forwards `forge-qa.mjs config` and nothing from args decides QA', async () => {
  const { prompt } = await runEngine({ qaConfig: 'ok' })
  assert.match(prompt('qa:config'), /forge-qa\.mjs config/)
  const r = await runEngine({ qaConfig: 'ok' }) // args carry no qa key; enabling is the agent's job only
  assert.ok(!r.labels.some((l) => /^qa:(resolve|run)/.test(l)))
  assert.ok(!/args\.qa\b/.test(SRC), 'forge-auto.js must not read args.qa (owner decision G2)')
})

const NOT_ENABLED = [
  ['{enabled:false}', () => ({ enabled: false, config: null, warnings: [] })],
  ['null', () => null],
  ["'ok'", () => 'ok'],
  ['a thrown agent', () => { throw new Error('agent crashed') }],
  ['unparseable text', () => 'not json {{{'],
  ['enabled:"true" (a string)', () => ({ enabled: 'true' })],
  ['enabled:1', () => ({ enabled: 1 })],
  ['{} with no enabled key', () => ({})],
]
test('R1: a qa:config result of anything but {enabled:true} gives the disabled call sequence and logs why', async () => {
  for (const [name, qaConfig] of NOT_ENABLED) {
    const r = await runEngine({ qaConfig })
    assert.deepEqual(r.labels, withConfig(V070_LABELS), `${name}: same calls as disabled`)
    assert.deepEqual(r.phases, V070_PHASES, `${name}: same phases as disabled`)
    assert.ok(r.logs.some((l) => /\bqa\b/i.test(l)), `${name}: a log line says why QA is off`)
    assert.equal(r.result.qa.enabled, false, `${name}: finish() reports qa.enabled false`)
  }
})

test('R1: {enabled:true} is the only value that enables QA, and config warnings reach the run log', async () => {
  const r = await qaOn({ qaConfig: { enabled: true, config: { routes: ['/'] }, warnings: ['unknown qa key "bogus"'] } })
  assert.ok(r.labels.includes('qa:resolve'))
  assert.ok(r.logs.some((l) => l.includes('unknown qa key "bogus"')), 'warnings are shown in the run log')
  assert.equal(r.result.qa.enabled, true)
})

test('R1: meta.phases lists Preview QA between Ship and Gap-audit (static metadata)', () => {
  assert.match(SRC, /\{ title: 'Ship' \},\s*\{ title: 'Preview QA' \},\s*\{ title: 'Gap-audit' \}/)
})

test('R1: forge-auto.js never mentions "unattended" or "forge-guard" (tests/forge-guard-arc.test.mjs)', () => {
  assert.ok(!/unattended/i.test(SRC))
  assert.ok(!/forge-guard/i.test(SRC))
})

// ── R2: QA only after the push, against a draft PR ───────────────────────────
test('R2: every QA agent runs after ship and before gap-audit; the ship prompt says DRAFT for a green gate', async () => {
  const r = await qaOn({ run1: ranResult([finding()]), run2: ranResult([]) })
  const ship = r.at('ship'), gap = r.at('gap-audit')
  assert.ok(r.at('qa:config') < ship)
  const qaLabels = r.labels.filter((l) => /^(qa:|verify-qa|qa-refute|resolve:qa|evidence:post-qa|ship:ready)/.test(l) && l !== 'qa:config')
  assert.ok(qaLabels.length >= 5, `QA agents ran: ${qaLabels}`)
  for (const l of qaLabels) assert.ok(r.at(l) > ship && r.at(l) < gap, `${l} must come after ship and before gap-audit`)
  assert.ok(r.at('evidence') < ship, 'the first evidence run is before the push')
  const sp = r.prompt('ship')
  assert.match(sp, /DRAFT/)
  assert.ok(!/open a normal PR/i.test(sp), 'a green gate no longer opens a normal PR when QA is on')
  // Disclosed (0.10.0 plugin-root fix): this pinned the old "copy and commit scripts/forge-qa*.mjs before the push";
  // the helpers now run from the plugin, so the ship prompt must NOT tell the agent to add them to the repo.
  assert.doesNotMatch(sp, /scripts\/forge-qa/, 'ship never copies or commits the forge-qa helpers')
  assert.ok(r.phases.includes('Preview QA'))
  assert.equal(r.phases[r.phases.length - 1], 'Gap-audit')
})

test('R2: with a red gate the PR is still a DRAFT and keeps the [gate-red] title', async () => {
  const r = await qaOn({ gateGreen: false })
  const sp = r.prompt('ship')
  assert.match(sp, /DRAFT/)
  assert.match(sp, /\[gate-red\]/)
  assert.ok(r.labels.includes('qa:resolve'), 'QA still runs against the draft preview')
})

test('R2: the QA agents are forwarders for forge-qa.mjs, tested SHA flows into verify-head, gap-audit gets a QA line', async () => {
  const sha = 'b'.repeat(40)
  const r = await qaOn({ run1: ranResult([], sha) })
  assert.match(r.prompt('qa:resolve'), /forge-qa\.mjs resolve/)
  assert.match(r.prompt('qa:run'), /forge-qa\.mjs run/)
  assert.match(r.prompt('qa:verify-head'), new RegExp(`verify-head --tested ${sha}`))
  assert.match(r.prompt('gap-audit'), /QA:/)
})

// ── R3: same skeptic loop, refute only from Verify, one re-run ───────────────
test('R3: a real QA finding goes to verify-qa skeptics then resolve:qa; a LOW first-party finding still gets a skeptic', async () => {
  const r = await qaOn({ run1: ranResult([finding({ id: 'a-1', severity: 'HIGH' }), finding({ id: 'low-1', severity: 'LOW', type: 'rtl', route: '/' })]), run2: ranResult([]) })
  const hi = r.calls.filter((c) => c.label === 'verify-qa:a-1')
  const low = r.calls.filter((c) => c.label === 'verify-qa:low-1')
  assert.ok(hi.length >= 1 && low.length >= 1, 'every first-party finding, LOW included, gets at least one skeptic')
  assert.ok(hi.every((c) => c.optsPhase === 'Verify'))
  assert.match(hi[0].prompt, /settings-mobile\.png/, 'the skeptic is shown the screenshot')
  assert.match(hi[0].prompt, /\/settings/)
  const fix = r.prompt('resolve:qa')
  assert.ok(fix, 'resolve:qa ran')
  assert.ok(r.at('verify-qa:a-1') < r.at('resolve:qa'))
  assert.match(fix, /\/settings/)
  assert.match(fix, /mobile/)
  assert.match(fix, /settings-mobile\.png/)
  assert.ok(/NEVER edit tests/i.test(fix))
})

test('R3: a refuted finding is refuted by a qa-refute agent in the Verify phase; no other prompt mentions forge-qa.mjs refute', async () => {
  const r = await qaOn({
    run1: ranResult([finding({ id: 'tp-1', severity: 'MEDIUM' })]),
    verdict: () => ({ real: false, reason: 'ad script noise', evidence: 'src/app/settings/page.tsx:12' }),
  })
  const refute = r.calls.filter((c) => c.label === 'qa-refute:tp-1')
  assert.equal(refute.length, 1)
  assert.equal(refute[0].optsPhase, 'Verify')
  assert.match(refute[0].prompt, /forge-qa\.mjs refute/)
  assert.match(refute[0].prompt, /--phase verify/)
  assert.match(refute[0].prompt, /--id tp-1/)
  assert.match(refute[0].prompt, /--votes 1\/1/)
  assert.match(refute[0].prompt, /src\/app\/settings\/page\.tsx:12/)
  assert.match(refute[0].prompt, /ad script noise/)
  for (const c of r.calls) {
    if (/^qa-refute(-2)?:/.test(c.label)) continue
    assert.ok(!/forge-qa\.mjs refute/.test(c.prompt), `${c.label} must not call refute`)
  }
  assert.ok(!r.labels.includes('resolve:qa'), 'nothing real, nothing to resolve')
})

test('R3: after fixes QA re-runs exactly once and never a third time, even when findings remain', async () => {
  const r = await qaOn({ run1: ranResult([finding()]), run2: ranResult([finding()]) })
  assert.deepEqual(r.labels.filter((l) => /^qa:run/.test(l)), ['qa:run', 'qa:run-2'])
  assert.deepEqual(r.labels.filter((l) => /^qa:resolve/.test(l)), ['qa:resolve', 'qa:resolve-2'])
  assert.equal(r.labels.filter((l) => l === 'resolve:qa').length, 1, 'there is no second resolve')
  assert.ok(r.labels.some((l) => l.startsWith('verify-qa-2:')), 'the re-run findings are verified too')
  assert.ok(r.at('resolve:qa') < r.at('qa:resolve-2') && r.at('qa:resolve-2') < r.at('qa:run-2'))
  assert.equal(r.result.qa.reruns, 1)
  for (const c of r.calls.filter((c) => /^qa-refute/.test(c.label))) assert.equal(c.optsPhase, 'Verify')
})

test('R3: no fixes means no re-run (clean run, and all-refuted run)', async () => {
  const clean = await qaOn()
  assert.ok(!clean.labels.some((l) => /-2$|-2:/.test(l) && /^(qa|verify-qa)/.test(l)), 'no re-run labels')
  assert.equal(clean.result.qa.reruns, 0)
  const refuted = await qaOn({ run1: ranResult([finding()]), verdict: () => ({ real: false, reason: 'noise', evidence: 'a.ts:1' }) })
  assert.ok(!refuted.labels.includes('qa:run-2'))
  assert.equal(refuted.result.qa.reruns, 0)
})

// ── R7: verify-head, evidence re-run, draft until ready ──────────────────────
test('R7: qa:artifacts, then qa:verify-head, then evidence:post-qa (pinned like evidence), then ship:ready', async () => {
  const r = await qaOn()
  assert.ok(r.at('ship') < r.at('qa:artifacts'))
  assert.ok(r.at('qa:artifacts') < r.at('qa:verify-head'))
  assert.ok(r.at('qa:verify-head') < r.at('evidence:post-qa'))
  assert.ok(r.at('evidence:post-qa') < r.at('ship:ready'))
  assert.ok(r.at('ship:ready') < r.at('gap-audit'))
  assert.match(r.prompt('evidence:post-qa'), /^WORKING BRANCH: `feat\/x`/)
  assert.match(r.prompt('evidence:post-qa'), /--base main --branch feat\/x/)
  assert.match(r.prompt('ship:ready'), /pr-body\.md/)
})

test('R7: green gate + verify-head ok + no failing QA row: ship:ready runs gh pr ready', async () => {
  const r = await qaOn()
  assert.match(r.prompt('ship:ready'), /gh pr ready/)
  assert.equal(r.result.qa.ready, true)
})

test('R7: a red gate never runs gh pr ready and the PR stays draft with a reason', async () => {
  const r = await qaOn({ gateGreen: false })
  const p = r.prompt('ship:ready')
  assert.ok(p, 'ship:ready still updates the PR body')
  assert.ok(!/gh pr ready/.test(p))
  assert.match(p, /draft/i)
  assert.equal(r.result.qa.ready, false)
})

test('R7: failing QA findings left after the re-run keep the PR draft', async () => {
  const r = await qaOn({ run1: ranResult([finding()]), run2: ranResult([finding()]) })
  assert.ok(!/gh pr ready/.test(r.prompt('ship:ready')))
  assert.match(r.prompt('ship:ready'), /draft/i)
})

test('R7: verify-head not ok with the re-run already used stays draft with the reason', async () => {
  const reason = 'changed since QA: src/a.ts'
  const r = await qaOn({ run1: ranResult([finding()]), run2: ranResult([]), verifyHead1: { ok: false, reason } })
  assert.ok(!r.labels.includes('qa:run-3'))
  assert.equal(r.labels.filter((l) => l === 'qa:run-2').length, 1)
  assert.ok(!/gh pr ready/.test(r.prompt('ship:ready')))
  assert.ok(r.prompt('ship:ready').includes(reason), 'the draft comment carries the verify-head reason')
  assert.equal(r.result.qa.ready, false)
})

test('R7: verify-head not ok with no re-run used causes one re-run then qa:verify-head-2', async () => {
  const r = await qaOn({ verifyHead1: { ok: false, reason: 'changed since QA: src/a.ts' }, verifyHead2: { ok: true } })
  for (const l of ['qa:resolve-2', 'qa:run-2', 'qa:artifacts-2', 'qa:verify-head-2']) assert.ok(r.labels.includes(l), `${l} ran`)
  assert.ok(r.at('qa:verify-head') < r.at('qa:run-2') && r.at('qa:run-2') < r.at('qa:artifacts-2') && r.at('qa:artifacts-2') < r.at('qa:verify-head-2'))
  assert.ok(r.at('qa:verify-head-2') < r.at('evidence:post-qa'))
  assert.match(r.prompt('ship:ready'), /gh pr ready/, 'second verify-head ok, green gate, nothing failing: ready')
  const still = await qaOn({ verifyHead1: { ok: false, reason: 'x' }, verifyHead2: { ok: false, reason: 'still changed' } })
  assert.equal(still.labels.filter((l) => l === 'qa:run-2').length, 1, 'at most one re-run overall')
  assert.ok(!/gh pr ready/.test(still.prompt('ship:ready')))
})

test('R7: a resolve skip runs qa:open-items, never qa:run; a QA skip does not block ready on a green gate', async () => {
  const skip = { url: null, sha: HEAD40, source: null, skipped: true, reason: 'URL never ready within 600s' }
  const r = await qaOn({ resolve1: skip })
  assert.ok(r.labels.includes('qa:open-items'))
  assert.match(r.prompt('qa:open-items'), /forge-qa\.mjs open-items/)
  assert.ok(!r.labels.includes('qa:run'))
  assert.ok(!r.labels.some((l) => l.startsWith('verify-qa')))
  assert.ok(r.at('qa:open-items') < r.at('evidence:post-qa'))
  assert.match(r.prompt('ship:ready'), /gh pr ready/, 'G1: a skip is visible but does not block ready')
  assert.match(r.prompt('gap-audit'), /URL never ready within 600s/)
  const red = await qaOn({ resolve1: skip, gateGreen: false })
  assert.ok(!/gh pr ready/.test(red.prompt('ship:ready')), 'a red gate still blocks ready')
})

test('R7: a qa:run that reports skipped also runs qa:open-items and never verifies or marks a pass', async () => {
  const r = await qaOn({ run1: { status: 'skipped', reason: 'Playwright not installed in target repo', testedSha: null, rows: 0, findings: [] } })
  assert.ok(r.labels.includes('qa:open-items'))
  assert.ok(!r.labels.some((l) => l.startsWith('verify-qa') || l === 'resolve:qa'))
  assert.match(r.prompt('gap-audit'), /Playwright not installed in target repo/)
})
