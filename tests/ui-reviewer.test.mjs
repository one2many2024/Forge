// Item 1: the UI reviewer, the namespaced bundled agents (forge:<name>) and the docs that
// describe them. Three kinds of test, all dependency-free:
//   1. pure functions extracted from workflows/forge-auto.js between their markers
//      (selectReviewers, uiSignals, agentTypeFor);
//   2. the whole engine driven by mocked Workflow globals;
//   3. text contracts on agents/ui-reviewer.md, commands/build.md, commands/ship.md, README.md.
//
// Marker contract for the helpers this file extracts (the implementation must provide them):
//   // <ui-signals> ... function uiSignals(flags) ... // </ui-signals>
//   // <agent-types> ... function agentTypeFor(name) ... // </agent-types>
//   agentTypeFor('code-reviewer') === 'forge:code-reviewer', for every name selectReviewers() returns.
//
// Test names start with "R1: ", "R2: ", "R3: " or "R14: " so evidence.json can select them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const SRC = read('workflows/forge-auto.js')
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor

// ── extraction of pure helpers ───────────────────────────────────────────────
function extract(marker, fnName) {
  const re = new RegExp(`// <${marker}>[\\s\\S]*?\\n(function ${fnName}[\\s\\S]*?\\n\\})\\n(?:[\\s\\S]*?)// </${marker}>`)
  const m = SRC.match(re)
  assert.ok(m, `forge-auto.js: \`// <${marker}>\` block with function ${fnName} not found`)
  return new Function(`${m[1]}; return ${fnName}`)()
}
const loadSelectReviewers = () => extract('select-reviewers', 'selectReviewers')
const loadUiSignals = () => extract('ui-signals', 'uiSignals')
const loadAgentTypeFor = () => extract('agent-types', 'agentTypeFor')

const BASE = ['code-reviewer', 'security-reviewer', 'typescript-reviewer', 'silent-failure-hunter', 'refactor-cleaner']
const NONE = { TOUCHES_DB: false, TOUCHES_API: false, TOUCHES_AUTH: false, TOUCHES_PERF: false }

function section(md, headingTest) {
  const lines = md.split('\n')
  const i = lines.findIndex((l) => /^#{1,6} /.test(l) && headingTest(l))
  if (i === -1) return null
  const level = lines[i].match(/^#+/)[0].length
  let j = i + 1
  while (j < lines.length && !(/^#{1,6} /.test(lines[j]) && lines[j].match(/^#+/)[0].length <= level)) j++
  return lines.slice(i + 1, j).join('\n')
}

// ── selectReviewers ──────────────────────────────────────────────────────────
test('R2: selectReviewers adds ui-reviewer when TOUCHES_UI is set on a non-trivial diff', () => {
  const sel = loadSelectReviewers()
  assert.deepEqual(sel(false, { ...NONE, TOUCHES_UI: true }, 'off'), [...BASE, 'ui-reviewer'])
  for (const mode of ['auto', 'cli', 'api']) {
    assert.ok(sel(false, { ...NONE, TOUCHES_UI: true }, mode).includes('ui-reviewer'), mode)
  }
})

test('R2: selectReviewers leaves ui-reviewer out when TOUCHES_UI is unset or false', () => {
  const sel = loadSelectReviewers()
  assert.ok(!sel(false, NONE, 'off').includes('ui-reviewer'))
  assert.ok(!sel(false, { ...NONE, TOUCHES_UI: false }, 'auto').includes('ui-reviewer'))
  assert.ok(!sel(false, {}, 'auto').includes('ui-reviewer'))
})

test('R2: selectReviewers leaves ui-reviewer out of a trivial diff, even with TOUCHES_UI', () => {
  const sel = loadSelectReviewers()
  for (const mode of ['auto', 'cli', 'api', 'off']) {
    assert.deepEqual(sel(true, { ...NONE, TOUCHES_UI: true }, mode), ['code-reviewer', 'security-reviewer'])
  }
})

test('R2: ui-reviewer comes after database-reviewer and before codex-reviewer', () => {
  const sel = loadSelectReviewers()
  assert.deepEqual(
    sel(false, { ...NONE, TOUCHES_PERF: true, TOUCHES_API: true, TOUCHES_UI: true }, 'auto'),
    [...BASE, 'performance-optimizer', 'database-reviewer', 'ui-reviewer', 'codex-reviewer'],
  )
  assert.deepEqual(sel(false, { ...NONE, TOUCHES_UI: true }, 'auto'), [...BASE, 'ui-reviewer', 'codex-reviewer'])
})

test('R2: TOUCHES_UI alone does not pull in database-reviewer or performance-optimizer', () => {
  const sel = loadSelectReviewers()
  const got = sel(false, { ...NONE, TOUCHES_UI: true }, 'off')
  assert.ok(!got.includes('database-reviewer'))
  assert.ok(!got.includes('performance-optimizer'))
})

// ── uiSignals ────────────────────────────────────────────────────────────────
test('R2: uiSignals states HAS_RTL=1 and HAS_I18N=0 for an RTL-only repo', () => {
  const s = loadUiSignals()({ HAS_RTL: true })
  assert.match(s, /HAS_RTL=1/)
  assert.match(s, /HAS_I18N=0/)
})

test('R2: uiSignals states both signals as 0 for an empty or missing flag set', () => {
  const ui = loadUiSignals()
  for (const flags of [{}, undefined, null, { HAS_RTL: false, HAS_I18N: false }]) {
    const s = ui(flags)
    assert.match(s, /HAS_RTL=0/)
    assert.match(s, /HAS_I18N=0/)
  }
  assert.match(ui({ HAS_I18N: true }), /HAS_RTL=0/)
  assert.match(ui({ HAS_I18N: true }), /HAS_I18N=1/)
})

test('R2: uiSignals tells the reviewer to raise RTL / i18n findings only when the matching signal is 1', () => {
  const s = loadUiSignals()({})
  assert.match(s, /only when HAS_RTL=1/i)
  assert.match(s, /only when HAS_I18N=1/i)
})

// ── agentTypeFor (D6a) ───────────────────────────────────────────────────────
test('R14: agentTypeFor maps every name selectReviewers can return to forge:<name>', () => {
  const sel = loadSelectReviewers()
  const typeFor = loadAgentTypeFor()
  const names = [...new Set([
    ...sel(false, { TOUCHES_PERF: true, TOUCHES_DB: true, TOUCHES_UI: true }, 'auto'),
    ...sel(true, {}, 'auto'),
  ])]
  assert.ok(names.length >= 9, `expected the full reviewer set, got ${names.join(', ')}`)
  for (const n of names) assert.equal(typeFor(n), `forge:${n}`)
  for (const n of ['codex-reviewer', 'ui-reviewer']) assert.ok(names.includes(n), `${n} is in the mapped set`)
})

// ── the engine under mocked Workflow globals ─────────────────────────────────
const ALL_FLAGS = { TOUCHES_DB: true, TOUCHES_API: false, TOUCHES_AUTH: false, TOUCHES_PERF: true, TOUCHES_UI: true, HAS_RTL: false, HAS_I18N: false }

async function runEngine({ scope, codex = 'auto', agentThrows = () => false } = {}) {
  const calls = []
  const logs = []
  const scopeResult = {
    files: ['src/a.tsx'],
    flags: { ...ALL_FLAGS },
    trivial: false,
    branch: 'feat/x',
    ...scope,
  }
  const agent = async (prompt, opts = {}) => {
    calls.push({ label: opts.label, prompt, agentType: opts.agentType, opts })
    if (opts.agentType && agentThrows(opts)) throw new Error(`unknown agent type: ${opts.agentType}`)
    const l = opts.label
    if (l === 'plan') return 'PLAN: add a thing'
    if (l === 'plan-challenge:codex') return { codexStatus: 'unavailable', codexBackend: 'none', codexReason: 'test', objections: [] }
    if (l === 'implement') return 'implemented'
    if (l === 'scope') return scopeResult
    if (l === 'review:codex-reviewer') return { codexStatus: 'unavailable', codexBackend: 'none', codexReason: 'test', findings: [] }
    if (l.startsWith('review:')) return { findings: [] }
    if (l.startsWith('verify:')) return { real: true, reason: 'checked' }
    if (l.startsWith('gate:')) return { green: true, summary: 'PASS', branch: scopeResult.branch }
    if (l === 'ship') return 'https://github.com/o/r/pull/1'
    if (l === 'gap-audit') return 'audit table'
    return 'ok'
  }
  const parallel = async (fns) => Promise.all(fns.map((f) => f()))
  const fn = new AsyncFunction('args', 'budget', 'agent', 'parallel', 'phase', 'log', SRC.replace(/^export /gm, ''))
  const result = await fn({ task: 'add a thing', baseBranch: 'main', codex }, { total: 0, spent: () => 0 }, agent, parallel, () => {}, (m) => logs.push(m))
  return { result, calls, logs }
}

const reviewLabels = (calls) => [...new Set(calls.map((c) => c.label).filter((l) => l && l.startsWith('review:')))]

test('R2: the engine passes HAS_RTL and HAS_I18N into the ui-reviewer prompt, and into no other reviewer prompt', async () => {
  const { calls } = await runEngine({ scope: { flags: { ...ALL_FLAGS, HAS_RTL: true, HAS_I18N: false } } })
  const ui = calls.filter((c) => c.label === 'review:ui-reviewer')
  assert.ok(ui.length >= 1, 'ui-reviewer was called')
  for (const c of ui) assert.match(c.prompt, /HAS_RTL=1 HAS_I18N=0/)
  for (const c of calls.filter((x) => x.label.startsWith('review:') && x.label !== 'review:ui-reviewer')) {
    assert.ok(!/HAS_RTL/.test(c.prompt), `${c.label} prompt must not carry the UI signals`)
  }
})

test('R2: the engine reports both signals as 1 when both are set', async () => {
  const { calls } = await runEngine({ scope: { flags: { ...ALL_FLAGS, HAS_RTL: true, HAS_I18N: true } } })
  assert.match(calls.find((c) => c.label === 'review:ui-reviewer').prompt, /HAS_RTL=1 HAS_I18N=1/)
})

test('R2: the engine does not call ui-reviewer when TOUCHES_UI is false', async () => {
  const { calls } = await runEngine({ scope: { flags: { ...ALL_FLAGS, TOUCHES_UI: false } } })
  assert.ok(!calls.some((c) => c.label === 'review:ui-reviewer'))
})

test('R2: the engine does not call ui-reviewer on a trivial diff even with TOUCHES_UI', async () => {
  const { calls } = await runEngine({ scope: { trivial: true } })
  assert.ok(!calls.some((c) => c.label === 'review:ui-reviewer'))
  assert.deepEqual(reviewLabels(calls).sort(), ['review:code-reviewer', 'review:security-reviewer'])
})

test('R1: a .tsx change (TOUCHES_UI) with no API change still triggers gate:slow', async () => {
  const { calls } = await runEngine({
    scope: { flags: { ...NONE, TOUCHES_UI: true, TOUCHES_API: false, HAS_RTL: false, HAS_I18N: false } },
  })
  assert.ok(calls.some((c) => c.label === 'gate:slow'), 'gate:slow must run when TOUCHES_UI is set')
})

test('R1: with neither TOUCHES_UI nor TOUCHES_API the slow gate does not run (control)', async () => {
  const { calls } = await runEngine({
    scope: { flags: { ...NONE, TOUCHES_UI: false, TOUCHES_API: false, HAS_RTL: false, HAS_I18N: false } },
  })
  assert.ok(!calls.some((c) => c.label === 'gate:slow'))
})

test('R1: the scope prompt copies the flags from the script and no longer judges TOUCHES_UI', async () => {
  const { calls } = await runEngine()
  const p = calls.find((c) => c.label === 'scope').prompt
  assert.ok(!/any \.tsx\/\.jsx or component\/page change/.test(p), 'the TOUCHES_UI judgement text is gone')
  assert.ok(!/set TOUCHES_UI/.test(p), 'the scope agent no longer sets TOUCHES_UI')
  assert.match(p, /do not judge any flag/i)
  for (const f of ['TOUCHES_UI', 'HAS_RTL', 'HAS_I18N']) assert.ok(p.includes(f), `scope prompt names ${f}`)
  assert.match(p, /trivial/, 'the trivial judgement stays')
})

test('R1: SCOPE_SCHEMA declares and requires HAS_RTL and HAS_I18N as booleans', () => {
  const m = SRC.match(/const SCOPE_SCHEMA = [\s\S]*?\n\}\n/)
  assert.ok(m, 'SCOPE_SCHEMA not found')
  const block = m[0]
  for (const f of ['HAS_RTL', 'HAS_I18N']) {
    assert.match(block, new RegExp(`${f}: \\{ type: 'boolean' \\}`), `${f} is a boolean property`)
    const required = block.match(/required: \[([^\]]*TOUCHES_UI[^\]]*)\]/)
    assert.ok(required && required[1].includes(`'${f}'`), `${f} is required`)
  }
})

test('R1: forge-auto.js has no literal RTL markup that would make Forge report HAS_RTL=1', () => {
  assert.ok(!/dir=["']rtl["']/.test(SRC), 'forge-auto.js must not contain dir="rtl"')
  assert.ok(!/dir:\s*['"]rtl['"]/.test(SRC), "forge-auto.js must not contain dir: 'rtl'")
})

// ── D6: forge:<name> agent types and the logged fallback ─────────────────────
test('R14: every review call passes agentType forge:<name>, codex-reviewer and ui-reviewer included', async () => {
  const { calls } = await runEngine()
  const labels = reviewLabels(calls)
  for (const n of [...BASE, 'performance-optimizer', 'database-reviewer', 'ui-reviewer', 'codex-reviewer']) {
    assert.ok(labels.includes(`review:${n}`), `review:${n} was called`)
  }
  for (const c of calls.filter((x) => x.label.startsWith('review:'))) {
    assert.equal(c.agentType, `forge:${c.label.slice('review:'.length)}`, `${c.label} agentType`)
  }
})

test('R14: nothing falls back and nothing is logged when the forge: agent types exist', async () => {
  const { calls, logs } = await runEngine()
  assert.ok(!logs.some((l) => /unavailable — falling back/.test(l)))
  const perLabel = {}
  for (const c of calls.filter((x) => x.label.startsWith('review:'))) perLabel[c.label] = (perLabel[c.label] || 0) + 1
  for (const [label, n] of Object.entries(perLabel)) assert.equal(n, 1, `${label} was called ${n} times`)
})

test('R14: when agent() throws for an agentType, the call is retried once without it and the fallback is logged', async () => {
  const { calls, logs, result } = await runEngine({ agentThrows: () => true })
  for (const n of [...BASE, 'performance-optimizer', 'database-reviewer', 'ui-reviewer', 'codex-reviewer']) {
    const label = `review:${n}`
    const mine = calls.filter((c) => c.label === label)
    assert.equal(mine.length, 2, `${label}: one attempt with the agent type, one retry`)
    assert.equal(mine[0].agentType, `forge:${n}`)
    assert.equal(mine[1].agentType, undefined, `${label}: the retry carries no agentType`)
    assert.equal(mine[1].prompt, mine[0].prompt, `${label}: the retry keeps the same review lens (prompt)`)
    assert.ok(
      logs.some((l) => l.includes(`agent type forge:${n} unavailable — falling back to the default subagent`)),
      `${label}: fallback is logged, never silent`,
    )
  }
  assert.equal(result.prUrl, 'https://github.com/o/r/pull/1', 'the run still completes')
})

test('R14: a fallback never skips a review: the retried reviewer still produces its findings', async () => {
  const calls = []
  const logs = []
  const agent = async (prompt, opts = {}) => {
    calls.push({ label: opts.label, agentType: opts.agentType })
    if (opts.agentType === 'forge:code-reviewer') throw new Error('no such agent')
    const l = opts.label
    if (l === 'scope') return { files: ['a.ts'], flags: { ...NONE, TOUCHES_UI: false, HAS_RTL: false, HAS_I18N: false }, trivial: false, branch: 'b' }
    if (l === 'review:code-reviewer') return { findings: [{ severity: 'HIGH', file: 'a.ts', line: 3, summary: 'retried finding' }] }
    if (l.startsWith('review:')) return { findings: [] }
    if (l.startsWith('verify:')) return { real: true, reason: '' }
    if (l.startsWith('gate:fast')) return { green: true, summary: 'PASS', branch: 'b' }
    if (l === 'plan-challenge:codex') return { codexStatus: 'unavailable', codexBackend: 'none', codexReason: '', objections: [] }
    return 'x'
  }
  const fn = new AsyncFunction('args', 'budget', 'agent', 'parallel', 'phase', 'log', SRC.replace(/^export /gm, ''))
  const result = await fn({ task: 't', codex: 'off' }, { total: 0, spent: () => 0 }, agent, async (f) => Promise.all(f.map((x) => x())), () => {}, (m) => logs.push(m))
  assert.equal(result.confirmedFindings, 1, 'the finding from the retried call was verified and kept')
  assert.ok(logs.some((l) => /agent type forge:code-reviewer unavailable — falling back to the default subagent/.test(l)))
  assert.equal(calls.filter((c) => c.label === 'review:code-reviewer' && c.agentType === undefined).length, 1)
})

// ── agents/ui-reviewer.md (R3) ───────────────────────────────────────────────
test('R3: agents/ui-reviewer.md carries the always, RTL-only, i18n-only, hard-limit and false-positive sections', () => {
  const md = read('agents/ui-reviewer.md')
  assert.match(md, /^---\nname: ui-reviewer\n/, 'frontmatter name is ui-reviewer')
  // always
  assert.match(md, /WCAG 2\.2/)
  assert.match(md, /responsive/i)
  assert.match(md, /loading/i)
  assert.match(md, /empty/i)
  assert.match(md, /error/i)
  // conditional lenses
  assert.match(md, /Only when `HAS_RTL=1`/)
  assert.match(md, /Only when `HAS_I18N=1`/)
  assert.match(md, /logical (CSS )?propert/i)
  assert.match(md, /<bdi>/)
  assert.match(md, /hard-coded/i)
  // hard limits
  assert.match(md, /rendered pixels/)
  assert.match(md, /never raise an RTL finding when `?HAS_RTL=0`?/i)
  assert.match(md, /i18n finding when `?HAS_I18N=0`?/i)
  // false positives
  assert.match(md, /false positive/i)
  assert.match(md, /third-party/i)
  assert.match(md, /test files/i)
  assert.match(md, /stories/i)
  // verdict contract
  assert.match(md, /\*\*Severity:\*\*/)
  assert.ok(md.split('**Output JSON:**')[1], 'has an **Output JSON:** block')
})

test('R3: ui-reviewer.md keeps RTL specifics inside the HAS_RTL-only section', () => {
  const md = read('agents/ui-reviewer.md')
  const start = md.indexOf('Only when `HAS_RTL=1`')
  assert.ok(start >= 0)
  const ends = ['Only when `HAS_I18N=1`', 'Hard', 'False positive', '**Severity:**']
    .map((m) => md.indexOf(m, start + 1))
    .filter((i) => i > start)
  const end = ends.length ? Math.min(...ends) : md.length
  for (const m of md.matchAll(/dir=["']rtl["']|dir:\s*['"]rtl['"]/g)) {
    assert.ok(m.index >= start && m.index < end, 'a literal dir="rtl" appears outside the RTL-only section')
  }
  const before = md.slice(0, start)
  assert.ok(!/<bdi>|unicode-bidi|ms-\/me-/.test(before), 'bidi / logical-property guidance must not appear before the RTL-only section')
})

// ── commands/build.md PHASE B ────────────────────────────────────────────────
const phaseB = () => section(read('commands/build.md'), (l) => l.includes('PHASE B'))

test('R2: build.md PHASE B documents the five flags and two repo signals', () => {
  const b = phaseB()
  assert.ok(b, 'PHASE B section found')
  for (const f of ['TOUCHES_DB', 'TOUCHES_API', 'TOUCHES_AUTH', 'TOUCHES_PERF', 'TOUCHES_UI', 'HAS_RTL', 'HAS_I18N']) {
    assert.ok(b.includes(f), `PHASE B names ${f}`)
  }
  assert.ok(b.includes('ui.rtl') && b.includes('ui.i18n'), 'PHASE B names the .a5c/forge.json overrides')
  assert.match(b, /describe the repo, not the diff/i)
})

test('R2: build.md PHASE B gates ui-reviewer on TOUCHES_UI=1 and a non-trivial diff, and passes the signals', () => {
  const b = phaseB()
  const i = b.indexOf('`ui-reviewer`')
  assert.ok(i >= 0, 'PHASE B names `ui-reviewer`')
  const around = b.slice(i, i + 400)
  assert.match(around, /TOUCHES_UI=1/)
  assert.match(around, /non-trivial/i)
  assert.ok(around.includes('HAS_RTL') && around.includes('HAS_I18N'), 'the signals are passed into its prompt')
})

test('R14: build.md PHASE B launches every bundled reviewer as forge:<name> with a general-purpose fallback', () => {
  const b = phaseB()
  assert.ok(b.includes('forge:<name>'), 'names forge:<name>')
  assert.ok(b.includes('subagent_type'), 'names the Agent tool subagent_type')
  assert.match(b, /general-purpose/)
})

// ── D6c: the clash check runs at the start of build and ship ─────────────────
test('R14: build.md runs forge-agents-check.mjs before PHASE A (the preflight)', () => {
  const md = read('commands/build.md')
  const at = md.indexOf('forge-agents-check.mjs')
  assert.ok(at >= 0, 'build.md invokes forge-agents-check.mjs')
  assert.ok(at < md.indexOf('## PHASE A'), 'the check runs before PHASE A starts')
})

test('R14: ship.md runs forge-agents-check.mjs in the main loop before invoking the Workflow', () => {
  const md = read('commands/ship.md')
  const at = md.indexOf('forge-agents-check.mjs')
  assert.ok(at >= 0, 'ship.md invokes forge-agents-check.mjs')
  assert.ok(at < md.indexOf('Invoke the `Workflow` tool'), 'the check comes before the Workflow call')
})

test('R14: the README says Forge calls forge:<name>, so a same-named user agent does not replace it', () => {
  const body = section(read('README.md'), (l) => /Bundled review agents/.test(l))
  assert.ok(body, 'README has a "Bundled review agents" section')
  assert.ok(body.includes('forge:<name>'), 'names forge:<name>')
  assert.ok(!/yours takes precedence/i.test(body), 'the old precedence sentence is gone')
})
