// Cross-model (codex) review findings on the whole Forge 0.8.0 branch. Each test pins one
// confirmed finding:
//   - build.md and forge-auto.js told the agent to write the routes file OUTSIDE the repo, while
//     `routes --out` and `run --routes-file` both refuse a path outside --cwd: QA could not run.
//   - resolve reported a confirmed preview even when it could not record it in
//     .a5c/forge/qa.resolve.json, so `run` lost its origin/sha binding.
//   - run emitted status "ran" when qa.result.json could not be written.
//   - the evidence.json proofs matched "ℹ fail 0" only, which a name pattern matching zero tests
//     also prints, and which TAP output ("# fail 0") never prints.
// Zero dependencies, no network, no browser: Playwright is a fake injected through main's deps.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const QA = pathToFileURL(join(ROOT, 'scripts', 'forge-qa.mjs')).href
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')

const PREVIEW = 'https://myapp-1hlb29aad-acme.vercel.app'
const SHA = '02cf082efa4d195bd57c6ce2d9bb30bb5440c349'
const BRANCH = 'feat/x'
const ROUTES_REL = '.a5c/forge/qa.routes.json'

const tmpDirs = []
function tmp() {
  const d = mkdtempSync(join(tmpdir(), 'forge-qa-codex-'))
  tmpDirs.push(d)
  return d
}
after(() => { for (const d of tmpDirs) rmSync(d, { recursive: true, force: true }) })

function repo(qa) {
  const cwd = tmp()
  mkdirSync(join(cwd, '.a5c', 'forge'), { recursive: true })
  writeFileSync(join(cwd, '.a5c', 'forge.json'), JSON.stringify({ qa: { enabled: true, viewports: ['desktop'], ...qa } }))
  return cwd
}

// A clean page on every route: one status-200 navigation, nothing else.
function fakePlaywright() {
  const page = () => {
    let current = ''
    return {
      on() {}, setDefaultTimeout() {}, setDefaultNavigationTimeout() {}, url: () => current,
      async goto(url) { current = url; return { status: () => 200, url: () => url } },
      async waitForLoadState() {},
      async evaluate() { return { overflow: [], rtl: [], height: 600 } },
      async screenshot(o) { mkdirSync(dirname(o.path), { recursive: true }); writeFileSync(o.path, Buffer.from([0x89, 0x50])) },
      async close() {},
    }
  }
  const browser = { async newContext() { return { route: async () => {}, newPage: async () => page(), close: async () => {} } }, async close() {} }
  return { resolveModule: () => ({ chromium: { launch: async () => browser } }) }
}

async function runMain(argv, deps = {}) {
  const { main } = await import(QA)
  let stdout = ''
  let stderr = ''
  const code = await main(argv, {
    env: {}, now: () => 5_000_000, stdout: (s) => { stdout += s }, stderr: (s) => { stderr += s }, ...deps,
  })
  return { code, stderr, out: stdout.trim() ? JSON.parse(stdout.trim().split('\n').pop()) : null }
}

const failWritesTo = (suffix, code) => ({
  writeFileSync: (p, data) => {
    if (String(p).replace(/\\/g, '/').endsWith(suffix)) { const e = new Error('denied'); e.code = code; throw e }
    return writeFileSync(p, data)
  },
})

// ── the routes file lives under the repo (build.md, forge-auto.js) ────────────
const qaBlock = (s) => s.slice(s.indexOf('<!-- forge-qa:start -->'), s.indexOf('<!-- forge-qa:end -->'))

test('R14: build.md writes the routes file under the repo (.a5c/forge/qa.routes.json), never outside it', () => {
  const block = qaBlock(read('commands/build.md'))
  assert.doesNotMatch(block, /outside the repo/i, 'routes --out and run --routes-file refuse a path outside --cwd')
  assert.match(block, /routes --base <base> --out \.a5c\/forge\/qa\.routes\.json/)
  assert.match(block, /--routes-file \.a5c\/forge\/qa\.routes\.json/)
  assert.match(block, /qa\.routes\.json[^.]*never committed/, 'build.md says the routes file is never committed')
})

test('R14: the ship run prompt writes the routes file under the repo, and QA_SAFETY never stages it', () => {
  const src = read('workflows/forge-auto.js')
  assert.doesNotMatch(src, /OUTSIDE the repo/)
  const runPrompt = src.slice(src.indexOf('const qaRunPrompt'), src.indexOf('const qaSkepticPrompt'))
  assert.match(runPrompt, /--out \.a5c\/forge\/qa\.routes\.json/)
  assert.match(runPrompt, /--routes-file \.a5c\/forge\/qa\.routes\.json/)
  const safety = src.slice(src.indexOf('const QA_SAFETY'), src.indexOf('// <qa-config>'))
  assert.match(safety, /never[^;]*\.a5c\/forge\/qa\.routes\.json/, 'QA_SAFETY names qa.routes.json as never staged')
})

test('R14: routes --out .a5c/forge/qa.routes.json is written and run --routes-file accepts the same path', async () => {
  const cwd = repo({ routes: ['/'] })
  const routes = await runMain(['routes', '--out', ROUTES_REL, '--cwd', cwd], { git: () => ({ code: 1, stdout: '' }) })
  assert.ok(existsSync(join(cwd, ROUTES_REL)), JSON.stringify(routes.out))
  assert.ok(!(routes.out.warnings ?? []).some((w) => /outside --cwd|could not write/.test(w)), JSON.stringify(routes.out))
  const pw = fakePlaywright()
  const r = await runMain(['run', '--url', PREVIEW, '--routes-file', ROUTES_REL, '--sha', SHA, '--branch', BRANCH, '--cwd', cwd], { resolveModule: pw.resolveModule })
  assert.equal(r.out.status, 'ran', JSON.stringify(r.out))
})

// ── resolve must record what it confirmed ───────────────────────────────────
test('R10: resolve that cannot record the confirmed preview in qa.resolve.json is a skip, never a confirmed url', async () => {
  const cwd = repo({ previewUrl: 'https://myapp-git-{branch}-acme.vercel.app', shaProbe: { path: '/api/version', field: 'sha' }, waitSeconds: 0 })
  const r = await runMain(['resolve', '--cwd', cwd, '--sha', SHA, '--branch', BRANCH], {
    gh: async () => ({ code: 1, stdout: '', stderr: 'no remote' }), git: () => ({ code: 1, stdout: '' }),
    fetch: async () => new Response(JSON.stringify({ sha: SHA }), { status: 200, headers: { 'content-type': 'application/json' } }),
    sleep: async () => {}, fs: failWritesTo('qa.resolve.json', 'EACCES'),
  })
  assert.equal(r.code, 0)
  assert.equal(r.out.skipped, true, JSON.stringify(r.out))
  assert.ok(!r.out.url, 'no url may be forwarded to run without its binding')
  assert.match(r.out.reason, /^could not record the resolved preview in \.a5c\/forge\/qa\.resolve\.json \(EACCES\)/)
  const result = JSON.parse(readFileSync(join(cwd, '.a5c', 'forge', 'qa.result.json'), 'utf8'))
  assert.equal(result.status, 'skipped', 'the skip is written like every other resolve skip')
})

// ── run must not report "ran" without a persisted result ────────────────────
test('R13: run whose qa.result.json cannot be written emits status skipped with "result file not written"', async () => {
  const cwd = repo({})
  writeFileSync(join(cwd, ROUTES_REL), JSON.stringify({ routes: ['/'], open: [], notCovered: [] }))
  const pw = fakePlaywright()
  const r = await runMain(['run', '--url', PREVIEW, '--routes-file', ROUTES_REL, '--sha', SHA, '--branch', BRANCH, '--cwd', cwd], {
    resolveModule: pw.resolveModule, fs: failWritesTo('qa.result.json', 'EROFS'),
  })
  assert.equal(r.code, 0, 'run always exits 0')
  assert.equal(r.out.status, 'skipped', JSON.stringify(r.out))
  assert.match(r.out.reason, /result file not written: EROFS/)
  assert.equal(r.out.testedSha, null)
  assert.equal(existsSync(join(cwd, '.a5c', 'forge', 'qa.result.json')), false)
})

// ── evidence.json proofs need at least one passing named test ───────────────
const proofs = () => Object.entries(JSON.parse(read('.a5c/forge/evidence.json')))
  .filter(([, p]) => p.type === 'command' && p.run.includes('--test-name-pattern'))
const prefixOf = (p) => p.run[p.run.indexOf('--test-name-pattern') + 1].replace(/^\^/, '')

const SPEC_ZERO = '✔ tests\\x.test.mjs (39.6ms)\nℹ tests 1\nℹ suites 0\nℹ pass 1\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\n'
const TAP_ZERO = 'TAP version 13\n1..0\n# Subtest: tests\\\\x.test.mjs\nok 1 - tests\\\\x.test.mjs\n  ---\n  ...\n1..1\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n'
const specPass = (pre) => `▶ tests\\x.test.mjs\n  ✔ ${pre}does a thing (2.1ms)\n✔ tests\\x.test.mjs (40ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0\n`
const tapPass = (pre) => `TAP version 13\n# Subtest: tests/x.test.mjs\n    ok 1 - ${pre}does a thing\n      ---\n      ...\nok 1 - tests/x.test.mjs\n# tests 1\n# pass 1\n# fail 0\n`
const tapSkipped = (pre) => `TAP version 13\nok 1 - ${pre}does a thing # SKIP\n# tests 1\n# pass 0\n# fail 0\n# skipped 1\n`
const specFail = (pre) => `✔ ${pre}first (1ms)\n✖ ${pre}second (1ms)\nℹ tests 2\nℹ pass 1\nℹ fail 1\n`

test('R4: every named-test evidence proof rejects zero matched tests and only-skipped tests, in spec and TAP output', () => {
  const list = proofs()
  assert.ok(list.length >= 10, 'the branch declares its named-test proofs')
  for (const [id, p] of list) {
    const re = new RegExp(p.expectStdout, 'm')
    const pre = prefixOf(p)
    assert.doesNotMatch(SPEC_ZERO, re, `${id}: spec output with zero matched tests`)
    assert.doesNotMatch(TAP_ZERO, re, `${id}: TAP output with zero matched tests`)
    assert.doesNotMatch(tapSkipped(pre), re, `${id}: only skipped tests`)
    assert.doesNotMatch(specFail(pre), re, `${id}: a failing test`)
    assert.match(specPass(pre), re, `${id}: spec output with a passing ${pre} test`)
    assert.match(tapPass(pre), re, `${id}: TAP output with a passing ${pre} test`)
    assert.match(specPass(pre).replace(/\n/g, '\r\n'), re, `${id}: CRLF output`)
  }
})

test('R4: against real node --test output, the R10 proof matches its own run and not a run that matched zero tests', () => {
  const [, p] = proofs().find(([id]) => id === 'R10')
  const re = new RegExp(p.expectStdout, 'm')
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const node = (args) => spawnSync(process.execPath, args, { cwd: ROOT, env, encoding: 'utf8' })
  for (const reporter of [[], ['--test-reporter=tap']]) {
    const real = node(['--test', ...reporter, ...p.run.slice(2)])
    assert.equal(real.status, 0, real.stdout + real.stderr)
    assert.match(real.stdout, re, `the R10 proof passes under ${reporter[0] ?? 'the default reporter'}`)
    const zero = node(['--test', ...reporter, '--test-name-pattern', '^R10: ', 'tests/build-qa.test.mjs'])
    assert.equal(zero.status, 0, zero.stdout + zero.stderr)
    assert.doesNotMatch(zero.stdout, re, `zero matched tests is not a pass under ${reporter[0] ?? 'the default reporter'}`)
  }
})
