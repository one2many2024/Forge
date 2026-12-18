// Forge's helper scripts run from the plugin's own directory and never land in the target repo.
//
// The defect (2026-12-18 calibration run, bench/results/2026-12-18-calibration-S/): the prompts told
// the arc to copy scripts/forge-*.mjs, forge-scope.sh and the codex schemas into the target repo "on
// first use". ~2,040 lines of Forge's own files ended up in the task's diff, and the gate's lint step
// failed on them (263 errors, all in the copies).
//
// Contract:
//   - commands, agents, the Workflow and the docs never tell anyone to copy a helper into the repo;
//     every helper invocation in a command or agent file names "${CLAUDE_PLUGIN_ROOT}"/scripts/…,
//     which Claude Code substitutes inline in command and agent Markdown (plugins reference,
//     "Where each variable resolves"; it is NOT exported to the Bash tool's environment).
//   - The Workflow cannot read the environment, so /forge:ship passes ${CLAUDE_PLUGIN_ROOT} as
//     args.pluginRoot and every helper command in a Workflow prompt names it.
//   - Run from the plugin with cwd = the target repo, the helpers find their siblings (schemas,
//     lazily imported modules) next to themselves, write only under the target repo, and never
//     prefer a stale copy committed in the repo.
//   - `forge-scope.sh --check-helpers <base>` fails when the branch ADDS Forge's helpers
//     (scripts/forge-*, scripts/gate-summary.sh) to a repo that is not Forge itself. Copies
//     committed before the branch are left alone. Both arcs run it in the fast gate.
//
// Requirement ids: H1 (no copy instruction), H2 (plugin-root invocations), H3 (Workflow pluginRoot),
// H4 (runs from the plugin), H5 (leak guard), H6 (docs).
//
// @mutation-verified (2026-12-18, Windows; each mutation applied alone, the named tests run, the file restored
// and the test passing again)
// - build.md QA block: the old "Copy `scripts/forge-qa*.mjs` from this plugin into the repo's `scripts/` and commit
//   them." put back: "H1: no command, agent, README or Workflow text tells anyone to copy…" failed. (It survived the
//   first version of the detector, whose span could not cross the "." in "forge-qa*.mjs"; the span now can.)
// - ship.md: the marker command back to `node "<this plugin>/scripts/forge-guard.mjs"`: "H2: every helper
//   invocation in commands/*.md and agents/*.md…" failed.
// - forge-auto.js: PROVE_RUNNER back to 'node scripts/forge-prove.mjs': "H3: with args.pluginRoot every helper
//   command…" failed.
// - forge-auto.js pluginRootOf: `$` dropped from the refused characters: "H3: a missing or shell-unsafe
//   args.pluginRoot…" failed; the backslash-to-slash replace removed: "H3: a Windows plugin root…" failed.
// - forge-auto.js gate prompt without `--check-helpers`: "H5: both arcs run the helper check…" failed.
// - ship.md Workflow args without `pluginRoot`: "H3: /forge:ship starts the Workflow from the plugin root…" failed.
// - forge-scope.sh --check-helpers: untracked files not listed, exit 0 on a leak: "H5: --check-helpers fails on an
//   untracked, a staged and a committed helper…" failed each time; the Forge exemption matching another name, and
//   `--diff-filter=A` dropped from the working-tree diff (modified pre-existing copies counted): "H5:
//   --check-helpers passes for helpers committed before the branch…" failed each time.
// - forge-evidence.mjs: the lazy import of forge-qa-evidence.mjs, then of forge-prove.mjs, resolved from the
//   repo's scripts/ instead of beside the script: "H4: the plugin copy wins…" failed each time. (The QA mutation
//   survived the first version of the test, which reported before any requirements were frozen and so never
//   reached the QA lines; the test now freezes first and asserts it got past that check.)
// - README: "and never run" removed from the committed-copies sentence: "H6: the README says…" failed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const SRC = read('workflows/forge-auto.js')
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const PLUGIN_VAR = '"${CLAUDE_PLUGIN_ROOT}"/scripts/'

// ── shared text checks ───────────────────────────────────────────────────────
const HELPER_REF = /forge-[a-z-]+\.(?:mjs|sh|json)|forge-[a-z-]+\*\.mjs|gate-summary\.sh|scripts\/forge-|helper scripts?|helpers?\b/i
// A copy verb whose destination is the repo or a scripts/ dir ("copied from the evidence result" is not one).
// A "." inside a file name (forge-qa*.mjs) does not end the span; a "." before whitespace does.
const IN = (n) => `(?:[^.]|\\.(?=\\S)){0,${n}}`
const COPY = new RegExp(`\\bcop(?:y|ies|ied|ying)\\b${IN(160)}\\b(?:into|in|to)\\b${IN(40)}(?:repo|scripts/)`, 'i')
const NEGATED = new RegExp(`\\b(?:never|not|no|nothing)\\b${IN(60)}\\bcop(?:y|ies|ied|ying)\\b|\\bcop(?:y|ies|ied|ying)\\b${IN(20)}\\bnothing\\b`, 'i')
// Sentences that mention a helper and a copy verb without negating it.
function copyInstructions(text) {
  return text.replace(/\n/g, ' ').split(/(?<=[.!?])\s+/)
    .filter((s) => HELPER_REF.test(s) && COPY.test(s) && !NEGATED.test(s))
}
// Every `node <x>forge-….mjs` / `bash <x>forge-scope.sh|gate-summary.sh`: returns the <x> prefixes
// (<x> may be a quoted root holding spaces, as "C:/Users/Some One/…"/scripts/).
function invocationPrefixes(text) {
  const out = []
  for (const m of text.matchAll(/\b(?:node|bash)\s+("[^"\n]*"\/scripts\/|\S*?)(forge-[a-z-]+\.(?:mjs|sh)|gate-summary\.sh)\b/g)) out.push({ prefix: m[1], file: m[2] })
  return out
}
const DOC_FILES = ['commands/build.md', 'commands/ship.md', 'commands/help.md', 'README.md',
  ...fs.readdirSync(path.join(ROOT, 'agents')).map((f) => `agents/${f}`)]

// ── H1 / H2: commands, agents and docs ───────────────────────────────────────
test('H1: no command, agent, README or Workflow text tells anyone to copy a Forge helper into the repo', () => {
  for (const f of [...DOC_FILES, 'workflows/forge-auto.js']) {
    assert.deepEqual(copyInstructions(read(f)), [], `${f} still carries a copy instruction`)
  }
})

test('H2: every helper invocation in commands/*.md and agents/*.md runs it from "${CLAUDE_PLUGIN_ROOT}"/scripts/', () => {
  for (const f of DOC_FILES.filter((d) => d.startsWith('commands/') || d.startsWith('agents/'))) {
    const text = read(f)
    for (const { prefix, file } of invocationPrefixes(text)) assert.equal(prefix, PLUGIN_VAR, `${f}: ${file} is run from "${prefix}"`)
    assert.ok(!text.includes('<this plugin>'), `${f}: "<this plugin>" is a guess; use \${CLAUDE_PLUGIN_ROOT}, which Claude Code substitutes`)
  }
})

test('H2: the README and help never show a helper run as `node scripts/…` / `bash scripts/…` from the repo', () => {
  for (const f of ['README.md', 'commands/help.md']) {
    for (const { prefix, file } of invocationPrefixes(read(f))) {
      assert.ok(prefix !== 'scripts/' && prefix !== './scripts/', `${f}: ${file} shown as run from the repo's scripts/`)
    }
  }
})

test('H3: /forge:ship starts the Workflow from the plugin root and passes it in as args.pluginRoot', () => {
  const ship = read('commands/ship.md')
  assert.match(ship, /scriptPath: "\$\{CLAUDE_PLUGIN_ROOT\}\/workflows\/forge-auto\.js"/)
  assert.match(ship, /pluginRoot: "\$\{CLAUDE_PLUGIN_ROOT\}"/)
})

test('H5: both arcs run the helper check in the fast gate', () => {
  assert.match(read('commands/build.md'), /forge-scope\.sh" ?--check-helpers|forge-scope\.sh --check-helpers/)
  assert.ok(/--check-helpers/.test(SRC), 'forge-auto.js gate prompt runs --check-helpers')
})

test('H6: the README says helpers run from the plugin, that a copy committed in the repo is not used, and that Forge adds none', () => {
  const r = read('README.md')
  assert.match(r, /run from the plugin's own directory/i)
  assert.match(r, /cop(?:y|ies) (?:already )?committed in the (?:target )?repo[^.]*(?:never run|not used|ignored)/i)
  assert.match(r, /--check-helpers/)
})

// ── H3: the Workflow ─────────────────────────────────────────────────────────
const NONE = { TOUCHES_DB: false, TOUCHES_API: false, TOUCHES_AUTH: false, TOUCHES_PERF: false, TOUCHES_UI: true, HAS_RTL: false, HAS_I18N: false }
const HEAD40 = 'a'.repeat(40)
async function runEngine(args) {
  const calls = [], logs = []
  const agent = async (prompt, opts) => {
    const l = opts.label
    calls.push({ label: l, prompt })
    if (l === 'plan') return 'PLAN: add a users table'
    if (l === 'freeze') return { frozen: true, source: 'task-prompt', ids: ['R1'] }
    if (l === 'scope') return { files: ['src/a.ts'], flags: NONE, trivial: false, branch: 'feat/x' }
    if (l === 'review:code-reviewer') return { findings: [{ severity: 'HIGH', file: 'src/a.ts', line: 3, summary: 'null deref' }] }
    if (l.startsWith('review:')) return { findings: [] }
    if (l === 'prove:config') return { enabled: true, max: 8, minScore: 3, warnings: [] }
    if (/^prove:F\d+$/.test(l)) return { status: 'proven', reason: 'r', score: 4, testFile: 't.test.ts', testName: 'n' }
    if (/^resolve:proven:F\d+$/.test(l)) return { status: 'fixed', commit: 'c0ffee1', reason: '' }
    if (/^fix-breaker:F\d+$/.test(l)) return { ok: true, problems: [], addedTest: null }
    if (l === 'prove:record') return { ok: true, line: 'Findings: recorded' }
    if (l.startsWith('verify')) return { real: true, reason: 'r', evidence: 'src/a.ts:3' }
    if (l.startsWith('gate:')) return { green: true, summary: 'PASS', branch: 'feat/x' }
    if (l.startsWith('evidence')) return { branch: 'feat/x', counts: { pass: 1, fail: 0, open: 0, skipped: 0 }, ciRan: true }
    if (l === 'ship') return 'https://github.com/o/r/pull/1'
    if (l === 'qa:config') return { enabled: true, config: {}, warnings: [] }
    if (l.startsWith('qa:resolve')) return { url: 'https://p.vercel.app', sha: HEAD40, source: 'deployment', skipped: false, reason: '' }
    if (l.startsWith('qa:run')) return { status: 'ran', reason: null, testedSha: HEAD40, rows: 2, findings: [] }
    if (l.startsWith('qa:verify-head')) return { ok: true, reason: '' }
    if (l.startsWith('qa:ready')) return { ready: true, prUrl: 'https://github.com/o/r/pull/1', commented: false }
    if (l === 'gap-audit') return 'audit table'
    return 'ok'
  }
  const fn = new AsyncFunction('args', 'budget', 'agent', 'parallel', 'phase', 'log', SRC.replace(/^export /gm, ''))
  await fn({ task: 'add users table', baseBranch: 'main', codex: 'auto', ...args }, { total: 0, spent: () => 0 }, agent,
    async (f) => Promise.all(f.map((x) => x())), () => {}, (m) => logs.push(String(m)))
  return { calls, logs }
}
const WIN_ROOT = 'C:/Users/Some One/.claude/plugins/cache/forge/forge/0.10.0'

test('H3: with args.pluginRoot every helper command in every Workflow prompt names "<pluginRoot>"/scripts/', async () => {
  const { calls } = await runEngine({ pluginRoot: WIN_ROOT })
  const seen = new Set()
  for (const c of calls) {
    for (const { prefix, file } of invocationPrefixes(c.prompt)) {
      seen.add(file)
      assert.equal(prefix, `"${WIN_ROOT}"/scripts/`, `${c.label}: ${file} run from "${prefix}"`)
    }
    assert.deepEqual(copyInstructions(c.prompt), [], `${c.label} tells the agent to copy a helper`)
  }
  for (const f of ['forge-evidence.mjs', 'forge-scope.sh', 'gate-summary.sh', 'forge-codex-review.mjs', 'forge-prove.mjs', 'forge-qa.mjs']) {
    assert.ok(seen.has(f), `the run exercised ${f}`)
  }
})

test('H3: a Windows plugin root with backslashes is passed on with forward slashes', async () => {
  const { calls } = await runEngine({ pluginRoot: WIN_ROOT.replace(/\//g, '\\') + '\\' })
  const scope = calls.find((c) => c.label === 'scope').prompt
  assert.ok(scope.includes(`"${WIN_ROOT}"/scripts/forge-scope.sh`), scope.slice(0, 200))
})

test('H3: a missing or shell-unsafe args.pluginRoot is never put in a command, and the run says so', async () => {
  for (const bad of [undefined, '', 'C:/x"; rm -rf ~; "', '/p/$(id)', '/p/`id`', '/p/a\nb']) {
    const { calls, logs } = await runEngine(bad === undefined ? {} : { pluginRoot: bad })
    const scope = calls.find((c) => c.label === 'scope').prompt
    if (bad) assert.ok(!scope.includes(bad), `unsafe root ${JSON.stringify(bad)} reached a command`)
    assert.ok(scope.includes('"<forge plugin root>"/scripts/forge-scope.sh'), 'the placeholder names the plugin root')
    assert.ok(logs.some((l) => /pluginRoot/.test(l)), `logged for ${JSON.stringify(bad)}`)
  }
})

// ── H4: the helpers run from the plugin with cwd = the target repo ───────────
const gitc = (dir, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a],
  { cwd: dir, stdio: 'pipe', encoding: 'utf8' })
function put(dir, rel, content = '') {
  const abs = path.join(dir, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content)
}
function repo(files = { 'README.md': '# t\n' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-plugin-root-'))
  gitc(dir, 'init', '-q', '-b', 'main')
  for (const [rel, c] of Object.entries(files)) put(dir, rel, c)
  gitc(dir, 'add', '-A')
  gitc(dir, 'commit', '-q', '-m', 'base')
  gitc(dir, 'checkout', '-q', '-b', 'feat')
  return dir
}
const nodeRun = (script, args, cwd, env = {}) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', script), ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env } })

test('H4: forge-codex-review.mjs run from the plugin finds its schema next to itself; a lone copy of the .mjs does not', async (t) => {
  const server = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ output_text: '{"objections":[]}' })) }) })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const dir = repo()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  put(dir, 'plan.md', 'PLAN: add x\n')
  const env = { FORGE_CODEX: 'api', OPENAI_API_KEY: 'sk-test-FAKE000000000000000000', FORGE_OPENAI_BASE_URL: `http://127.0.0.1:${server.address().port}/v1` }
  const run = (script) => new Promise((resolve) => {
    const c = spawn(process.execPath, [script, '--mode', 'plan', '--plan-file', path.join(dir, 'plan.md')], { cwd: dir, env: { ...process.env, ...env } })
    let out = ''
    c.stdout.on('data', (d) => { out += d })
    c.on('close', () => resolve(JSON.parse(out)))
  })
  const fromPlugin = await run(path.join(ROOT, 'scripts', 'forge-codex-review.mjs'))
  assert.equal(fromPlugin.status, 'ok', JSON.stringify(fromPlugin))
  // Control: the old "copy the .mjs on first use" shape, without its schemas, cannot run.
  put(dir, 'lone/forge-codex-review.mjs', fs.readFileSync(path.join(ROOT, 'scripts', 'forge-codex-review.mjs')))
  const lone = await run(path.join(dir, 'lone', 'forge-codex-review.mjs'))
  assert.equal(lone.status, 'error')
  assert.match(lone.reason, /schema missing/)
  assert.ok(!fs.existsSync(path.join(dir, 'scripts')), 'nothing was written to the repo\'s scripts/')
})

test('H4: forge-evidence, forge-prove and forge-qa run from the plugin write only under the target repo', (t) => {
  const dir = repo()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  put(dir, 'task.md', '## Requirements\n- R1: the app says hello\n')
  const freeze = nodeRun('forge-evidence.mjs', ['freeze', '--base', 'main', '--prompt-file', path.join(dir, 'task.md')], dir)
  assert.equal(freeze.status, 0, freeze.stderr)
  assert.ok(fs.existsSync(path.join(dir, '.a5c', 'forge', 'requirements.json')), 'requirements.json in the target repo')
  for (const [script, sub] of [['forge-prove.mjs', 'config'], ['forge-qa.mjs', 'config']]) {
    const r = nodeRun(script, [sub], dir)
    assert.equal(r.status, 0, `${script} ${sub}: ${r.stderr}`)
    assert.doesNotThrow(() => JSON.parse(r.stdout.trim().split('\n').pop()), `${script} ${sub} printed one JSON line`)
  }
  assert.ok(!fs.existsSync(path.join(dir, 'scripts')), 'nothing was written to the repo\'s scripts/')
  assert.ok(!fs.existsSync(path.join(ROOT, '.a5c', 'forge', 'requirements.json')) ||
    !fs.readFileSync(path.join(ROOT, '.a5c', 'forge', 'requirements.json'), 'utf8').includes('the app says hello'), 'nothing written into the plugin')
})

test('H4: the plugin copy wins — a stale helper committed in the repo is never loaded by the plugin\'s scripts', (t) => {
  const stale = 'throw new Error("STALE REPO COPY LOADED")\n'
  const dir = repo({ 'README.md': '# t\n', 'scripts/forge-qa-evidence.mjs': stale, 'scripts/forge-prove.mjs': stale,
    '.a5c/forge.json': JSON.stringify({ qa: { enabled: true } }), '.a5c/forge/findings.json': '{}' })
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  put(dir, 'task.md', '## Requirements\n- R1: the app says hello\n')
  assert.equal(nodeRun('forge-evidence.mjs', ['freeze', '--base', 'main', '--prompt-file', path.join(dir, 'task.md')], dir).status, 0)
  const r = nodeRun('forge-evidence.mjs', ['--base', 'main', '--branch', 'feat', '--no-ci'], dir)
  assert.equal(r.status, 0, r.stderr)
  const out = (f) => fs.readFileSync(path.join(dir, '.a5c', 'forge', f), 'utf8')
  const all = r.stdout + r.stderr + out('evidence.md') + out('evidence.result.json')
  assert.ok(!/no requirements\.json/.test(all), 'the report got past the requirements check')
  assert.ok(!/STALE REPO COPY|QA helpers missing|could not be loaded/.test(all), all.slice(0, 600))
})

// ── H5: the leak guard ───────────────────────────────────────────────────────
function findBash() {
  if (process.platform === 'win32') {
    let exec = ''
    try { exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim() } catch { return null }
    return [path.resolve(exec, '..', '..', '..', 'bin', 'bash.exe'), path.resolve(exec, '..', '..', '..', 'usr', 'bin', 'bash.exe')].find((c) => fs.existsSync(c)) ?? null
  }
  return spawnSync('bash', ['-c', 'exit 0']).status === 0 ? 'bash' : null
}
const BASH = findBash()
const SKIP = BASH ? false : 'bash not found'
const SCOPE = path.join(ROOT, 'scripts', 'forge-scope.sh').replace(/\\/g, '/')
function check(dir) {
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k]
  return spawnSync(BASH, [SCOPE, '--check-helpers', 'main'], { cwd: dir, encoding: 'utf8', env })
}
function guardCase(t, base, onBranch) {
  const dir = repo(base)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  onBranch(dir)
  return check(dir)
}

test('H5: --check-helpers fails on an untracked, a staged and a committed helper added on the branch', { skip: SKIP }, (t) => {
  const untracked = guardCase(t, undefined, (d) => put(d, 'scripts/forge-prove.mjs', '//'))
  assert.equal(untracked.status, 1, untracked.stdout + untracked.stderr)
  assert.match(untracked.stdout, /^FORGE_HELPERS_ADDED=1$/m)
  assert.match(untracked.stdout, /^scripts\/forge-prove\.mjs$/m)
  assert.match(untracked.stderr, /plugin/)
  const staged = guardCase(t, undefined, (d) => { put(d, 'scripts/forge-scope.sh', '#'); gitc(d, 'add', 'scripts/forge-scope.sh') })
  assert.equal(staged.status, 1)
  assert.match(staged.stdout, /^scripts\/forge-scope\.sh$/m)
  const committed = guardCase(t, undefined, (d) => {
    for (const f of ['scripts/forge-evidence.mjs', 'scripts/forge-codex-review.schema.plan.json', 'scripts/gate-summary.sh']) put(d, f, '//')
    gitc(d, 'add', '-A'); gitc(d, 'commit', '-q', '-m', 'leak')
  })
  assert.equal(committed.status, 1)
  assert.match(committed.stdout, /^FORGE_HELPERS_ADDED=3$/m)
})

test('H5: --check-helpers passes for helpers committed before the branch (modified or not), unrelated scripts, and Forge itself', { skip: SKIP }, (t) => {
  const preexisting = guardCase(t, { 'README.md': '#\n', 'scripts/forge-prove.mjs': '// old\n', 'scripts/gate-summary.sh': '#\n' },
    (d) => { put(d, 'scripts/forge-prove.mjs', '// edited\n'); put(d, 'scripts/build.mjs', '//'); put(d, 'src/forge-thing.ts', '//') })
  assert.equal(preexisting.status, 0, preexisting.stdout + preexisting.stderr)
  assert.match(preexisting.stdout, /^FORGE_HELPERS_ADDED=0$/m)
  const forge = guardCase(t, { 'README.md': '#\n', '.claude-plugin/plugin.json': '{\n  "name": "forge",\n  "version": "9.9.9"\n}\n' },
    (d) => put(d, 'scripts/forge-new.mjs', '//'))
  assert.equal(forge.status, 0, forge.stdout + forge.stderr)
  const other = guardCase(t, { 'README.md': '#\n', '.claude-plugin/plugin.json': '{ "name": "forge-skills" }\n' },
    (d) => put(d, 'scripts/forge-new.mjs', '//'))
  assert.equal(other.status, 1, 'a different plugin named forge-skills is not Forge')
})

test('H5: plain forge-scope.sh output is unchanged by the helper check (no new keys)', { skip: SKIP }, (t) => {
  const dir = repo()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  put(dir, 'scripts/forge-prove.mjs', '//')
  const r = spawnSync(BASH, [SCOPE, 'main'], { cwd: dir, encoding: 'utf8' })
  assert.equal(r.status, 0)
  assert.ok(!/FORGE_HELPERS_ADDED/.test(r.stdout))
})
